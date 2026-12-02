/* Storage backends for api/index.js
 *
 *   gsStore   : Google Sheets  (production / Vercel). Data lives ONLY in the Sheet, never in the git repo.
 *               Every edit writes just the cells that changed (values.batchUpdate), uploads append rows,
 *               nothing ever rewrites a whole tab, so there is nothing that can "erase" the data.
 *   xlsxStore : data/crm.xlsx on disk (localhost) or committed to GitHub (legacy mode).
 *
 * Both expose the same transaction API that api/edits.js uses:
 *
 *   store.transaction(commitMessage, async tx => { ... return result })
 *     tx.sheetNames()            -> [tab names]
 *     tx.heads()                 -> { tab: [header cells] }           (to recognise project tabs / login tab by their header row)
 *     tx.rows(tab, [rowNo...])   -> { header: [...], rows: Map(rowNo -> cells) }   rowNo is 1-based (as in Excel / Sheets)
 *     tx.aoa(tab)                -> whole tab as an array of rows
 *     tx.set(tab, r0, c0, value) -> change one cell (0-based, '' clears it)
 *     tx.users(tabOrNull, aoa)   -> replace the login tab
 *     tx.append(tab, header, rows)  (sheets mode only: add rows, creating the tab with `header` if missing)
 *     tx.audit(who, action, detail)
 *   Changes are applied when the callback returns; if it throws nothing is written.
 */
const crypto = require('crypto');

const pad = n => String(n).padStart(2, '0');
const nowIST = () => new Date(Date.now() + 19800000).toISOString().replace('T', ' ').slice(0, 19);
const AUDIT_TAB = 'Audit Log', AUDIT_HEAD = ['Time (IST)', 'User', 'Action', 'Details'];
const AUDIT_MAX = 3000, AUDIT_KEEP = 2000;
const LOGIN_TAB = 'Login Creds';
const DATE_COLS = ['Plan Start Date', 'Plan Expiry Date', 'Payment Date'];
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ================================================================== xlsx (localhost / GitHub) */
function xlsxStore(D) {
  const { XLSX, readWb, aoaOf, readMasterBytes, writeMasterBytes } = D;
  let chain = Promise.resolve();
  const serial = fn => { const p = chain.then(fn); chain = p.catch(() => {}); return p; };   // one writer at a time
  return {
    mode: 'xlsx',
    transaction: (msg, fn) => serial(async () => {
      const wb = readWb(await readMasterBytes());
      const tx = {
        sheetNames: () => wb.SheetNames.slice(),
        heads: () => Object.fromEntries(wb.SheetNames.map(n => [n, (XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, defval: '', raw: true, range: 'A1:AZ1' })[0] || []).map(x => String(x ?? '').trim())])),
        rows(name, nums) {
          const a = aoaOf(wb.Sheets[name]);
          return { header: (a[0] || []).map(x => String(x ?? '').trim()), rows: new Map(nums.map(n => [n, a[n - 1]])) };
        },
        aoa: name => aoaOf(wb.Sheets[name]),
        set(name, r, c, v) {
          const ws = wb.Sheets[name], addr = XLSX.utils.encode_cell({ r, c });
          if (v === '') delete ws[addr]; else ws[addr] = { t: 's', v };
          const rg = XLSX.utils.decode_range(ws['!ref'] || 'A1');
          if (c > rg.e.c) rg.e.c = c;
          if (r > rg.e.r) rg.e.r = r;
          ws['!ref'] = XLSX.utils.encode_range(rg);
        },
        users(name, aoa) {
          const ws = XLSX.utils.aoa_to_sheet(aoa);
          if (name) wb.Sheets[name] = ws; else XLSX.utils.book_append_sheet(wb, ws, LOGIN_TAB);
        },
        append() { throw new Error('append is only used in Google Sheets mode'); },
        audit(who, action, detail) {
          let nm = wb.SheetNames.find(n => n.trim().toLowerCase() === 'audit log');
          if (!nm) { nm = AUDIT_TAB; XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([AUDIT_HEAD]), nm); }
          XLSX.utils.sheet_add_aoa(wb.Sheets[nm], [[nowIST(), who, action, String(detail).slice(0, 500)]], { origin: -1 });
          const a = aoaOf(wb.Sheets[nm]);
          if (a.length > AUDIT_MAX) wb.Sheets[nm] = XLSX.utils.aoa_to_sheet([a[0], ...a.slice(-AUDIT_KEEP)]);
        },
      };
      const out = await fn(tx);
      await writeMasterBytes(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }), msg);
      return out;
    }),
  };
}

/* ================================================================== Google Sheets */
const qn = n => "'" + String(n).replace(/'/g, "''") + "'";                         // 'Tab name' for A1 notation
const colL = i => { let s = '', n = i + 1; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };
const serialToDmy = n => { const d = new Date(Date.UTC(1899, 11, 30) + Math.round(n) * 86400000); return `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`; };

function loadCred(raw) {
  let s = String(raw || '').trim();
  if (!s) throw new Error('Google service account key nahi mili: GOOGLE_SERVICE_ACCOUNT (Vercel) ya GOOGLE_SERVICE_ACCOUNT_FILE (localhost .env) set karo');
  if (s[0] !== '{') s = Buffer.from(s, 'base64').toString('utf8');            // base64 of the JSON key file is also accepted
  let c;
  try { c = JSON.parse(s); } catch { throw new Error('GOOGLE_SERVICE_ACCOUNT valid JSON (ya base64 JSON) nahi hai'); }
  c.private_key = String(c.private_key || '').replace(/\\n/g, '\n');
  if (!c.client_email || !c.private_key) throw new Error('GOOGLE_SERVICE_ACCOUNT mein client_email / private_key nahi mila');
  return c;
}

function gsStore({ sheetId, credential, base, ttl = 30000 }) {
  const cred = loadCred(credential);
  const BASE = (base || 'https://sheets.googleapis.com').replace(/\/$/, '');
  const SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
  let tok = null, cache = null, inflight = null, version = 0;
  let chain = Promise.resolve();
  const serial = fn => { const p = chain.then(fn); chain = p.catch(() => {}); return p; };

  /* ---- auth: service-account JWT -> access token (no external libraries) ---- */
  async function token() {
    if (tok && Date.now() < tok.exp - 60000) return tok.v;
    const now = Math.floor(Date.now() / 1000), aud = cred.token_uri || 'https://oauth2.googleapis.com/token';
    const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
    const unsigned = b64({ alg: 'RS256', typ: 'JWT' }) + '.' + b64({ iss: cred.client_email, scope: SCOPE, aud, iat: now, exp: now + 3600 });
    const sig = crypto.createSign('RSA-SHA256').update(unsigned).sign(cred.private_key).toString('base64url');
    const r = await fetch(aud, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: unsigned + '.' + sig }) });
    if (!r.ok) throw new Error('Google login fail (service account key check karo): ' + r.status + ' ' + (await r.text()).slice(0, 160));
    const j = await r.json();
    tok = { v: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
    return tok.v;
  }
  const explain = (st, t) => st === 403 ? 'Google Sheet ko service account email ke saath "Editor" access do (Share button) aur Google Sheets API enable karo'
    : st === 404 ? 'GOOGLE_SHEET_ID galat hai ya Sheet service account ko share nahi hui'
    : `Google Sheets error ${st}: ${String(t).slice(0, 220)}`;
  async function call(method, path, { query, body } = {}) {
    const url = `${BASE}/v4/spreadsheets/${sheetId}${path}${query ? '?' + query : ''}`;
    for (let i = 0; ; i++) {
      const r = await fetch(url, { method, headers: { Authorization: 'Bearer ' + await token(), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
      if (r.ok) return r.json();
      if ((r.status === 429 || r.status >= 500) && i < 4) { await sleep(700 * 2 ** i); continue; }
      if (r.status === 401 && i < 1) { tok = null; continue; }
      throw new Error(explain(r.status, await r.text()));
    }
  }
  const meta = async () => ((await call('GET', '', { query: 'fields=sheets.properties(sheetId,title)' })).sheets || []).map(s => s.properties.title);
  async function getRanges(ranges) {
    if (!ranges.length) return [];
    const q = new URLSearchParams(); ranges.forEach(r => q.append('ranges', r));
    q.set('valueRenderOption', 'UNFORMATTED_VALUE'); q.set('majorDimension', 'ROWS');
    return ((await call('GET', '/values:batchGet', { query: q.toString() })).valueRanges || []).map(v => v.values || []);
  }
  /* dates in the sheet are text dd/mm/yyyy; if someone turned a cell into a real date, convert the serial back to text */
  const dateIdx = h => (h || []).map((x, i) => (DATE_COLS.includes(String(x ?? '').trim()) ? i : -1)).filter(i => i >= 0);
  const fixRow = (r, di) => { for (const i of di) if (typeof r[i] === 'number' && r[i] > 20000 && r[i] < 80000) r[i] = serialToDmy(r[i]); return r; };
  const normalise = aoa => { const di = dateIdx(aoa[0]); if (di.length) for (let i = 1; i < aoa.length; i++) if (aoa[i] && aoa[i].length) fixRow(aoa[i], di); return aoa; };

  /* ---- cached snapshot of every tab (read side) ---- */
  async function getSheets(force) {
    if (!force && cache && Date.now() - cache.t < ttl) return cache.sheets;
    if (inflight) return inflight;
    inflight = (async () => {
      try {
        const tabs = await meta();
        const all = await Promise.all(tabs.map(async name => ({ name, aoa: normalise((await getRanges([qn(name)]))[0]) })));
        cache = { t: Date.now(), sheets: all }; version++;
        return all;
      } catch (e) { if (cache) return cache.sheets; throw e; }       // Google hiccup -> keep serving the last good copy
    })().finally(() => { inflight = null; });
    return inflight;
  }
  function patchCache(ops) {                                         // keep the cache in step with what we just wrote
    if (!cache) return;
    const sh = n => { let s = cache.sheets.find(x => x.name === n); if (!s) { s = { name: n, aoa: [] }; cache.sheets.push(s); } return s; };
    for (const [n, r, c, v] of ops.sets) {
      const a = sh(n).aoa; while (a.length <= r) a.push([]);
      const row = a[r]; while (row.length <= c) row.push('');
      row[c] = v;
    }
    if (ops.users) sh(ops.users.name || LOGIN_TAB).aoa = ops.users.aoa.map(r => r.slice());
    for (const p of ops.appends) { const s = sh(p.name); if (!s.aoa.length && p.header) s.aoa.push(p.header.slice()); s.aoa.push(...p.rows.map(r => r.slice())); }
    if (ops.audit.length) { const s = sh(AUDIT_TAB); if (!s.aoa.length) s.aoa.push(AUDIT_HEAD.slice()); s.aoa.push(...ops.audit); }
    version++;
  }

  /* ---- write side ---- */
  async function ensureTab(title, header) {
    if ((await meta()).includes(title)) return;
    await call('POST', ':batchUpdate', { body: { requests: [{ addSheet: { properties: { title } } }] } });
    if (header) await call('PUT', `/values/${encodeURIComponent(qn(title) + '!A1')}`, { query: 'valueInputOption=RAW', body: { values: [header] } });
  }
  async function flush(ops) {
    const tabs = await meta(), has = n => tabs.includes(n);
    if (ops.users && !ops.users.name && !has(LOGIN_TAB)) await ensureTab(LOGIN_TAB);
    if (ops.audit.length && !has(AUDIT_TAB)) await ensureTab(AUDIT_TAB, AUDIT_HEAD);
    for (const p of ops.appends) if (!has(p.name) && p.header) await ensureTab(p.name, p.header), tabs.push(p.name);
    const data = ops.sets.map(([n, r, c, v]) => ({ range: `${qn(n)}!${colL(c)}${r + 1}`, values: [[v]] }));
    if (ops.users) data.push({ range: `${qn(ops.users.name || LOGIN_TAB)}!A1`, values: ops.users.aoa });
    if (data.length) await call('POST', '/values:batchUpdate', { body: { valueInputOption: 'RAW', data } });
    if (ops.users && ops.users.prevLen > ops.users.aoa.length) {       // fewer users than before -> blank the leftover rows
      const w = Math.max(...ops.users.aoa.map(r => r.length), 1);
      await call('POST', '/values:batchClear', { body: { ranges: [`${qn(ops.users.name || LOGIN_TAB)}!A${ops.users.aoa.length + 1}:${colL(w - 1)}${ops.users.prevLen}`] } });
    }
    for (const p of ops.appends) if (p.rows.length) {
      await call('POST', `/values/${encodeURIComponent(qn(p.name) + '!A1')}:append`, { query: 'valueInputOption=RAW&insertDataOption=INSERT_ROWS', body: { values: p.rows } });
    }
    if (ops.audit.length) await call('POST', `/values/${encodeURIComponent(qn(AUDIT_TAB) + '!A1')}:append`, { query: 'valueInputOption=RAW&insertDataOption=INSERT_ROWS', body: { values: ops.audit } });
  }

  return {
    mode: 'sheets',
    getSheets,
    get version() { return version; },
    transaction: (msg, fn) => serial(async () => {
      const ops = { sets: [], users: null, appends: [], audit: [] }, lens = {};
      const tx = {
        sheetNames: () => meta(),
        async heads() {
          const tabs = await meta(), res = await getRanges(tabs.map(t => `${qn(t)}!1:1`));
          return Object.fromEntries(tabs.map((t, i) => [t, (res[i]?.[0] || []).map(x => String(x ?? '').trim())]));
        },
        async rows(name, nums) {
          const res = await getRanges([`${qn(name)}!1:1`, ...nums.map(n => `${qn(name)}!${n}:${n}`)]);
          const header = (res[0][0] || []).map(x => String(x ?? '').trim()), di = dateIdx(header);
          return { header, rows: new Map(nums.map((n, i) => [n, fixRow(res[i + 1][0] || [], di)])) };
        },
        async aoa(name) { const a = normalise((await getRanges([qn(name)]))[0]); lens[name] = a.length; return a; },
        set: (name, r, c, v) => ops.sets.push([name, r, c, v]),
        users: (name, aoa) => { ops.users = { name, aoa, prevLen: name ? (lens[name] || 0) : 0 }; },
        append: (name, header, rows) => ops.appends.push({ name, header, rows }),
        audit: (who, action, detail) => ops.audit.push([nowIST(), who, action, String(detail).slice(0, 500)]),
      };
      const out = await fn(tx);
      await flush(ops);
      patchCache(ops);
      return out;
    }),
  };
}

module.exports = { xlsxStore, gsStore, loadCred };

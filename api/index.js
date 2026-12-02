/* ISP CRM backend (single Vercel Node function).
 * Routes: /api/index?route=<name>
 *   login(POST) | logout | me | meta | stats | sites | site | payments | isps | isp | upload(POST)
 *   update(POST: stage / dates / status edit) | users | saveuser(POST) | deluser(POST)   (last three: admin only)
 * Database (see api/store.js):
 *   PRODUCTION = Google Sheet (env GOOGLE_SHEET_ID + GOOGLE_SERVICE_ACCOUNT), edits write single cells, nothing gets erased.
 *   localhost  = data/crm.xlsx.   (legacy: GitHub commit mode if GITHUB_TOKEN + GITHUB_REPO are set)
 * Same layout in all of them, one tab per project:
 *   - sheet "Login Creds": email, Password, Role, Projects, Permissions  (first 10 rows = 10 users, see api/edits.js)
 *   - sheet "Audit Log": who changed what (auto-created)
 *   - every other sheet with header "Project Site No." is a project sheet
 * Excel columns are never renamed or reformatted.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const XLSX = require('xlsx');
const { xlsxStore, gsStore } = require('./store.js');

const ROOT = path.join(__dirname, '..');
const DATA_PATH = process.env.DATA_PATH || 'data/crm.xlsx';
const LOCAL_FILE = path.join(ROOT, DATA_PATH);
const LOGIN_SHEET = 'login creds';
const MAX_USERS = 10;
const SECRET = process.env.SESSION_SECRET || 'dev-secret-change-me';
const GH_TOKEN = process.env.GITHUB_TOKEN || '';
const GH_REPO = process.env.GITHUB_REPO || '';
const GH_BRANCH = process.env.GITHUB_BRANCH || 'main';
const GS_ID = (process.env.GOOGLE_SHEET_ID || '').trim();
const GS_FILE = process.env.GOOGLE_SERVICE_ACCOUNT_FILE || '';      // localhost convenience: path to the downloaded key .json
let GS_CRED = process.env.GOOGLE_SERVICE_ACCOUNT || '';
if (!GS_CRED && GS_FILE) { try { GS_CRED = fs.readFileSync(path.resolve(path.join(__dirname, '..'), GS_FILE), 'utf8'); } catch {} }
const ON_VERCEL = !!process.env.VERCEL;
const SESSION_DAYS = 7, SITE_PAGE = 36, ISP_PAGE = 50;

const STATE = { t: 0, etag: null, mtime: null, db: null, ver: -1 };

/* ------------------------------------------------ helpers */
const pad = n => String(n).padStart(2, '0');
function fmt(v) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return `${pad(v.getDate())}/${pad(v.getMonth() + 1)}/${v.getFullYear()}`;
  return v;
}
const norm = v => String(fmt(v)).replace(/\s+/g, ' ').trim().toLowerCase();
function parseDate(s) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(s).trim());
  if (!m) return null;
  return Date.UTC(+m[3], +m[2] - 1, +m[1]);
}
const stageGroup = v => { const s = String(v || '').trim().toLowerCase(); return s === 'live' ? 'live' : s.includes('clos') ? 'closure' : 'pipeline'; };
const DSL_RE = /(\d{6,14}_(?:dsl|wifi))/i;
const LL_RE = /LL\s*[:\-]?\s*(\d{6,14})/i;
function airtelExtra(r) {
  const blob = ['Username', 'Others', 'Account No.', 'Circuit No.'].map(k => r[k] ?? '').join(' ');
  const m = DSL_RE.exec(String(r['Username'] ?? '')) || DSL_RE.exec(blob);
  const ll = LL_RE.exec(blob);
  return [m ? m[1] : '', ll ? ll[1] : ''];
}
const aoaOf = ws => XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: true });
const readWb = buf => XLSX.read(buf, { type: 'buffer', cellDates: true });

/* ------------------------------------------------ storage */
const storageMode = () => (GS_ID ? 'sheets' : GH_TOKEN && GH_REPO ? 'github' : 'local');
const ghUrl = () => `https://api.github.com/repos/${GH_REPO}/contents/${DATA_PATH.split('/').map(encodeURIComponent).join('/')}`;
async function gh(method, url, body, accept, etag) {
  const headers = { Authorization: 'Bearer ' + GH_TOKEN, Accept: accept || 'application/vnd.github+json', 'User-Agent': 'isp-crm' };
  if (etag) headers['If-None-Match'] = etag;
  if (body) headers['Content-Type'] = 'application/json';
  return fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
}

async function getDb(force) {
  if (storeErr) throw storeErr;
  if (storageMode() === 'sheets') {
    const sheets = await store.getSheets(force);
    if (!STATE.db || STATE.ver !== store.version) { STATE.db = parseSheets(sheets); STATE.ver = store.version; }
    return STATE.db;
  }
  if (storageMode() === 'github') {
    if (STATE.db && !force && Date.now() - STATE.t < 15000) return STATE.db;
    const r = await gh('GET', `${ghUrl()}?ref=${GH_BRANCH}`, null, 'application/vnd.github.raw+json', force ? null : STATE.etag);
    if (r.status === 304 && STATE.db) { STATE.t = Date.now(); return STATE.db; }
    if (!r.ok) throw new Error('GitHub read failed: ' + r.status);
    STATE.db = parse(Buffer.from(await r.arrayBuffer()));
    STATE.etag = r.headers.get('etag'); STATE.t = Date.now();
    return STATE.db;
  }
  const mt = fs.statSync(LOCAL_FILE).mtimeMs;
  if (force || !STATE.db || STATE.mtime !== mt) { STATE.db = parse(fs.readFileSync(LOCAL_FILE)); STATE.mtime = mt; }
  return STATE.db;
}
async function readMasterBytes() {
  if (storageMode() === 'github') {
    const r = await gh('GET', `${ghUrl()}?ref=${GH_BRANCH}`, null, 'application/vnd.github.raw+json');
    if (!r.ok) throw new Error('GitHub read failed: ' + r.status);
    return Buffer.from(await r.arrayBuffer());
  }
  return fs.readFileSync(LOCAL_FILE);
}
async function writeMasterBytes(buf, msg) {
  if (storageMode() === 'github') {
    const g = await gh('GET', `${ghUrl()}?ref=${GH_BRANCH}`);
    if (!g.ok) throw new Error('GitHub read failed: ' + g.status);
    const sha = (await g.json()).sha;
    const p = await gh('PUT', ghUrl(), { message: msg, content: buf.toString('base64'), sha, branch: GH_BRANCH });
    if (!p.ok) throw new Error('GitHub commit failed: ' + p.status + ' ' + (await p.text()).slice(0, 200));
    STATE.etag = null; STATE.t = 0;
  } else {
    if (ON_VERCEL) throw new Error('Vercel pe GITHUB_TOKEN + GITHUB_REPO env vars set karo, tabhi upload save hoga.');
    fs.writeFileSync(LOCAL_FILE, buf);
  }
  await getDb(true);
}

let store = null, storeErr = null;
try {
  store = storageMode() === 'sheets'
    ? gsStore({ sheetId: GS_ID, credential: GS_CRED, base: process.env.GOOGLE_SHEETS_BASE })
    : xlsxStore({ XLSX, readWb, aoaOf, readMasterBytes, writeMasterBytes });
} catch (e) { storeErr = e; }
const storeFacade = { transaction: (...a) => (storeErr ? Promise.reject(storeErr) : store.transaction(...a)) };
const E = require('./edits.js')({ store: storeFacade, fmt, parseDate, MAX_USERS });

/* ------------------------------------------------ parsing */
const sheetsOf = wb => wb.SheetNames.map(name => ({ name, aoa: aoaOf(wb.Sheets[name]) }));
const parse = buf => parseSheets(sheetsOf(readWb(buf)));
function parseSheets(sheets) {
  const users = [], projects = {}, cols = [], rows = [];
  let audit = [];
  for (const { name, aoa } of sheets) {
    if (!aoa.length) continue;
    let h = aoa[0].map(x => String(x ?? '').trim());
    if (name.trim().toLowerCase() === 'audit log') {
      audit = aoa.slice(1).filter(r => r[0] !== '' && r[0] != null).slice(-200).reverse()
        .map(r => ({ t: String(r[0]), u: String(r[1] ?? ''), a: String(r[2] ?? ''), d: String(r[3] ?? '') }));
      continue;
    }
    if (name.trim().toLowerCase() === LOGIN_SHEET || (h[0] || '').toLowerCase() === 'email') {
      users.push(...E.usersFromAoa(aoa, MAX_USERS - users.length));
      continue;
    }
    if (!h.includes('Project Site No.')) continue;
    let n = 0; h.forEach((c, i) => { if (c) n = i + 1; });
    h = h.slice(0, n);
    h.forEach(c => { if (c && !cols.includes(c)) cols.push(c); });
    let cnt = 0;
    aoa.slice(1).forEach((r, i) => {
      if (!r || r.every(c => c === '' || c == null)) return;
      const d = {};
      h.forEach((c, j) => { if (c) d[c] = fmt(r[j]); });
      d._sheet = name; d._row = i + 2;
      rows.push(d); cnt++;
    });
    projects[name] = cnt;
  }
  const today = new Date(); const t0 = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  const sites = new Map(), isps = new Map();
  rows.forEach((r, idx) => {
    r._id = idx;
    const exp = parseDate(r['Plan Expiry Date']);
    r._days = exp === null ? null : Math.round((exp - t0) / 86400000);
    const key = r._sheet + '\u0000' + String(r['Project Site No.']);
    let s = sites.get(key);
    if (!s) {
      s = { id: String(r['Project Site No.']), sheet: r._sheet, name: r['Site Name'] || '', state: r['State Name'] || '',
        city: r['Installation Address (City)'] || '', address: r['Installation Address (Street)'] || '', rows: [], blob: [] };
      sites.set(key, s);
    }
    s.rows.push(idx);
    s.blob.push(r['Operator: Account Name'], r['Username'], r['Registered No.'], r['Registered Name'], r['CKT Id']);
    const op = String(r['Operator: Account Name'] || '').trim() || '(No ISP)';
    r._isp = op;
    r._sg = stageGroup(r['Project Stage']);
    if (!isps.has(op)) isps.set(op, []);
    isps.get(op).push(idx);
    r._blob = cols.filter(c => c !== 'Installation Address (Street)' && c !== 'Password').map(c => r[c] ?? '').join(' ').toLowerCase();
  });
  for (const s of sites.values()) {
    s.blob = [s.id, s.name, s.city, s.state, s.address, ...s.blob].map(x => x ?? '').join(' ').toLowerCase();
    const c = {}, lab = {};
    s.rows.forEach(i => { const r = rows[i]; c[r._sg] = (c[r._sg] || 0) + 1; const l = r['Project Stage'] || ''; lab[l] = (lab[l] || 0) + 1; });
    s.sg = c.live ? 'live' : Object.keys(c).sort((a, b) => c[b] - c[a])[0] || 'pipeline';
    s.stage = Object.keys(lab).sort((a, b) => lab[b] - lab[a])[0] || '';
  }
  return { users, projects, cols, rows, sites, isps, audit };
}

/* ------------------------------------------------ auth */
const hmac = s => crypto.createHmac('sha256', SECRET).update(s).digest('hex');
function makeToken(email) {
  const p = Buffer.from(`${email}|${Date.now() + SESSION_DAYS * 864e5}`).toString('base64url');
  return p + '.' + hmac(p);
}
function checkToken(tok) {
  try {
    const [p, sig] = tok.split('.');
    const good = hmac(p);
    if (sig.length !== good.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good))) return null;
    const s = Buffer.from(p, 'base64url').toString();
    const i = s.lastIndexOf('|');
    return Number(s.slice(i + 1)) > Date.now() ? s.slice(0, i) : null;
  } catch { return null; }
}
const safeEq = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };

/* ------------------------------------------------ upload merge */
/* `book` = Map(tab name -> rows). Works out what to append where; nothing is modified.
 * Returns { summary, plan: [{ target, created, header, rows }] } */
function planUpload(book0, upBuf, sheetChoice) {
  const bk = new Map(book0), up = readWb(upBuf), proj = {};
  for (const [n, a] of bk) {
    if (n.trim().toLowerCase() === LOGIN_SHEET) continue;
    if (a.length && (a[0] || []).some(x => String(x ?? '').trim() === 'Project Site No.')) proj[n.toLowerCase()] = n;
  }
  let canon = null;
  for (const k in proj) { canon = bk.get(proj[k])[0]; break; }
  const summary = [], existing = {}, plans = new Map();
  for (const un of up.SheetNames) {
    const ua = aoaOf(up.Sheets[un]);
    if (!ua.length) continue;
    const uh = ua[0].map(x => String(x ?? '').trim());
    if (!uh.includes('Project Site No.')) { summary.push({ sheet: un, skipped: "header 'Project Site No.' nahi mila" }); continue; }
    const urows = ua.slice(1).filter(r => r.some(c => c !== '' && c != null));
    let target = null;
    if (sheetChoice && sheetChoice !== 'auto') target = proj[sheetChoice.toLowerCase()] || null;
    if (!target && proj[un.toLowerCase()]) target = proj[un.toLowerCase()];
    let created = false;
    if (!target) {
      const title = (sheetChoice && sheetChoice !== 'auto' ? sheetChoice : un).slice(0, 31), header = canon || uh.filter(Boolean);
      bk.set(title, [header]); plans.set(title, { target: title, created: true, header, rows: [] });
      target = title; proj[title.toLowerCase()] = title; created = true;
    }
    const ta = bk.get(target);
    const th = ta[0].map(x => String(x ?? '').trim());
    if (!existing[target]) existing[target] = new Set(ta.slice(1).map(r => th.map((_, i) => norm((r || [])[i])).join('\u0001')));
    const seen = existing[target];
    const pos = {}; uh.forEach((c, i) => { if (c) pos[c] = i; });
    let added = 0, dup = 0; const out = [];
    for (const r of urows) {
      if (r[pos['Project Site No.']] === '' || r[pos['Project Site No.']] == null) continue;
      const row = th.map(c => (c && c in pos && r[pos[c]] !== '' && r[pos[c]] != null) ? fmt(r[pos[c]]) : '');
      const key = row.map(norm).join('\u0001');
      if (seen.has(key)) { dup++; continue; }
      seen.add(key); added++; out.push(row);
    }
    if (out.length) { if (!plans.has(target)) plans.set(target, { target, created: false, header: null, rows: [] }); plans.get(target).rows.push(...out); }
    summary.push({ sheet: un, target, created, added, duplicates: dup, ignored_columns: uh.filter(c => c && !th.includes(c)) });
  }
  return { summary, plan: [...plans.values()] };
}
/* xlsx mode: apply the plan to the workbook bytes */
function mergeUpload(masterBuf, upBuf, sheetChoice, commit) {
  const wb = readWb(masterBuf);
  const { summary, plan } = planUpload(new Map(wb.SheetNames.map(n => [n, aoaOf(wb.Sheets[n])])), upBuf, sheetChoice);
  if (commit) for (const p of plan) {
    if (p.created) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([p.header]), p.target);
    if (p.rows.length) XLSX.utils.sheet_add_aoa(wb.Sheets[p.target], p.rows, { origin: -1 });
  }
  return { summary, out: commit ? XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) : null };
}

/* ------------------------------------------------ routes */
function pubRow(r, cols, ctx) {
  const d = {};
  cols.forEach(c => { d[c] = r[c] ?? ''; });
  d._sheet = r._sheet; d._row = r._row; d._days = r._days; d._sg = r._sg;
  if (!ctx.pw) { d._pwH = !!d['Password']; d['Password'] = ''; }
  d.Ageing = r._days === null ? '' : r._days;
  if (r._isp.toLowerCase().includes('airtel')) { [d._dsl, d._ll] = airtelExtra(r); }
  return d;
}
/* per-user view: only the projects (Excel tabs) this user may access */
function scoped(db, allow) {
  if (!allow) return db;
  const key = [...allow].sort().join('\u0001');
  db._v = db._v || {};
  if (db._v[key]) return db._v[key];
  const rows = [], remap = new Map();
  db.rows.forEach((r, i) => { if (allow.has(r._sheet)) { remap.set(i, rows.length); rows.push(r); } });
  const sites = new Map();
  for (const [k, s] of db.sites) if (allow.has(s.sheet)) sites.set(k, { ...s, rows: s.rows.map(i => remap.get(i)) });
  const isps = new Map();
  for (const [k, v] of db.isps) { const x = v.filter(i => remap.has(i)).map(i => remap.get(i)); if (x.length) isps.set(k, x); }
  const projects = {};
  for (const p of Object.keys(db.projects)) if (allow.has(p)) projects[p] = db.projects[p];
  return (db._v[key] = { ...db, rows, sites, isps, projects });
}
const R = {
  meta: (db) => ({ projects: db.projects, cols: db.cols, users: db.users.length,
    states: [...new Set([...db.sites.values()].map(s => s.state).filter(Boolean))].sort(),
    storage: storageMode(), capacity: 10000, sites: db.sites.size, stages: E.STAGES, statuses: E.STATUSES }),
  stats: (db) => {
    const st = {}; db.rows.forEach(r => { st[r.Status || ''] = (st[r.Status || ''] || 0) + 1; });
    const act = db.rows.filter(r => r.Status === 'Active' && r._days !== null);
    const pc = {}, stage = { live: 0, pipeline: 0, closure: 0 };
    db.sites.forEach(s => { const o = pc[s.sheet] || (pc[s.sheet] = { sites: 0, live: 0, pipeline: 0, closure: 0 }); o.sites++; o[s.sg]++; stage[s.sg]++; });
    const payable = db.rows.filter(r => r.Status === 'Active' && r._sg !== 'closure');
    const payments = [1, 3, 5].map(d => { const x = payable.filter(r => r._days === d); return { days: d, count: x.length, amount: Math.round(x.reduce((a, r) => a + (Number(r['Amount With GST']) || 0), 0)) }; });
    const top = [...db.isps.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, 8);
    return { sites: db.sites.size, connections: db.rows.length, isps: db.isps.size, status: st,
      expired: act.filter(r => r._days < 0).length, expiring7: act.filter(r => r._days >= 0 && r._days <= 7).length,
      expiring30: act.filter(r => r._days >= 0 && r._days <= 30).length,
      stage, payments,
      projects: Object.entries(db.projects).map(([name, connections]) => ({ name, connections, ...(pc[name] || { sites: 0, live: 0, pipeline: 0, closure: 0 }) })),
      top_isps: top.map(([name, v]) => ({ name, count: v.length })) };
  },
  sites: (db, q) => {
    const terms = (q.q || '').toLowerCase().split(/\s+/).filter(Boolean), out = [];
    for (const s of db.sites.values()) {
      if (q.project && s.sheet !== q.project) continue;
      if (q.state && s.state !== q.state) continue;
      if (q.stage === 'open' ? s.sg === 'closure' : (q.stage && q.stage !== 'all' && s.sg !== q.stage)) continue;
      if (terms.length && !terms.every(t => s.blob.includes(t))) continue;
      const rows = s.rows.map(i => db.rows[i]);
      if (q.status && !rows.some(r => r.Status === q.status)) continue;
      out.push([s, rows]);
    }
    const size = Math.min(parseInt(q.size) || SITE_PAGE, 100);
    const page = Math.max(1, parseInt(q.page) || 1), total = out.length;
    return { total, page, pages: Math.max(1, Math.ceil(total / size)),
      items: out.slice((page - 1) * size, page * size).map(([s, rows]) => {
        const sc = {}; rows.forEach(r => { sc[r.Status || ''] = (sc[r.Status || ''] || 0) + 1; });
        return { id: s.id, sheet: s.sheet, name: s.name, state: s.state, city: s.city, address: s.address, stage: s.stage, sg: s.sg,
          count: rows.length, status: sc, isps: [...new Set(rows.map(r => r._isp))].sort() };
      }) };
  },
  site: (db, q, ctx) => {
    const s = db.sites.get(q.sheet + '\u0000' + q.id);
    if (!s) return { error: 'site nahi mila' };
    return { id: s.id, sheet: s.sheet, name: s.name, address: s.address, stage: s.stage, sg: s.sg, rows: s.rows.map(i => pubRow(db.rows[i], db.cols, ctx)) };
  },
  payments: (db, q, ctx) => {
    const terms = (q.q || '').toLowerCase().split(/\s+/).filter(Boolean);
    const defs = [[1, 'Expiring tomorrow'], [3, 'Expiring in 3 days'], [5, 'Expiring in 5 days']];
    return { buckets: defs.map(([days, label]) => {
      const rows = db.rows.filter(r => r.Status === 'Active' && r._sg !== 'closure' && r._days === days
        && (!q.project || r._sheet === q.project) && terms.every(t => r._blob.includes(t)));
      return { days, label, total: rows.length, amount: Math.round(rows.reduce((a, r) => a + (Number(r['Amount With GST']) || 0), 0)),
        items: rows.slice(0, 300).map(r => pubRow(r, db.cols, ctx)) };
    }) };
  },
  isps: (db, q) => {
    const t = (q.q || '').toLowerCase();
    return { items: [...db.isps.entries()].filter(([k]) => k.toLowerCase().includes(t))
      .map(([name, v]) => ({ name, count: v.length, active: v.filter(i => db.rows[i].Status === 'Active').length }))
      .sort((a, b) => b.count - a.count) };
  },
  isp: (db, q, ctx) => {
    const name = q.name || '', terms = (q.q || '').toLowerCase().split(/\s+/).filter(Boolean);
    let rows = (db.isps.get(name) || []).map(i => db.rows[i]).filter(r => (!q.status || r.Status === q.status) && terms.every(t => r._blob.includes(t)));
    if (q.sort === 'expiry') rows.sort((a, b) => (a._days === null) - (b._days === null) || (a._days ?? 0) - (b._days ?? 0));
    const page = Math.max(1, parseInt(q.page) || 1), total = rows.length;
    return { name, airtel: name.toLowerCase().includes('airtel'), total, page, pages: Math.max(1, Math.ceil(total / ISP_PAGE)), cols: db.cols,
      items: rows.slice((page - 1) * ISP_PAGE, page * ISP_PAGE).map(r => pubRow(r, db.cols, ctx)) };
  },
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []; req.on('data', c => chunks.push(c)); req.on('end', () => resolve(Buffer.concat(chunks))); req.on('error', reject);
  });
}
function send(res, obj, code = 200, cookie) {
  const body = JSON.stringify(obj);
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  if (cookie) res.setHeader('Set-Cookie', cookie);
  res.end(body);
}
const cookieStr = (val, maxAge) => `crm_session=${val}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${ON_VERCEL ? '; Secure' : ''}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));

module.exports = async function handler(req, res) {
  try {
    const u = new URL(req.url, 'http://x');
    const q = Object.fromEntries(u.searchParams);
    const name = q.route || '';
    if (ON_VERCEL && SECRET === 'dev-secret-change-me') return send(res, { error: 'Vercel pe SESSION_SECRET env var set karo (lambi random string), phir redeploy.' }, 500);
    if (ON_VERCEL && storageMode() === 'local') return send(res, { error: 'Vercel pe GOOGLE_SHEET_ID, GOOGLE_SERVICE_ACCOUNT aur SESSION_SECRET env vars set karo, phir redeploy.' }, 500);
    if (name === 'login' && req.method === 'POST') {
      const d = JSON.parse((await readBody(req)).toString() || '{}');
      const db = await getDb();
      const em = String(d.email || '').trim().toLowerCase(), pw = String(d.password || '');
      const usr = db.users.find(x => x.email.toLowerCase() === em && safeEq(x.password, pw));
      if (usr) return send(res, { ok: true, email: usr.email }, 200, cookieStr(makeToken(usr.email), SESSION_DAYS * 86400));
      await sleep(1000);
      return send(res, { ok: false, error: 'Email ya password galat hai' }, 401);
    }
    if (name === 'logout') return send(res, { ok: true }, 200, cookieStr('', 0));
    const m = /(?:^|;\s*)crm_session=([^;]*)/.exec(req.headers.cookie || '');
    const tok = m ? checkToken(m[1]) : null;
    const db0 = tok ? await getDb() : null;
    const user = tok ? db0.users.find(x => x.email.toLowerCase() === tok.toLowerCase()) : null;
    if (name === 'me') return send(res, user ? { email: user.email, role: user.role, perms: E.effPerms(user), projects: user.role === 'admin' ? '*' : user.projects, storage: storageMode() } : { email: null }, user ? 200 : 401);
    if (!user) return send(res, { error: 'login required' }, 401);
    const allow = E.allowOf(user), ctx = { pw: E.can(user, 'passwords') };
    if (name === 'users' || name === 'saveuser' || name === 'deluser') {
      if (user.role !== 'admin') return send(res, { error: 'Ye sirf admin ke liye hai' }, 403);
      if (name === 'users') return send(res, { max: MAX_USERS, perms: E.PERMS, projects: Object.keys(db0.projects), users: db0.users.map(E.adminUser), audit: db0.audit });
      if (req.method !== 'POST') return send(res, { error: 'POST only' }, 405);
      const d = JSON.parse((await readBody(req)).toString() || '{}');
      return send(res, await E.userOp(name === 'deluser' ? 'delete' : 'save', d, user.email));
    }
    if (name === 'update' && req.method === 'POST') {
      if (!E.can(user, 'edit')) return send(res, { error: 'Aapko edit karne ka access nahi hai' }, 403);
      const d = JSON.parse((await readBody(req)).toString() || '{}');
      const sdb = scoped(db0, allow), site = sdb.sites.get(String(d.sheet) + '\u0000' + String(d.site));
      if (!site) return send(res, { error: 'Site nahi mili ya is project ka access nahi hai' }, 404);
      const all = site.rows.map(i => sdb.rows[i]);
      const nums = d.rows === 'all' ? all.map(r => r._row) : (Array.isArray(d.rows) ? d.rows.map(Number) : []);
      if (!nums.length || nums.some(n => !all.some(r => r._row === n))) return send(res, { error: 'Rows galat hain, page refresh karo' }, 400);
      const changes = E.cleanChanges(d.changes, db0);
      if (!Object.keys(changes).length) return send(res, { error: 'Kuch change nahi hua' }, 400);
      const done = await E.updateSite(site.sheet, site.id, nums, changes, user.email);
      return send(res, { ...done, site: R.site(scoped(await getDb(), allow), { sheet: site.sheet, id: site.id }, ctx) });
    }
    if (name === 'upload' && req.method === 'POST') {
      if (!E.can(user, 'upload') || allow) return send(res, { error: 'Upload ke liye upload-right aur sab projects ka access chahiye' }, 403);
      const data = await readBody(req);
      if (!data.length) return send(res, { error: 'file empty' }, 400);
      const dry = q.dry === '1';
      if (storageMode() === 'sheets') {
        const sheets = await store.getSheets(true);
        const { summary, plan } = planUpload(new Map(sheets.map(s => [s.name, s.aoa])), data, q.sheet || 'auto');
        const added = summary.reduce((a, s) => a + (s.added || 0), 0);
        if (!dry && added) await storeFacade.transaction(`CRM upload: ${q.name || 'file.xlsx'}`, async tx => {
          for (const p of plan) tx.append(p.target, p.header, p.rows);
          tx.audit(user.email, 'Upload', `${q.name || 'file.xlsx'} (+${added} rows) → ${plan.map(p => p.target + (p.created ? ' (new project)' : '') + ': ' + p.rows.length).join(', ')}`);
        });
        return send(res, { dry, added, summary });
      }
      const { summary, out } = mergeUpload(await readMasterBytes(), data, q.sheet || 'auto', !dry);
      const added = summary.reduce((a, s) => a + (s.added || 0), 0);
      if (!dry && added) await writeMasterBytes(out, `CRM upload: ${q.name || 'file.xlsx'} (+${added} rows)`);
      return send(res, { dry, added, summary });
    }
    if (!R[name]) return send(res, { error: 'unknown route' }, 404);
    return send(res, R[name](scoped(await getDb(), allow), q, ctx));
  } catch (e) {
    send(res, { error: String(e.message || e) }, e.status || 500);
  }
};

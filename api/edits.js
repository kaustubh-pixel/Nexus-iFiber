/* Edits, user admin and audit log. Everything is stored in the same Excel (data/crm.xlsx).
 * Loaded by api/index.js:  const E = require('./edits.js')({ ...helpers })
 *
 *  - "Login Creds" sheet columns: email | Password | Role | Projects | Permissions
 *      Role         admin | user                       (blank = user; if nobody is admin, the first row acts as admin)
 *      Projects     * (all) | TATA;Sapphire | (none)   (blank = all projects)
 *      Permissions  edit;upload;passwords | none       (blank = upload;passwords, i.e. what users could do before)
 *  - "Audit Log" sheet (auto-created): Time (IST) | User | Action | Details
 */
const XLSX = require('xlsx');

const STAGES = ['Feasibility', 'New', 'Configuration & Installation', 'Live', 'Closure'];
const STATUSES = ['Active', 'Suspended', 'Inactive'];
const PERMS = ['edit', 'upload', 'passwords'];
const FIELDS = { 'Project Stage': 'stage', 'Status': 'status', 'Plan Start Date': 'date', 'Plan Expiry Date': 'date', 'Payment Date': 'date' };
const USER_HEAD = ['email', 'Password', 'Role', 'Projects', 'Permissions'];
const AUDIT_SHEET = 'Audit Log', AUDIT_MAX = 3000, AUDIT_KEEP = 2000;
const pad = n => String(n).padStart(2, '0');
const nowIST = () => new Date(Date.now() + 19800000).toISOString().replace('T', ' ').slice(0, 19);
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });

/* ------------------------------------------------ users (pure helpers) */
function userFromRow(r, ix) {
  const get = k => (ix[k] >= 0 ? String(r[ix[k]] ?? '').trim() : '');
  const pr = get('projects'), pm = get('perms').toLowerCase();
  return {
    email: String(r[0]).trim(),
    password: String(r[1] ?? ''),
    role: get('role').toLowerCase() === 'admin' ? 'admin' : 'user',
    projects: pr === '' || pr === '*' ? '*' : pr === '(none)' ? [] : pr.split(';').map(s => s.trim()).filter(Boolean),
    perms: pm === '' ? ['upload', 'passwords'] : pm === 'none' ? [] : pm.split(/[;,]/).map(s => s.trim()).filter(x => PERMS.includes(x)),
  };
}
function usersFromAoa(aoa, max) {
  const h = (aoa[0] || []).map(x => String(x ?? '').trim().toLowerCase());
  const ix = { role: h.indexOf('role'), projects: h.indexOf('projects'), perms: h.indexOf('permissions') };
  const users = [];
  for (const r of aoa.slice(1)) if (r[0] !== '' && r[0] != null && users.length < max) users.push(userFromRow(r, ix));
  if (users.length && !users.some(u => u.role === 'admin')) users[0].role = 'admin';
  return users;
}
const effPerms = u => (u.role === 'admin' ? PERMS.slice() : u.perms);
const can = (u, p) => !!u && effPerms(u).includes(p);
const allowOf = u => (u.role === 'admin' || u.projects === '*' ? null : new Set(u.projects));
const adminUser = u => ({ email: u.email, role: u.role, projects: u.role === 'admin' ? '*' : u.projects, perms: effPerms(u) });
const userRow = u => [u.email, u.password, u.role, u.projects === '*' ? '*' : u.projects.length ? u.projects.join(';') : '(none)', u.perms.length ? u.perms.join(';') : 'none'];

module.exports = function (D) {
  const { fmt, parseDate, aoaOf, readWb, readMasterBytes, writeMasterBytes, MAX_USERS } = D;

  /* one write at a time inside this process (read-modify-write of the Excel) */
  let chain = Promise.resolve();
  const serial = fn => { const p = chain.then(fn); chain = p.catch(() => {}); return p; };
  const toBuf = wb => XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

  function addAudit(wb, who, action, detail) {
    let nm = wb.SheetNames.find(n => n.trim().toLowerCase() === 'audit log');
    if (!nm) { nm = AUDIT_SHEET; XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Time (IST)', 'User', 'Action', 'Details']]), nm); }
    XLSX.utils.sheet_add_aoa(wb.Sheets[nm], [[nowIST(), who, action, String(detail).slice(0, 500)]], { origin: -1 });
    const a = aoaOf(wb.Sheets[nm]);
    if (a.length > AUDIT_MAX) wb.Sheets[nm] = XLSX.utils.aoa_to_sheet([a[0], ...a.slice(-AUDIT_KEEP)]);
  }

  /* validate + normalise the fields a user wants to change */
  function cleanChanges(ch, db) {
    const out = {};
    for (const [k, raw] of Object.entries(ch || {})) {
      const kind = FIELDS[k];
      if (!kind) throw bad(`'${k}' edit nahi kiya ja sakta`);
      let v = String(raw ?? '').trim();
      if (kind === 'stage' || kind === 'status') {
        const pool = new Set([...(kind === 'stage' ? STAGES : STATUSES), ...db.rows.map(r => r[k]).filter(Boolean)]);
        const hit = [...pool].find(x => String(x).toLowerCase() === v.toLowerCase());
        if (!hit) throw bad(`'${v}' valid ${k} nahi hai`);
        v = hit;
      } else if (v === '') {
        if (k !== 'Payment Date') throw bad(`${k} khali nahi ho sakta`);
      } else {
        const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(v);
        if (!m) throw bad(`${k}: date dd/mm/yyyy format mein do`);
        const dt = new Date(Date.UTC(+m[3], +m[2] - 1, +m[1]));
        if (dt.getUTCDate() !== +m[1] || dt.getUTCMonth() !== +m[2] - 1 || +m[3] < 2000 || +m[3] > 2100) throw bad(`${k}: valid date nahi hai`);
        v = `${pad(+m[1])}/${pad(+m[2])}/${m[3]}`;
      }
      out[k] = v;
    }
    return out;
  }

  /* change fields on given Excel rows of one project tab (rowNums are 1-based Excel row numbers) */
  function updateSite(sheet, siteId, rowNums, changes, who) {
    return serial(async () => {
      const wb = readWb(await readMasterBytes());
      const ws = wb.Sheets[sheet];
      if (!ws) throw bad('Project tab Excel mein nahi mila', 404);
      const aoa = aoaOf(ws), h = (aoa[0] || []).map(x => String(x ?? '').trim());
      const sc = h.indexOf('Project Site No.');
      const idx = k => h.indexOf(k);
      for (const k of Object.keys(changes)) if (idx(k) < 0) throw bad(`Excel mein '${k}' column nahi mila`);
      const olds = {}; Object.keys(changes).forEach(k => { olds[k] = new Set(); });
      for (const n of rowNums) {
        const rr = aoa[n - 1];
        if (!rr || String(fmt(rr[sc])).trim() !== String(siteId).trim()) throw bad('Excel mein rows badal gayi hain. Page refresh karke dobara try karein.', 409);
        const cur = k => String(fmt(rr[idx(k)]) ?? '');
        const ps = parseDate(changes['Plan Start Date'] ?? cur('Plan Start Date')), pe = parseDate(changes['Plan Expiry Date'] ?? cur('Plan Expiry Date'));
        if (ps !== null && pe !== null && pe < ps) throw bad('Plan Expiry date, Plan Start date se pehle nahi ho sakti');
      }
      const rg = XLSX.utils.decode_range(ws['!ref'] || 'A1');
      for (const n of rowNums) {
        for (const [k, v] of Object.entries(changes)) {
          const c = idx(k);
          olds[k].add(String(fmt(aoa[n - 1][c]) ?? '') || '(blank)');
          const addr = XLSX.utils.encode_cell({ r: n - 1, c });
          if (v === '') delete ws[addr]; else ws[addr] = { t: 's', v };
          if (c > rg.e.c) rg.e.c = c;
          if (n - 1 > rg.e.r) rg.e.r = n - 1;
        }
      }
      ws['!ref'] = XLSX.utils.encode_range(rg);
      const detail = `${sheet} · ${siteId} · ${rowNums.length} row(s) · ` + Object.keys(changes).map(k => `${k}: ${[...olds[k]].join('/')} → ${changes[k] || '(blank)'}`).join('; ');
      addAudit(wb, who, 'Edit', detail);
      await writeMasterBytes(toBuf(wb), `CRM edit by ${who}: ${sheet} ${siteId}`);
      return { ok: true, rows: rowNums.length };
    });
  }

  /* add / update / delete a user in the "Login Creds" sheet */
  function findLogin(wb) {
    return wb.SheetNames.find(n => n.trim().toLowerCase() === 'login creds')
      || wb.SheetNames.find(n => String(wb.Sheets[n]['A1']?.v ?? '').trim().toLowerCase() === 'email');
  }
  function userOp(op, d, who) {
    return serial(async () => {
      const wb = readWb(await readMasterBytes());
      const nm = findLogin(wb);
      const users = usersFromAoa(nm ? aoaOf(wb.Sheets[nm]) : [], Infinity);
      const known = wb.SheetNames.filter(n => n !== nm && n.trim().toLowerCase() !== 'audit log' && String(wb.Sheets[n]['A1']?.v ?? '').trim() === 'Project Site No.');
      const email = String(d.email || '').trim(), key = email.toLowerCase();
      const i = users.findIndex(u => u.email.toLowerCase() === key);
      const me = String(who).toLowerCase();
      let action, detail;
      if (op === 'delete') {
        if (i < 0) throw bad('User nahi mila', 404);
        if (key === me) throw bad('Aap apna khud ka account delete nahi kar sakte');
        users.splice(i, 1);
        action = 'User removed'; detail = email;
      } else {
        if (!email || /\s/.test(email)) throw bad('Email / username sahi daalo (spaces nahi)');
        const role = d.role === 'admin' ? 'admin' : 'user';
        const projects = d.projects === '*' ? '*' : (Array.isArray(d.projects) ? d.projects.filter(p => known.includes(p)) : []);
        const perms = (Array.isArray(d.perms) ? d.perms : []).filter(p => PERMS.includes(p));
        const pw = String(d.password || '');
        if (i < 0) {
          if (users.length >= MAX_USERS) throw bad(`Maximum ${MAX_USERS} users hi allowed hain`);
          if (pw.length < 4) throw bad('Password kam se kam 4 characters ka rakho');
          users.push({ email, password: pw, role, projects, perms });
          action = 'User added';
        } else {
          const u = users[i];
          if (key === me && role !== u.role) throw bad('Aap apna khud ka role change nahi kar sakte');
          if (pw) { if (pw.length < 4) throw bad('Password kam se kam 4 characters ka rakho'); u.password = pw; }
          Object.assign(u, { role, projects, perms });
          action = 'User updated';
        }
        detail = `${email} · ${role} · projects: ${role === 'admin' || projects === '*' ? 'all' : projects.join(';') || 'none'} · rights: ${role === 'admin' ? 'all' : perms.join(';') || 'none'}${pw ? ' · password changed' : ''}`;
      }
      if (!users.some(u => u.role === 'admin')) throw bad('Kam se kam ek admin hona zaroori hai');
      const ws = XLSX.utils.aoa_to_sheet([USER_HEAD, ...users.map(userRow)]);
      if (nm) wb.Sheets[nm] = ws; else XLSX.utils.book_append_sheet(wb, ws, 'Login Creds');
      addAudit(wb, who, action, detail);
      await writeMasterBytes(toBuf(wb), `CRM admin (${who}): ${action} ${email}`);
      return { ok: true };
    });
  }

  return { STAGES, STATUSES, PERMS, usersFromAoa, effPerms, can, allowOf, adminUser, cleanChanges, updateSite, userOp, serial };
};

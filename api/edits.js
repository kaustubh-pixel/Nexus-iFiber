/* Edits + user admin. Storage-agnostic: everything goes through the `store` transaction API (see api/store.js),
 * so the same code works on Google Sheets (production) and on data/crm.xlsx (localhost).
 *
 *  - "Login Creds" tab columns: email | Password | Role | Projects | Permissions   (any extra columns are kept as they are)
 *      Role         admin | user                       (blank = user; if nobody is admin, the first row acts as admin)
 *      Projects     * (all) | TATA;Sapphire | (none)   (blank = all projects)
 *      Permissions  edit;upload;passwords | none       (blank = upload;passwords, i.e. what users could do before)
 *  - "Audit Log" tab (auto-created): Time (IST) | User | Action | Details
 */
const STAGES = ['Feasibility', 'New', 'Configuration & Installation', 'Live', 'Closure'];
const STATUSES = ['Active', 'Suspended', 'Inactive'];
const PERMS = ['edit', 'upload', 'passwords'];
const FIELDS = { 'Project Stage': 'stage', 'Status': 'status', 'Plan Start Date': 'date', 'Plan Expiry Date': 'date', 'Payment Date': 'date' };
const USER_HEAD = ['email', 'Password', 'Role', 'Projects', 'Permissions'];
const pad = n => String(n).padStart(2, '0');
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });

/* ------------------------------------------------ users (pure helpers) */
const headIdx = (aoa, name) => (aoa[0] || []).findIndex(x => String(x ?? '').trim().toLowerCase() === name);
function usersFromAoa(aoa, max) {
  const ix = { role: headIdx(aoa, 'role'), projects: headIdx(aoa, 'projects'), perms: headIdx(aoa, 'permissions') };
  const used = new Set([0, 1, ix.role, ix.projects, ix.perms]);
  const users = [];
  for (const r of aoa.slice(1)) {
    if (r[0] === '' || r[0] == null || users.length >= max) continue;
    const get = k => (ix[k] >= 0 ? String(r[ix[k]] ?? '').trim() : '');
    const pr = get('projects'), pm = get('perms').toLowerCase(), extra = {};
    r.forEach((v, i) => { if (!used.has(i) && v !== '' && v != null) extra[i] = v; });
    users.push({
      email: String(r[0]).trim(),
      password: String(r[1] ?? ''),
      role: get('role').toLowerCase() === 'admin' ? 'admin' : 'user',
      projects: pr === '' || pr === '*' ? '*' : pr === '(none)' ? [] : pr.split(';').map(s => s.trim()).filter(Boolean),
      perms: pm === '' ? ['upload', 'passwords'] : pm === 'none' ? [] : pm.split(/[;,]/).map(s => s.trim()).filter(x => PERMS.includes(x)),
      extra,
    });
  }
  if (users.length && !users.some(u => u.role === 'admin')) users[0].role = 'admin';
  return users;
}
/* write users back, keeping the sheet's own column order and any extra columns */
function loginAoa(oldAoa, users) {
  const head = (oldAoa[0] || USER_HEAD).map(x => String(x ?? '').trim());
  if (head.length < 2) head.push(...USER_HEAD.slice(head.length));
  const slot = {};
  for (const k of ['Role', 'Projects', 'Permissions']) { let i = headIdx([head], k.toLowerCase()); if (i < 0) { head.push(k); i = head.length - 1; } slot[k] = i; }
  const rows = users.map(u => {
    const r = new Array(head.length).fill('');
    for (const [i, v] of Object.entries(u.extra || {})) if (+i < r.length) r[+i] = v;
    r[0] = u.email; r[1] = u.password; r[slot.Role] = u.role;
    r[slot.Projects] = u.projects === '*' ? '*' : u.projects.length ? u.projects.join(';') : '(none)';
    r[slot.Permissions] = u.perms.length ? u.perms.join(';') : 'none';
    return r;
  });
  return [head, ...rows];
}
const effPerms = u => (u.role === 'admin' ? PERMS.slice() : u.perms);
const can = (u, p) => !!u && effPerms(u).includes(p);
const allowOf = u => (u.role === 'admin' || u.projects === '*' ? null : new Set(u.projects));
const adminUser = u => ({ email: u.email, role: u.role, projects: u.role === 'admin' ? '*' : u.projects, perms: effPerms(u) });

module.exports = function (D) {
  const { store, fmt, parseDate, MAX_USERS } = D;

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

  /* change fields on given rows of one project tab (rowNums are 1-based sheet row numbers) */
  function updateSite(sheet, siteId, rowNums, changes, who) {
    return store.transaction(`CRM edit by ${who}: ${sheet} ${siteId}`, async tx => {
      if (!(await tx.sheetNames()).includes(sheet)) throw bad('Project tab Sheet mein nahi mila', 404);
      const { header: h, rows } = await tx.rows(sheet, rowNums);
      const sc = h.indexOf('Project Site No.'), idx = k => h.indexOf(k);
      for (const k of Object.keys(changes)) if (idx(k) < 0) throw bad(`Sheet mein '${k}' column nahi mila`);
      const olds = {}; Object.keys(changes).forEach(k => { olds[k] = new Set(); });
      for (const n of rowNums) {
        const rr = rows.get(n);
        if (!rr || String(fmt(rr[sc])).trim() !== String(siteId).trim()) throw bad('Sheet mein rows badal gayi hain. Page refresh karke dobara try karein.', 409);
        const cur = k => String(fmt(rr[idx(k)]) ?? '');
        const ps = parseDate(changes['Plan Start Date'] ?? cur('Plan Start Date')), pe = parseDate(changes['Plan Expiry Date'] ?? cur('Plan Expiry Date'));
        if (ps !== null && pe !== null && pe < ps) throw bad('Plan Expiry date, Plan Start date se pehle nahi ho sakti');
      }
      for (const n of rowNums) {
        for (const [k, v] of Object.entries(changes)) {
          olds[k].add(String(fmt(rows.get(n)[idx(k)]) ?? '') || '(blank)');
          tx.set(sheet, n - 1, idx(k), v);
        }
      }
      tx.audit(who, 'Edit', `${sheet} · ${siteId} · ${rowNums.length} row(s) · ` + Object.keys(changes).map(k => `${k}: ${[...olds[k]].join('/')} → ${changes[k] || '(blank)'}`).join('; '));
      return { ok: true, rows: rowNums.length };
    });
  }

  /* add / update / delete a user in the "Login Creds" tab */
  function userOp(op, d, who) {
    return store.transaction(`CRM admin (${who})`, async tx => {
      const names = await tx.sheetNames(), hd = await tx.heads();
      const nm = names.find(n => n.trim().toLowerCase() === 'login creds') || names.find(n => ((hd[n] || [])[0] || '').toLowerCase() === 'email') || null;
      const oldAoa = nm ? await tx.aoa(nm) : [];
      const users = usersFromAoa(oldAoa, Infinity);
      const known = names.filter(n => n !== nm && n.trim().toLowerCase() !== 'audit log' && (hd[n] || []).includes('Project Site No.'));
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
          users.push({ email, password: pw, role, projects, perms, extra: {} });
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
      tx.users(nm, loginAoa(oldAoa, users));
      tx.audit(who, action, detail);
      return { ok: true };
    });
  }

  return { STAGES, STATUSES, PERMS, usersFromAoa, effPerms, can, allowOf, adminUser, cleanChanges, updateSite, userOp };
};

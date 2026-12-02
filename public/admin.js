/* Edit tools (stage / dates / plan status) + Admin panel.
 * Loaded BEFORE app.js; it only uses app.js globals ($, api, esc, chip, ME, META, openSite, closeModal) at call time. */
const can = p => !!ME && (ME.role === 'admin' || (ME.perms || []).includes(p));
const sgOf = s => { s = String(s || '').toLowerCase(); return s === 'live' ? 'live' : s.includes('clos') ? 'closure' : 'pipeline'; };
const post = (route, body) => api(route, {}, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
let DIRTY = false;   // something was saved -> refresh the page behind the modal when it closes

function toast(msg, bad) {
  let t = $('#toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.appendChild(t); }
  t.className = 'toast show' + (bad ? ' bad' : ''); t.textContent = msg;
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), 2800);
}

/* ---------- date helpers (Excel uses dd/mm/yyyy, <input type=date> uses yyyy-mm-dd) ---------- */
const p2 = n => String(n).padStart(2, '0');
const dmy2iso = s => { const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(s || '').trim()); return m ? `${m[3]}-${p2(m[2])}-${p2(m[1])}` : ''; };
const iso2dmy = s => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || ''); return m ? `${m[3]}/${m[2]}/${m[1]}` : ''; };
const todayISO = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
function addDaysISO(iso, n) { const [y, m, d] = iso.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); }
function planEndISO(startISO, months) {          // start + N months - 1 day  (17/08 -> 16/09)
  if (!startISO) return '';
  const [y, m, d] = startISO.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1 + months, d));
  if (t.getUTCDate() !== d) t.setUTCDate(0);     // 31 Jan + 1 month -> last day of Feb
  return addDaysISO(t.toISOString().slice(0, 10), -1);
}
const durFor = n => /year|annual|12\s*month/i.test(n) ? 12 : /half|6\s*month/i.test(n) ? 6 : /quarter|3\s*month/i.test(n) ? 3 : 1;

/* ---------- site modal: stage button + per-connection edit / renew ---------- */
function stagePanelHtml(d) {
  return `<div class="stagepanel hidden" id="stgPanel"><span class="muted">Stage for all ${d.rows.length} connection${d.rows.length > 1 ? 's' : ''} of this site:</span>
    ${META.stages.map(s => `<button type="button" class="stg ${sgOf(s)} ${s === d.stage ? 'on' : ''}" data-s="${esc(s)}">${esc(s)}</button>`).join('')}</div>`;
}
const connBtns = r => can('edit')
  ? `<div class="conn-act"><button class="btn sm" data-act="renew" data-row="${r._row}">Renew / new payment</button><button class="btn sm" data-act="edit" data-row="${r._row}">Edit dates &amp; status</button></div><div class="efwrap" id="ef-${r._row}"></div>`
  : '';

async function saveEdit(d, body, errEl) {
  let res;
  try { res = await post('update', { sheet: d.sheet, site: d.id, ...body }); }
  catch (e) { if (e.message === 'login') return; if (errEl) errEl.textContent = e.message; else toast(e.message, true); return; }
  DIRTY = true; toast('Saved ✓');
  await openSite(d.sheet, d.id, undefined, res.site);   // server sends the fresh site back, so we show exactly what was saved
}

function rowForm(r, mode) {
  const renew = mode === 'renew', today = todayISO(), oldExp = dmy2iso(r['Plan Expiry Date']);
  const dur = durFor(r['Plan Name'] || '');
  const start = renew ? (oldExp && oldExp >= today ? addDaysISO(oldExp, 1) : today) : dmy2iso(r['Plan Start Date']);
  const exp = renew ? planEndISO(start, dur) : oldExp;
  const pay = renew ? today : dmy2iso(r['Payment Date']);
  const opts = (list, cur) => [...new Set([...list, cur].filter(Boolean))].map(x => `<option ${x === cur ? 'selected' : ''}>${esc(x)}</option>`).join('');
  return `<form class="eform" autocomplete="off">
    <div class="ehead">${renew ? 'New payment / renew plan' : 'Edit connection'} <span class="muted">· ${esc(r['Operator: Account Name'] || '')} ${esc(r['Plan Name'] || '')}</span></div>
    <div class="egrid">
      <label>Payment date<input type="date" name="pay" value="${pay}"></label>
      <label>Plan start<input type="date" name="start" value="${start}"></label>
      ${renew ? `<label>Duration<select name="dur">${[1, 3, 6, 12].map(n => `<option value="${n}" ${n === dur ? 'selected' : ''}>${n} month${n > 1 ? 's' : ''}</option>`).join('')}</select></label>` : ''}
      <label>Plan expiry<input type="date" name="exp" value="${exp}"></label>
      <label>Plan status<select name="status">${opts(META.statuses, r['Status'])}</select></label>
      <label>Stage (this connection)<select name="stage">${opts(META.stages, r['Project Stage'])}</select></label>
    </div>
    <div class="eact"><span class="err"></span><button type="button" class="btn sm" data-x>Cancel</button><button class="btn primary sm" type="submit">Save</button></div></form>`;
}

function openForm(d, row, mode) {
  const r = d.rows.find(x => x._row === row), box = $('#ef-' + row);
  if (!r || !box) return;
  const same = box.dataset.mode === mode && box.innerHTML;
  document.querySelectorAll('.efwrap').forEach(x => { x.innerHTML = ''; x.dataset.mode = ''; });
  if (same) return;
  box.dataset.mode = mode; box.innerHTML = rowForm(r, mode);
  const f = box.querySelector('form'), el = f.elements;
  if (el.dur) { const recalc = () => { el.exp.value = planEndISO(el.start.value, +el.dur.value); }; el.start.onchange = recalc; el.dur.onchange = recalc; }
  f.querySelector('[data-x]').onclick = () => { box.innerHTML = ''; box.dataset.mode = ''; };
  f.onsubmit = async e => {
    e.preventDefault();
    const ch = {}, err = f.querySelector('.err');
    const cmp = (k, v) => { if (v !== String(r[k] ?? '')) ch[k] = v; };
    cmp('Payment Date', iso2dmy(el.pay.value)); cmp('Plan Start Date', iso2dmy(el.start.value)); cmp('Plan Expiry Date', iso2dmy(el.exp.value));
    cmp('Status', el.status.value); cmp('Project Stage', el.stage.value);
    if (!Object.keys(ch).length) { err.textContent = 'Kuch change nahi hua'; return; }
    f.querySelector('button[type=submit]').disabled = true;
    await saveEdit(d, { rows: [row], changes: ch }, err);
    const b = f.querySelector('button[type=submit]'); if (b) b.disabled = false;
  };
  box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

function wireEdit(d, focusRow) {
  if (!can('edit')) return;
  const sb = $('#stgBtn'); if (sb) sb.onclick = () => $('#stgPanel').classList.toggle('hidden');
  document.querySelectorAll('#stgPanel .stg').forEach(b => b.onclick = async () => {
    if (b.dataset.s === d.stage) return;
    if (!confirm(`"${d.name || d.id}" ke saare ${d.rows.length} connection(s) ka stage "${b.dataset.s}" kar dein?`)) return;
    await saveEdit(d, { rows: 'all', changes: { 'Project Stage': b.dataset.s } });
  });
  document.querySelectorAll('#modalCard [data-act]').forEach(b => b.onclick = () => openForm(d, +b.dataset.row, b.dataset.act));
  if (focusRow) openForm(d, focusRow, 'renew');
}

/* ---------- admin panel ---------- */
const PERM_LABEL = { edit: 'Edit stage, dates & plan status', upload: 'Upload Excel', passwords: 'View ISP passwords' };
let ADM = null;

async function admin() {
  ADM = await api('users');
  const d = ADM, full = d.users.length >= d.max;
  $('#view').innerHTML = `
  <div class="hello"><div><h2>Admin panel</h2><span class="muted">Users, project access aur rights yahin se manage karein</span></div>
    <span class="chip plain">${d.users.length} / ${d.max} users</span></div>
  <div class="panel"><h4>Users <button class="btn primary sm" id="addU" ${full ? 'disabled title="Maximum users reached"' : ''}>+ Add user</button></h4>
    <div class="tablewrap"><table><thead><tr><th>User</th><th>Role</th><th>Project access</th><th>Rights</th><th></th></tr></thead><tbody>
    ${d.users.map((u, i) => {
      const you = u.email.toLowerCase() === ME.email.toLowerCase();
      const access = u.role === 'admin' || u.projects === '*' ? chip('All projects', 'g') : u.projects.length ? u.projects.map(p => chip(p, 'b')).join(' ') : chip('No projects', 'r');
      const rights = u.role === 'admin' ? chip('Full access', 'b') : u.perms.length ? u.perms.map(p => chip(PERM_LABEL[p], 'plain')).join(' ') : chip('View only', 'plain');
      return `<tr><td><b>${esc(u.email)}</b>${you ? ' <span class="muted">(you)</span>' : ''}</td><td>${chip(u.role, u.role === 'admin' ? 'b' : 'plain')}</td>
        <td><div class="chips">${access}</div></td><td><div class="chips">${rights}</div></td>
        <td style="text-align:right;white-space:nowrap"><button class="btn sm" data-edit="${i}">Edit</button> <button class="btn sm" data-del="${i}" ${you ? 'disabled' : ''}>Remove</button></td></tr>`;
    }).join('')}</tbody></table></div>
    <p class="muted" style="margin:12px 0 0;font-size:12px">Admin ko sab projects aur sab rights milte hain. Baaki users ko aap project-wise access aur rights dete hain.</p></div>
  <div class="panel" style="margin-top:16px"><h4>Recent activity <span class="muted" style="font-weight:400">last ${d.audit.length} changes</span></h4>
    <div class="tablewrap audit" style="max-height:380px"><table><thead><tr><th>Time (IST)</th><th>User</th><th>Action</th><th>Details</th></tr></thead><tbody>
    ${d.audit.map(a => `<tr><td class="mono" style="white-space:nowrap">${esc(a.t)}</td><td>${esc(a.u)}</td><td>${esc(a.a)}</td><td>${esc(a.d)}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">Abhi koi change nahi hua</td></tr>'}
    </tbody></table></div></div>`;
  $('#addU').onclick = () => userForm(null);
  document.querySelectorAll('[data-edit]').forEach(b => b.onclick = () => userForm(d.users[+b.dataset.edit]));
  document.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
    const u = d.users[+b.dataset.del];
    if (!confirm(`User "${u.email}" ko remove kar dein?`)) return;
    try { await post('deluser', { email: u.email }); toast('User removed'); admin(); } catch (e) { toast(e.message, true); }
  });
}

function userForm(u) {
  const isNew = !u, self = u && u.email.toLowerCase() === ME.email.toLowerCase();
  u = u || { email: '', role: 'user', projects: [], perms: [] };
  const all = u.projects === '*';
  $('#modal').classList.remove('hidden'); document.body.style.overflow = 'hidden';
  $('#modalCard').innerHTML = `
  <div class="m-head"><div><h2>${isNew ? 'Add user' : 'Edit user'}</h2><div class="muted">${isNew ? 'Naya login banayein' : esc(u.email)}</div></div>
    <button class="x" onclick="closeModal()" aria-label="Close">×</button></div>
  <form class="m-body uform" id="uForm" autocomplete="off">
    <label>Email / username<input name="email" value="${esc(u.email)}" ${isNew ? '' : 'readonly'} required></label>
    <label>Password <span class="muted">${isNew ? '(kam se kam 4 characters)' : '(khali chhodo to same rahega)'}</span>
      <input name="password" type="text" autocomplete="new-password" ${isNew ? 'required minlength="4"' : 'placeholder="••••••••"'}></label>
    <label>Role<select name="role" ${self ? 'disabled title="Apna role change nahi kar sakte"' : ''}><option value="user">User</option><option value="admin">Admin (sab access + user management)</option></select></label>
    <fieldset id="fsAccess"><legend>Project access</legend>
      <label class="chk"><input type="radio" name="scope" value="all" ${all ? 'checked' : ''}> All projects (naye projects bhi)</label>
      <label class="chk"><input type="radio" name="scope" value="sel" ${all ? '' : 'checked'}> Sirf selected projects</label>
      <div class="chkgrid" id="projBox">${ADM.projects.map(p => `<label class="chk"><input type="checkbox" name="proj" value="${esc(p)}" ${!all && u.projects.includes(p) ? 'checked' : ''}> ${esc(p)}</label>`).join('') || '<span class="muted">Abhi koi project nahi</span>'}</div></fieldset>
    <fieldset id="fsRights"><legend>Rights</legend>
      ${ADM.perms.map(p => `<label class="chk"><input type="checkbox" name="perm" value="${p}" ${u.perms.includes(p) ? 'checked' : ''}> ${PERM_LABEL[p]}</label>`).join('')}</fieldset>
    <div class="err" id="uErr"></div>
    <div class="eact"><button type="button" class="btn" onclick="closeModal()">Cancel</button><button class="btn primary" type="submit">${isNew ? 'Create user' : 'Save changes'}</button></div>
  </form>`;
  const f = $('#uForm'), el = f.elements;
  el.role.value = u.role;
  const sync = () => {
    const adm = el.role.value === 'admin', allp = el.scope.value === 'all';
    $('#fsAccess').disabled = adm; $('#fsRights').disabled = adm;
    document.querySelectorAll('[name=proj]').forEach(x => { x.disabled = adm || allp; });
    $('#projBox').classList.toggle('off', adm || allp);
  };
  el.role.onchange = sync; document.querySelectorAll('[name=scope]').forEach(x => { x.onchange = sync; }); sync();
  f.onsubmit = async e => {
    e.preventDefault();
    const role = el.role.value;
    const body = { email: el.email.value.trim(), password: el.password.value, role,
      projects: role === 'admin' || el.scope.value === 'all' ? '*' : [...document.querySelectorAll('[name=proj]:checked')].map(x => x.value),
      perms: [...document.querySelectorAll('[name=perm]:checked')].map(x => x.value) };
    try { await post('saveuser', body); } catch (err) { if (err.message !== 'login') $('#uErr').textContent = err.message; return; }
    closeModal(); toast('User saved ✓'); admin();
    if (self) { try { ME = await (await fetch('/api/index?route=me', { credentials: 'same-origin' })).json(); } catch (x) {} }
  };
}

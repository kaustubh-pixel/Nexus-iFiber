const $ = (s, r = document) => r.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const api = async (route, params = {}, opt = {}) => {
  const qs = new URLSearchParams({ route, ...params }).toString();
  const r = await fetch('/api/index?' + qs, { credentials: 'same-origin', ...opt });
  if (r.status === 401 && route !== 'login') { showLogin(); throw new Error('login'); }
  const j = await r.json();
  if (!r.ok && route !== 'login') throw new Error(j.error || r.status);
  return j;
};
const debounce = (f, ms = 300) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => f(...a), ms); }; };
const statusCls = s => ({ Active: 'g', Suspended: 'o', Inactive: 'r' }[s] || 'plain');
const sgCls = sg => ({ live: 'g', pipeline: 'b', closure: 'r' }[sg] || 'plain');
const chip = (t, c) => `<span class="chip ${c || ''}">${esc(t)}</span>`;
const inr = n => '₹' + Number(n || 0).toLocaleString('en-IN');
let META = null, ME = null;

/* ---------- auth ---------- */
function showLogin() { $('#app').classList.add('hidden'); $('#login').classList.remove('hidden'); }
$('#loginForm').onsubmit = async e => {
  e.preventDefault();
  const j = await api('login', {}, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: $('#email').value, password: $('#password').value }) }).catch(() => ({ ok: false, error: 'Server error' }));
  if (j.ok) { $('#password').value = ''; $('#loginErr').textContent = ''; boot(); } else $('#loginErr').textContent = j.error || 'Login failed';
};
$('#logout').onclick = async () => { await api('logout').catch(() => {}); location.hash = ''; showLogin(); };

async function boot() {
  const me = await fetch('/api/index?route=me', { credentials: 'same-origin' });
  if (!me.ok) return showLogin();
  ME = await me.json();
  META = await api('meta');
  $('#login').classList.add('hidden'); $('#app').classList.remove('hidden');
  $('#whoEmail').textContent = ME.email; $('#avatar').textContent = ME.email[0]; $('#whoRole').textContent = ME.role === 'admin' ? 'Admin' : 'User';
  const isAdm = ME.role === 'admin';
  $('#navAdmin').classList.toggle('hidden', !isAdm); $('#lblAdmin').classList.toggle('hidden', !isAdm);
  $('#navUpload').classList.toggle('hidden', !(can('upload') && ME.projects === '*'));
  const [sc, st] = { sheets: ['g', 'Google Sheets'], github: ['g', 'Synced: GitHub'] }[ME.storage] || ['o', 'Local file mode'];
  $('#storage').className = 'chip ' + sc; $('#storage').textContent = st;
  refreshBadge();
  router();
}
async function refreshBadge() {
  try {
    const s = await api('stats'); const n = s.payments.reduce((a, p) => a + p.count, 0);
    $('#payBadge').textContent = n; $('#payBadge').classList.toggle('hidden', !n);
  } catch (e) {}
}

/* ---------- router ---------- */
const views = { dashboard, sites, payments, isp, upload, admin };
const TITLES = { dashboard: 'Dashboard', sites: 'Sites', payments: 'Payments', isp: 'ISP Connections', upload: 'Upload Excel', admin: 'Admin panel' };
function router() {
  const name = (location.hash.replace('#/', '') || 'dashboard').split('?')[0];
  const v = views[name] && (name !== 'admin' || ME.role === 'admin') ? name : 'dashboard';
  document.querySelectorAll('[data-nav]').forEach(a => a.classList.toggle('on', a.dataset.nav === v));
  $('#crumb').innerHTML = `Main Menu / <b>${TITLES[v]}</b>`;
  $('#view').innerHTML = '<div class="empty">Loading…</div>';
  views[v]().catch(e => { if (e.message !== 'login') $('#view').innerHTML = `<div class="empty">Error: ${esc(e.message)}</div>`; });
}
window.addEventListener('hashchange', router);

/* ---------- shared bits ---------- */
function ageBadge(d) {
  if (d === '' || d === null || d === undefined) return '<span class="muted">—</span>';
  const c = d < 0 ? 'r' : d <= 1 ? 'r2' : d <= 5 ? 'o' : 'g';
  return `<span class="age ${c}" title="${d < 0 ? 'Expired ' + (-d) + ' day(s) ago' : d === 0 ? 'Expires today' : d + ' day(s) left'}">${d}d</span>`;
}
function pwCell(v, h) { if (h) return '<span class="muted" title="Admin ne password access nahi diya">🔒 hidden</span>'; return v ? `<span class="pw mono" data-v="${esc(v)}" title="click to show / copy">••••••</span>` : '—'; }
document.addEventListener('click', e => {
  const p = e.target.closest('.pw'); if (!p) return;
  e.stopPropagation();
  if (p.textContent.startsWith('•')) { p.textContent = p.dataset.v; p.style.letterSpacing = 0; p.style.color = 'inherit'; }
  else { navigator.clipboard?.writeText(p.dataset.v); p.textContent = '••••••'; p.removeAttribute('style'); }
});
function pager(d, fn, label) {
  window.__pg = fn;
  return `<div class="pager"><span>${d.total} ${label}</span><div>
    <button class="btn" ${d.page <= 1 ? 'disabled' : ''} onclick="__pg(${d.page - 1})">Prev</button>
    <span style="align-self:center">${d.page} / ${d.pages}</span>
    <button class="btn" ${d.page >= d.pages ? 'disabled' : ''} onclick="__pg(${d.page + 1})">Next</button></div></div>`;
}
function donut(parts, size = 120) {
  const tot = parts.reduce((a, p) => a + p.v, 0) || 1, r = 44, C = 2 * Math.PI * r; let off = 0;
  return `<svg width="${size}" height="${size}" viewBox="0 0 120 120"><circle cx="60" cy="60" r="${r}" fill="none" stroke="#f0f2f4" stroke-width="14"/>
  ${parts.map(p => { const len = p.v / tot * C, s = `<circle cx="60" cy="60" r="${r}" fill="none" stroke="${p.color}" stroke-width="14" stroke-dasharray="${len} ${C - len}" stroke-dashoffset="${-off}" transform="rotate(-90 60 60)"/>`; off += len; return s; }).join('')}
  <text x="60" y="58" text-anchor="middle" font-size="20" font-weight="700" fill="#14171a">${tot.toLocaleString('en-IN')}</text><text x="60" y="75" text-anchor="middle" font-size="10" fill="#7a828a">connections</text></svg>`;
}
const stack = (l, p, c) => { const t = (l + p + c) || 1; return `<div class="stack"><span class="c-live" style="width:${l / t * 100}%"></span><span class="c-pipe" style="width:${p / t * 100}%"></span><span class="c-close" style="width:${c / t * 100}%"></span></div>`; };

/* ---------- dashboard ---------- */
async function dashboard() {
  const s = await api('stats');
  const st = s.status, h = new Date().getHours();
  const hi = h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
  const nm = ME.email.split('@')[0]; const due = ['Tomorrow', 'In 3 days', 'In 5 days'], dc = ['r2', 'o', 'y'];
  const maxIsp = Math.max(...s.top_isps.map(i => i.count), 1);
  const openProj = s.projects;
  $('#view').innerHTML = `
  <div class="hello"><div><h2>${hi}, ${esc(nm[0].toUpperCase() + nm.slice(1))} 👋</h2><span class="muted">${new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</span></div>
    <span class="muted">${s.sites} of ${META.capacity} site capacity used</span></div>
  <div class="hero">
    <div><b>${s.sites.toLocaleString('en-IN')}</b><span>Total sites</span></div>
    <div><b>${s.connections.toLocaleString('en-IN')}</b><span>Connections</span></div>
    <div><b>${s.isps.toLocaleString('en-IN')}</b><span>ISPs</span></div>
    <div><b>${s.projects.length}</b><span>Projects</span></div>
    <div><b>${(st.Active || 0).toLocaleString('en-IN')}</b><span>Active connections</span></div>
  </div>
  <div class="dgrid">
    <div class="panel"><h4>Payments due <a href="#/payments">View all →</a></h4>
      ${s.payments.map((p, i) => `<div class="due" onclick="location.hash='#/payments'"><div class="n ${dc[i]}">${p.count}</div><div><b>${due[i]}</b><small>Ageing ${p.days} day${p.days > 1 ? 's' : ''} · ${inr(p.amount)}</small></div><span class="muted">›</span></div>`).join('')}
      <div class="muted" style="font-size:12px;margin-top:6px">Active connections of non-closure sites</div></div>
    <div class="panel"><h4>Connection status</h4><div class="donutwrap">
      ${donut([{ v: st.Active || 0, color: '#22a55a' }, { v: st.Suspended || 0, color: '#e08a00' }, { v: st.Inactive || 0, color: '#e5484d' }])}
      <div class="legend"><div><i style="background:#22a55a"></i>Active<b>${st.Active || 0}</b></div><div><i style="background:#e08a00"></i>Suspended<b>${st.Suspended || 0}</b></div><div><i style="background:#e5484d"></i>Inactive<b>${st.Inactive || 0}</b></div></div></div>
      <div class="muted" style="font-size:12px;margin-top:12px"><span class="exp-r">${s.expired}</span> active plans past expiry · <span class="exp-o">${s.expiring7}</span> expiring within 7 days</div></div>
    <div class="panel"><h4>Site stages</h4>
      ${stack(s.stage.live, s.stage.pipeline, s.stage.closure)}
      <div class="legend" style="margin-top:14px">
        <div><i class="c-live"></i>Live<b>${s.stage.live}</b></div>
        <div><i class="c-pipe"></i>Pipeline <span class="muted">(Feasibility / New / Installation)</span><b>${s.stage.pipeline}</b></div>
        <div><i class="c-close"></i>Closure<b>${s.stage.closure}</b></div></div></div>
  </div>
  <div class="dsplit">
    <div class="panel"><h4>Projects · Live &amp; pipeline</h4><div class="proj">
      ${openProj.map(p => `<div class="pcard" onclick="openProject('${esc(p.name).replace(/'/g, '&#39;')}')">
        <div class="t"><b>${esc(p.name)}</b><span class="muted">${p.sites} sites · ${p.connections} connections</span></div>
        ${stack(p.live, p.pipeline, p.closure)}
        <div class="nums"><span><b style="color:var(--g-d)">${p.live}</b>Live</span><span><b style="color:var(--b)">${p.pipeline}</b>Pipeline</span><span><b style="color:var(--r)">${p.closure}</b>Closure</span></div></div>`).join('')}</div></div>
    <div class="panel closure-panel"><h4>Closure</h4>
      <div class="bigr">${s.stage.closure}</div><div class="muted" style="margin-bottom:10px">sites closed</div>
      ${openProj.map(p => `<div class="row"><span>${esc(p.name)}</span><b>${p.closure}</b></div>`).join('')}
      <button class="btn sm" style="margin-top:12px;width:100%" onclick="openProject('', 'closure')">View closure sites</button></div>
  </div>
  <div class="panel" style="margin-top:16px"><h4>Top ISPs <a href="#/isp">All ISPs →</a></h4>
    ${s.top_isps.map(i => `<div class="hbar" onclick="gotoIsp('${esc(i.name).replace(/'/g, '&#39;')}')"><span class="nm">${esc(i.name)}</span><div class="tr"><span style="width:${i.count / maxIsp * 100}%"></span></div><em>${i.count}</em></div>`).join('')}</div>`;
}
window.gotoIsp = n => { sessionStorage.setItem('isp', n); location.hash = '#/isp'; };
window.openProject = (p, stage) => { SQ = { q: '', project: p, state: '', status: '', stage: stage || 'open', page: 1 }; location.hash = '#/sites'; };

/* ---------- sites ---------- */
let SQ = { q: '', project: '', state: '', status: '', stage: 'open', page: 1 };
async function sites() {
  const s = await api('stats'), c = s.stage;
  const segs = [['open', 'Live + Pipeline', c.live + c.pipeline], ['live', 'Live', c.live], ['pipeline', 'Pipeline', c.pipeline], ['closure', 'Closure', c.closure], ['all', 'All', c.live + c.pipeline + c.closure]];
  $('#view').innerHTML = `
  <div class="bar"><div class="seg" id="seg">${segs.map(([k, l, n]) => `<button data-k="${k}" class="${SQ.stage === k ? 'on' : ''}">${l}<em>${n}</em></button>`).join('')}</div></div>
  <div class="bar">
    <input type="search" id="sq" placeholder="Search site no, name, city, ISP, username…" value="${esc(SQ.q)}">
    <select id="sp"><option value="">All projects</option>${Object.keys(META.projects).map(p => `<option ${SQ.project === p ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select>
    <select id="ss"><option value="">All states</option>${META.states.map(p => `<option ${SQ.state === p ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select>
    <select id="st"><option value="">Any status</option>${['Active', 'Suspended', 'Inactive'].map(p => `<option ${SQ.status === p ? 'selected' : ''}>${p}</option>`).join('')}</select>
  </div>
  <div class="sites-layout ${SQ.stage === 'closure' ? 'full' : ''}"><div id="sres"></div><aside class="side-panel ${SQ.stage === 'closure' ? 'hidden' : ''}" id="cside"></aside></div>`;
  const go = debounce(() => { SQ = { ...SQ, q: $('#sq').value, project: $('#sp').value, state: $('#ss').value, status: $('#st').value, page: 1 }; loadSites(); });
  $('#sq').oninput = go; ['#sp', '#ss', '#st'].forEach(i => $(i).onchange = go);
  document.querySelectorAll('#seg button').forEach(b => b.onclick = () => { SQ.stage = b.dataset.k; SQ.page = 1; sites(); });
  loadSites();
}
const siteCard = s => `
  <div class="card s-${s.sg}" data-id="${esc(s.id)}" data-sheet="${esc(s.sheet)}">
    <div class="card-h"><div><b>${esc(s.name || s.id)}</b><small>${esc(s.id)} · ${esc(s.sheet)}</small></div>
      <div style="text-align:right;display:flex;flex-direction:column;gap:4px;align-items:flex-end">${chip(s.stage || s.sg, sgCls(s.sg))}</div></div>
    <div class="card-b">
      <div class="kv"><small>City</small><div>${esc(s.city) || '—'}</div></div>
      <div class="kv"><small>State</small><div>${esc(s.state) || '—'}</div></div>
      <div class="kv" style="grid-column:1/-1"><small>ISPs (${s.count})</small><div>${esc(s.isps.join(', ')) || '—'}</div></div>
      <div style="grid-column:1/-1">${Object.entries(s.status).map(([k, v]) => chip(v + ' ' + k, statusCls(k))).join(' ')}</div>
    </div></div>`;
async function loadSites() {
  const f = { q: SQ.q, project: SQ.project, state: SQ.state, status: SQ.status };
  const d = await api('sites', { ...f, stage: SQ.stage, page: SQ.page });
  $('#sres').innerHTML = (d.items.length ? `<div class="grid">${d.items.map(siteCard).join('')}</div>` : '<div class="empty">Koi site nahi mili</div>')
    + pager(d, p => { SQ.page = p; loadSites(); }, 'sites');
  document.querySelectorAll('#sres .card').forEach(c => c.onclick = () => openSite(c.dataset.sheet, c.dataset.id));
  if (SQ.stage !== 'closure') {
    const cl = await api('sites', { ...f, stage: 'closure', size: 12 });
    $('#cside').innerHTML = `<h4><span>Closure <span class="chip r plain">${cl.total}</span></span></h4>
      <div class="list">${cl.items.map(s => `<div class="mini" data-id="${esc(s.id)}" data-sheet="${esc(s.sheet)}"><b>${esc(s.name || s.id)}</b><small>${esc(s.id)} · ${esc(s.city || s.sheet)}</small></div>`).join('') || '<div class="muted">No closure sites</div>'}</div>
      ${cl.total > 12 ? `<button class="btn sm" style="margin-top:10px" id="allcl">View all ${cl.total} →</button>` : ''}`;
    document.querySelectorAll('#cside .mini').forEach(c => c.onclick = () => openSite(c.dataset.sheet, c.dataset.id));
    const b = $('#allcl'); if (b) b.onclick = () => { SQ.stage = 'closure'; SQ.page = 1; sites(); };
  }
}

/* ---------- site modal (centered) ---------- */
function expCell(r) {
  const d = r._days, t = esc(r['Plan Expiry Date']) || '—';
  if (d === null || d === undefined) return t;
  return `<span class="${d < 0 ? 'exp-r' : d <= 7 ? 'exp-o' : ''}">${t}</span>`;
}
async function openSite(sheet, id, focusRow, pre) {
  const wasOpen = !$('#modal').classList.contains('hidden'), prev = $('#modalCard').scrollTop;
  $('#modal').classList.remove('hidden'); document.body.style.overflow = 'hidden';
  if (!wasOpen) $('#modalCard').innerHTML = '<div class="empty">Loading…</div>';
  let d;
  try { d = pre || await api('site', { sheet, id }); if (d.error) throw new Error(d.error); }
  catch (e) { if (e.message !== 'login') $('#modalCard').innerHTML = `<div class="empty">${esc(e.message)}<br><br><button class="btn" onclick="closeModal()">Close</button></div>`; return; }
  const cols = [...META.cols, 'Ageing'];
  const act = d.rows.filter(r => r.Status === 'Active').length, ed = can('edit');
  $('#modalCard').innerHTML = `
  <div class="m-head"><div><h2>${esc(d.name)}</h2>
    <div class="muted">${esc(d.id)} · ${esc(d.sheet)}</div></div>
    <div style="display:flex;gap:10px;align-items:flex-start">${chip(d.stage || d.sg, sgCls(d.sg))}${ed ? '<button class="btn sm" id="stgBtn" style="margin-top:-3px">Change stage</button>' : ''}<button class="x" onclick="closeModal()" aria-label="Close">×</button></div></div>
  ${ed ? stagePanelHtml(d) : ''}
  <div class="m-body">
    <p style="margin:14px 0 0">${esc(d.address)}</p>
    <div class="m-sum">${chip(d.rows.length + ' connection' + (d.rows.length > 1 ? 's' : ''), 'plain')}${chip(act + ' active', 'g')}</div>
    ${d.rows.map(r => `<div class="conn"><div class="conn-h"><b>${esc(r['Operator: Account Name']) || '(No ISP)'}</b>
      <div style="display:flex;gap:6px;align-items:center">${ageBadge(r.Ageing)} ${chip(r['Connection Type'], 'plain')} ${chip(r['Project Stage'], sgCls(r._sg))} ${chip(r['Status'], statusCls(r['Status']))}</div></div>
      <div class="conn-b">
        <div class="kv"><small>Plan</small><div>${esc(r['Plan Name']) || '—'}</div></div>
        <div class="kv"><small>Amount With GST</small><div>${esc(r['Amount With GST'])}</div></div>
        <div class="kv"><small>Plan start → expiry</small><div>${esc(r['Plan Start Date']) || '—'} → ${expCell(r)}</div></div>
        <div class="kv"><small>Payment date</small><div>${esc(r['Payment Date']) || '—'}</div></div>
        <div class="kv"><small>ID / Username</small><div class="mono">${esc(r['Username']) || '—'}</div></div>
        <div class="kv"><small>Password</small><div>${pwCell(r['Password'], r._pwH)}</div></div>
        ${r._dsl !== undefined ? `<div class="kv"><small>DSL / Modem ID (Airtel)</small><div>${r._dsl ? `<span class="dsl mono">${esc(r._dsl)}</span>` : '—'}</div></div><div class="kv"><small>Landline (LL)</small><div class="mono">${esc(r._ll) || '—'}</div></div>` : ''}
        ${connBtns(r)}
        <details><summary>All columns</summary><div class="all">${cols.map(c => `<div class="kv"><small>${esc(c)}</small><div>${esc(r[c]) || '—'}</div></div>`).join('')}</div></details>
      </div></div>`).join('')}
  </div>`;
  $('#modalCard').scrollTop = wasOpen ? prev : 0;
  wireEdit(d, focusRow);
}
function closeModal() {
  $('#modal').classList.add('hidden'); document.body.style.overflow = '';
  if (DIRTY) { DIRTY = false; refreshBadge(); router(); }   // show saved changes in the page behind
}
window.closeModal = closeModal;
$('.modal-bg').onclick = closeModal;
document.addEventListener('keydown', e => e.key === 'Escape' && closeModal());

/* ---------- payments ---------- */
let PQ = { q: '', project: '', only: 0 };
async function payments() {
  $('#view').innerHTML = `
  <div class="bar"><input type="search" id="pq" placeholder="Search site, ISP, username…" value="${esc(PQ.q)}">
    <select id="pp"><option value="">All projects</option>${Object.keys(META.projects).map(p => `<option ${PQ.project === p ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select></div>
  <div id="pres"></div>`;
  const go = debounce(() => { PQ.q = $('#pq').value; PQ.project = $('#pp').value; loadPay(); });
  $('#pq').oninput = go; $('#pp').onchange = go; loadPay();
}
async function loadPay() {
  const d = await api('payments', { q: PQ.q, project: PQ.project });
  const tc = ['r2', 'o', 'y'], tagc = ['r', 'o', 'b'];
  $('#pres').innerHTML = `
  <div class="tiles">${d.buckets.map((b, i) => `<div class="tile ${PQ.only === b.days ? 'on' : ''}" data-d="${b.days}">
    ${chip('Ageing ' + b.days, tagc[i] + ' plain').replace('class="chip', 'class="tag chip')}<small>${b.label}</small><b>${b.total}</b><small>${inr(b.amount)} due</small></div>`).join('')}</div>
  ${d.buckets.filter(b => !PQ.only || b.days === PQ.only).map((b, i) => `
    <div class="sec-h">${b.label} ${chip(b.total + ' connections', 'plain')} <span class="muted" style="font-weight:400">${inr(b.amount)}</span></div>
    <div class="tablewrap"><table><thead><tr><th>Site</th><th>ISP</th><th>Plan</th><th>Expiry</th><th>Ageing</th><th>Last payment</th><th>Amount (GST)</th><th>ISP support</th>${can('edit') ? '<th></th>' : ''}</tr></thead><tbody>
    ${b.items.map(r => `<tr class="row" data-sheet="${esc(r._sheet)}" data-id="${esc(r['Project Site No.'])}">
      <td><b>${esc(r['Site Name'])}</b><div class="muted mono">${esc(r['Project Site No.'])} · ${esc(r._sheet)}</div></td>
      <td>${esc(r['Operator: Account Name'])}</td><td>${esc(r['Plan Name'])}</td><td>${esc(r['Plan Expiry Date'])}</td><td>${ageBadge(r.Ageing)}</td>
      <td>${esc(r['Payment Date']) || '—'}</td><td>${inr(r['Amount With GST'])}</td><td class="mono">${esc(r['Operator Support - Contact No.']) || '—'}</td>${can('edit') ? `<td><button class="btn sm" data-renew="${r._row}">Renew</button></td>` : ''}</tr>`).join('') || '<tr><td colspan="9" class="empty">Is din koi payment due nahi</td></tr>'}
    </tbody></table></div>`).join('')}`;
  document.querySelectorAll('.tile').forEach(t => t.onclick = () => { const k = +t.dataset.d; PQ.only = PQ.only === k ? 0 : k; loadPay(); });
  document.querySelectorAll('#pres tr.row').forEach(tr => tr.onclick = () => openSite(tr.dataset.sheet, tr.dataset.id));
  document.querySelectorAll('#pres [data-renew]').forEach(b => b.onclick = e => { e.stopPropagation(); const tr = b.closest('tr'); openSite(tr.dataset.sheet, tr.dataset.id, +b.dataset.renew); });
}

/* ---------- ISP ---------- */
let IQ = { name: '', q: '', status: '', sort: '', page: 1 }, ISPQ = '';
async function isp() {
  const pre = sessionStorage.getItem('isp'); if (pre) { IQ.name = pre; IQ.page = 1; sessionStorage.removeItem('isp'); }
  $('#view').innerHTML = `<div class="split">
    <div class="isp-list"><input type="search" id="iq" placeholder="Find ISP (e.g. airtel)" value="${esc(ISPQ)}"><div class="isp-scroll" id="ilist"></div></div>
    <div id="iright"></div></div>`;
  $('#iq').oninput = debounce(() => { ISPQ = $('#iq').value; loadIspList(); });
  await loadIspList();
  if (!IQ.name) { const first = document.querySelector('.isp-item'); if (first) IQ.name = first.dataset.n; }
  loadIsp();
}
async function loadIspList() {
  const d = await api('isps', { q: ISPQ });
  $('#ilist').innerHTML = d.items.map(i => `<div class="isp-item ${i.name === IQ.name ? 'on' : ''}" data-n="${esc(i.name)}"><span>${esc(i.name)}</span><em>${i.count}</em></div>`).join('') || '<div class="empty">No ISP</div>';
  document.querySelectorAll('.isp-item').forEach(el => el.onclick = () => { IQ = { name: el.dataset.n, q: '', status: '', sort: '', page: 1 }; loadIspList(); loadIsp(); });
}
async function loadIsp() {
  if (!IQ.name) { $('#iright').innerHTML = '<div class="empty">ISP select karo</div>'; return; }
  const d = await api('isp', IQ);
  const dsl = d.airtel;
  $('#iright').innerHTML = `
  <h3 class="h-title">${esc(d.name)} ${chip(d.total + ' connections', 'plain')}</h3>
  <div class="bar">
    <input type="search" id="isq" placeholder="Search in ${esc(d.name)}…" value="${esc(IQ.q)}">
    <select id="ist"><option value="">Any status</option>${['Active', 'Suspended', 'Inactive'].map(p => `<option ${IQ.status === p ? 'selected' : ''}>${p}</option>`).join('')}</select>
    <select id="iso"><option value="">Default order</option><option value="expiry" ${IQ.sort === 'expiry' ? 'selected' : ''}>Ageing (soonest)</option></select>
  </div>
  <div class="tablewrap"><table><thead><tr><th>Site</th><th>ISP</th><th>Plan</th><th>Start</th><th>Expiry</th><th>Ageing</th><th>Payment</th><th>ID / Username</th><th>Password</th>${dsl ? '<th>DSL / Modem ID</th><th>LL</th>' : ''}<th>Status</th></tr></thead>
  <tbody>${d.items.map(r => `<tr class="row" data-sheet="${esc(r._sheet)}" data-id="${esc(r['Project Site No.'])}">
    <td><b>${esc(r['Site Name'])}</b><div class="muted mono">${esc(r['Project Site No.'])}</div></td>
    <td>${esc(r['Operator: Account Name'])}</td><td>${esc(r['Plan Name'])}</td><td>${esc(r['Plan Start Date'])}</td><td>${expCell(r)}</td><td>${ageBadge(r.Ageing)}</td><td>${esc(r['Payment Date'])}</td>
    <td class="mono">${esc(r['Username'])}</td><td>${pwCell(r['Password'], r._pwH)}</td>
    ${dsl ? `<td>${r._dsl ? `<span class="dsl mono">${esc(r._dsl)}</span>` : ''}</td><td class="mono">${esc(r._ll)}</td>` : ''}
    <td>${chip(r['Status'], statusCls(r['Status']))}</td></tr>`).join('') || '<tr><td colspan="12" class="empty">No rows</td></tr>'}</tbody></table></div>
  ${pager(d, p => { IQ.page = p; loadIsp(); }, 'connections')}`;
  const go = debounce(() => { IQ = { ...IQ, q: $('#isq').value, status: $('#ist').value, sort: $('#iso').value, page: 1 }; loadIsp(); });
  $('#isq').oninput = go; $('#ist').onchange = go; $('#iso').onchange = go;
  const inp = $('#isq'); inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length);
  document.querySelectorAll('#iright tr.row').forEach(tr => tr.onclick = () => openSite(tr.dataset.sheet, tr.dataset.id));
}

/* ---------- upload ---------- */
let FILE = null;
async function upload() {
  $('#view').innerHTML = `
  <h3 class="h-title">Upload Excel</h3>
  <p class="muted" style="margin-top:-6px">Excel ka <b>har tab = ek project</b>. Tab ka naam kisi project se match kare to rows usme append hongi, warna <b>naya project</b> ban jayega aur uski sites dikhengi. Bilkul same rows skip hongi.</p>
  <div class="drop"><input type="file" id="file" accept=".xlsx"><div class="bar" style="justify-content:center;margin:14px 0 0">
    <select id="tsheet"><option value="auto">Target: Auto (tab name se)</option>${Object.keys(META.projects).map(p => `<option>${esc(p)}</option>`).join('')}</select>
    <button class="btn" id="prev" disabled>Preview</button><button class="btn primary" id="conf" disabled>Confirm &amp; append</button></div></div>
  <div id="ures"></div>`;
  $('#file').onchange = e => { FILE = e.target.files[0]; $('#prev').disabled = !FILE; $('#conf').disabled = true; $('#ures').innerHTML = ''; };
  const run = async dry => {
    $('#ures').innerHTML = '<div class="empty">Processing… (thoda time lag sakta hai)</div>';
    try {
      const d = await api('upload', { dry: dry ? 1 : 0, sheet: $('#tsheet').value, name: FILE.name }, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: await FILE.arrayBuffer() });
      $('#ures').innerHTML = `<div class="note"><b>${dry ? 'Preview' : 'Done'}: ${d.added} new rows ${dry ? 'add honge' : 'append ho gayi'}</b>
        ${d.summary.map(s => s.skipped ? `<p>${esc(s.sheet)}: ${esc(s.skipped)}</p>` : `<p>Tab “${esc(s.sheet)}” → <b>${esc(s.target)}</b> ${s.created ? chip('new project', 'b') : ''}: ${s.added} new, ${s.duplicates} duplicate skipped${s.ignored_columns.length ? `<br><span class="muted">Ignored columns: ${esc(s.ignored_columns.join(', '))}</span>` : ''}</p>`).join('')}
        ${!dry && ME.storage === 'github' ? '<p class="muted">GitHub pe commit ho gaya; data turant reflect hoga.</p>' : ''}</div>`;
      $('#conf').disabled = !(dry && d.added > 0);
      if (!dry) { META = await api('meta'); FILE = null; $('#conf').disabled = true; refreshBadge(); }
    } catch (e) { $('#ures').innerHTML = `<div class="note err">${esc(e.message)}</div>`; }
  };
  $('#prev').onclick = () => run(true); $('#conf').onclick = () => run(false);
}

boot();

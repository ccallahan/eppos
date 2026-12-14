import { formDate } from '/shared/invoice-form.js';

const API = '/field/api';
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

let boot = { workers: [], catalog: [] };
let me = localStorage.getItem('field.me') || '';
let listTab = 'mine';
let job = null;          // job being edited
let dirty = false;

async function api(path, opts = {}) {
  const res = await fetch(API + path, { ...opts, headers: { 'Content-Type': 'application/json' }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

function toast(msg, err) {
  const t = document.createElement('div');
  t.className = 'toast' + (err ? ' err' : '');
  t.textContent = msg;
  document.body.append(t);
  setTimeout(() => t.remove(), 2600);
}

const STATUS_LABEL = { draft: 'In progress', submitted: 'Sent to office', invoiced: 'Invoiced', sent: 'Invoiced', paid: 'Paid', void: 'Void' };

function setHeader(title, back) {
  $('#title').textContent = title;
  $('#back').hidden = !back;
  $('#me').textContent = me ? `👷 ${me}${boot?.me ? ' ✓' : ''}` : 'Who are you?';
}

// ------------------------------------------------------------------ views

function viewWho() {
  setHeader('Who are you?', false);
  $('#foot').hidden = true;
  $('#main').innerHTML = `<div class="who">
    <p class="mute">Pick your name. Tickets you start will be labeled with it.</p>
    ${boot.identity?.login ? `<p class="small mute">Tailscale shows you as <b>${esc(boot.identity.login)}</b>, which isn't linked to a worker yet. The office can link it in Settings so you're recognised automatically.</p>` : ''}
    ${boot.workers.map((w) => `<button class="btn" data-w="${esc(w.name)}">${esc(w.name)}</button>`).join('')}
    <div class="row" style="margin-top:14px"><input id="other" placeholder="Someone else…"><button class="btn primary" id="go">OK</button></div>
  </div>`;
  const pick = (name) => { if (!name) return; me = name; localStorage.setItem('field.me', me); location.hash = '#/'; };
  $('#main').onclick = (e) => { const b = e.target.closest('[data-w]'); if (b) pick(b.dataset.w); };
  $('#go').onclick = () => pick($('#other').value.trim());
}

async function viewList() {
  setHeader('Field Tickets', false);
  const foot = $('#foot');
  foot.hidden = false;
  foot.innerHTML = `<button class="btn primary" id="new">＋ New job ticket</button>`;
  $('#new').onclick = () => (location.hash = '#/new');
  $('#main').innerHTML = `<div class="tabs seg">
      <button data-t="mine" class="${listTab === 'mine' ? 'on' : ''}">My open</button>
      <button data-t="open" class="${listTab === 'open' ? 'on' : ''}">All open</button>
      <button data-t="all" class="${listTab === 'all' ? 'on' : ''}">Recent</button>
    </div><div id="jobs"><div class="empty">Loading…</div></div>`;
  $('.tabs').onclick = (e) => { const b = e.target.closest('[data-t]'); if (b) { listTab = b.dataset.t; viewList(); } };
  const q = listTab === 'mine' ? `?status=open&mine=${encodeURIComponent(me)}` : listTab === 'open' ? '?status=open' : '';
  const jobs = await api('/jobs' + q);
  $('#jobs').innerHTML = jobs.length ? jobs.map((j) => `
    <button class="job" data-id="${j.id}">
      <div class="t">${esc(j.customer_line1 || 'No customer yet')}</div>
      <div class="a">${esc(j.job_address || '')}</div>
      <div class="m"><span class="badge ${j.status}">${STATUS_LABEL[j.status]}</span>
        <span>${j.start_date ? esc(formDate(j.start_date)) : ''}</span><span>${j.hours ? j.hours + ' hrs' : ''}</span>
        <span>${j.material_count ? j.material_count + ' items' : ''}</span><span class="spacer"></span><span>${esc(j.created_by || '')}</span></div>
    </button>`).join('') : `<div class="empty">No tickets here yet.<br>Tap <b>New job ticket</b> to start one.</div>`;
  $('#jobs').onclick = (e) => { const b = e.target.closest('[data-id]'); if (b) location.hash = '#/job/' + b.dataset.id; };
}

function blankJob() {
  return {
    status: 'draft', customer_line1: '', customer_line2: '', phone: '', job_address: '', start_date: today(), order_date: '',
    customer_order_number: '', contract_type: 'tm', description: '', date_completed: '',
    materials: [{ qty: '', um: '', description: '' }], labor: [{ worker_name: me, hours: '' }], other_charges: [], created_by: me,
  };
}

async function viewJob(id) {
  job = id ? await api('/jobs/' + id) : blankJob();
  if (!job.materials.length) job.materials.push({ qty: '', um: '', description: '' });
  if (!job.labor.length) job.labor.push({ worker_name: me, hours: '' });
  dirty = false;
  renderJob();
}

function renderJob() {
  const locked = ['invoiced', 'sent', 'paid', 'void'].includes(job.status);
  const dis = locked ? 'disabled' : '';
  setHeader(job.id ? (job.customer_line1 || 'Job ticket') : 'New job ticket', true);
  const v = (k) => esc(job[k] ?? '');
  const common = boot.catalog.slice(0, 8);

  $('#main').innerHTML = `
    ${locked ? `<div class="lock">This job has been invoiced by the office and can't be changed here.</div>` : ''}
    ${job.status === 'submitted' ? `<div class="lock" style="background:#eef3ff;border-color:#c9d6f5;color:#22388a">Sent to the office. You can still make changes until it's invoiced.</div>` : ''}
    <section class="sec card stack">
      <h2>Customer</h2>
      <label class="f"><span>Bill to</span><input data-k="customer_line1" value="${v('customer_line1')}" placeholder="e.g. Faith (Astro Apts.)" ${dis}></label>
      <label class="f"><span>Bill to – line 2</span><input data-k="customer_line2" value="${v('customer_line2')}" placeholder="Company / property" ${dis}></label>
      <div class="grid2">
        <label class="f"><span>Phone</span><input type="tel" data-k="phone" value="${v('phone')}" ${dis}></label>
        <label class="f"><span>Customer order #</span><input data-k="customer_order_number" value="${v('customer_order_number')}" ${dis}></label>
      </div>
    </section>

    <section class="sec card stack">
      <h2>Job</h2>
      <label class="f"><span>Job address</span><input data-k="job_address" value="${v('job_address')}" placeholder="2050 S. Broadway #11" ${dis}></label>
      <div class="grid2">
        <label class="f"><span>Start date</span><input type="date" data-k="start_date" value="${v('start_date')}" ${dis}></label>
        <label class="f"><span>Date completed</span><input type="date" data-k="date_completed" value="${v('date_completed')}" ${dis}></label>
      </div>
      <label class="f"><span>Type</span>
        <div class="seg" id="ctype">${[['contract', 'Contract'], ['tm', 'Time & Material'], ['nte', 'Not-to-exceed']]
          .map(([k, l]) => `<button type="button" data-c="${k}" class="${job.contract_type === k ? 'on' : ''}" ${dis}>${l}</button>`).join('')}</div>
      </label>
    </section>

    <section class="sec card stack">
      <h2>Description of work</h2>
      <textarea data-k="description" rows="4" placeholder="Kitchen power was not working. Replaced box & wiring." ${dis}>${v('description')}</textarea>
    </section>

    <section class="sec card mat">
      <h2>Materials used</h2>
      <div class="hdr"><span>Qty</span><span>U/M</span><span>Item</span><span></span></div>
      <div class="lines" id="mats">${job.materials.map((m, i) => `
        <div class="li" data-i="${i}">
          <input type="number" inputmode="decimal" step="any" min="0" data-m="qty" value="${esc(m.qty ?? '')}" ${dis}>
          <span class="um" data-um title="Unit for pricing, set by the office">${esc(m.um ?? '')}</span>
          <input data-m="description" list="catalog" value="${esc(m.description ?? '')}" placeholder="Item" ${dis}>
          <button class="x dup" data-dup="materials" ${dis} aria-label="Duplicate">⧉</button>
          <button class="x" data-del="materials" ${dis} aria-label="Remove">×</button>
        </div>`).join('')}</div>
      ${locked ? '' : `<button class="btn sm" id="addMat">＋ Add item</button>
      <div class="chips">${common.map((c) => `<button class="chip" data-quick="${esc(c.name)}">＋ ${esc(c.name)}</button>`).join('')}</div>`}
    </section>

    <section class="sec card lab">
      <h2>Labor</h2>
      <div class="hdr"><span>Worker</span><span>Hours</span><span></span></div>
      <div class="lines" id="labs">${job.labor.map((l, i) => `
        <div class="li" data-i="${i}">
          <select data-l="worker_name" ${dis}><option value=""></option>${[...new Set([...boot.workers.map((w) => w.name), l.worker_name].filter(Boolean))]
            .map((n) => `<option ${n === l.worker_name ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>
          <input type="number" inputmode="decimal" step="0.25" min="0" data-l="hours" value="${esc(l.hours ?? '')}" ${dis}>
          <button class="x dup" data-dup="labor" ${dis} aria-label="Duplicate">⧉</button>
          <button class="x" data-del="labor" ${dis} aria-label="Remove">×</button>
        </div>`).join('')}</div>
      ${locked ? '' : `<button class="btn sm" id="addLab">＋ Add worker</button>`}
    </section>`;

  const foot = $('#foot');
  foot.hidden = locked;
  foot.innerHTML = `<button class="btn" id="save">Save</button>
    <button class="btn primary" id="submit">${job.status === 'submitted' ? 'Save & keep with office' : 'Send to office'}</button>`;
  if (!locked) {
    $('#save').onclick = () => save(false);
    $('#submit').onclick = () => save(true);
  }
  wire(locked);
}

function wire(locked) {
  const main = $('#main');
  if (locked) return;
  main.oninput = (e) => {
    const t = e.target;
    dirty = true;
    if (t.dataset.k) job[t.dataset.k] = t.value;
    const row = t.closest('.li');
    if (row && t.dataset.m) {
      const m = job.materials[+row.dataset.i];
      m[t.dataset.m] = t.value;
      if (t.dataset.m === 'description') {
        const c = boot.catalog.find((c) => c.name.toLowerCase() === t.value.toLowerCase());
        if (c) { m.um = c.um; row.querySelector('[data-um]').textContent = c.um || ''; }
        if (c && !m.qty) { m.qty = 1; row.querySelector('[data-m=qty]').value = 1; }
      }
    }
    if (row && t.dataset.l) job.labor[+row.dataset.i][t.dataset.l] = t.value;
  };
  main.onchange = main.oninput;
  main.onclick = (e) => {
    const t = e.target;
    if (t.closest('#ctype') && t.dataset.c) { job.contract_type = t.dataset.c; dirty = true; renderJob(); return; }
    if (t.dataset.del) { job[t.dataset.del].splice(+t.closest('.li').dataset.i, 1); dirty = true; renderJob(); return; }
    if (t.dataset.dup) {
      // Copy the line right below the original (e.g. same item, different quantity).
      const list = job[t.dataset.dup], i = +t.closest('.li').dataset.i;
      list.splice(i + 1, 0, { ...list[i] });
      dirty = true; renderJob();
      [...document.querySelectorAll(`#main [data-dup="${t.dataset.dup}"]`)][i + 1]?.closest('.li').querySelector('input')?.focus();
      return;
    }
    if (t.id === 'addMat') { job.materials.push({ qty: '', um: '', description: '' }); renderJob(); focusLast('#mats', '[data-m=qty]'); return; }
    if (t.id === 'addLab') { job.labor.push({ worker_name: '', hours: '' }); renderJob(); return; }
    if (t.dataset.quick) {
      const c = boot.catalog.find((c) => c.name === t.dataset.quick);
      const existing = job.materials.find((m) => m.description === c.name);
      if (existing) existing.qty = (+existing.qty || 0) + 1;
      else {
        const blank = job.materials.findIndex((m) => !m.description && !m.qty);
        const item = { qty: 1, um: c.um, description: c.name };
        if (blank >= 0) job.materials[blank] = item; else job.materials.push(item);
      }
      dirty = true;
      renderJob();
      toast(`Added ${c.name}`);
    }
  };
}

function focusLast(list, sel) {
  const els = document.querySelectorAll(`${list} ${sel}`);
  els[els.length - 1]?.focus();
}

async function save(submit) {
  const btns = document.querySelectorAll('#foot .btn');
  btns.forEach((b) => (b.disabled = true));
  try {
    const body = { ...job, created_by: job.created_by || me };
    const saved = job.id ? await api('/jobs/' + job.id, { method: 'PUT', body }) : await api('/jobs', { method: 'POST', body });
    if (submit && saved.status !== 'submitted') await api(`/jobs/${saved.id}/submit`, { method: 'POST', body: {} });
    dirty = false;
    toast(submit ? 'Sent to the office ✓' : 'Saved ✓');
    if (submit) location.hash = '#/';
    else if (!job.id) location.hash = '#/job/' + saved.id;
    else { job = await api('/jobs/' + saved.id); renderJob(); }
  } catch (e) {
    toast(e.message, true);
  } finally {
    btns.forEach((b) => (b.disabled = false));
  }
}

// ------------------------------------------------------------------ routing

async function route() {
  const h = location.hash || '#/';
  try {
    if (!me && h !== '#/who') return (location.hash = '#/who');
    if (h === '#/who' && boot.me) return (location.hash = '#/');
    if (h === '#/who') return viewWho();
    if (h === '#/new') return viewJob(null);
    const m = h.match(/^#\/job\/(\d+)/);
    if (m) return viewJob(+m[1]);
    return viewList();
  } catch (e) {
    toast(e.message, true);
  }
}

$('#back').onclick = () => {
  if (dirty && !confirm('Leave without saving your changes?')) return;
  dirty = false;
  location.hash = '#/';
};
$('#me').onclick = () => {
  // Recognised through Tailscale: the name follows the device's login, so there's nothing to pick.
  if (boot.me) return toast(`Recognised through Tailscale as ${boot.identity.login} (${boot.identity.device})`);
  location.hash = '#/who';
};
window.addEventListener('hashchange', route);
window.addEventListener('beforeunload', (e) => { if (dirty) e.preventDefault(); });

boot = await api('/bootstrap');
if (boot.me) { me = boot.me; localStorage.setItem('field.me', me); }
$('#catalog').innerHTML = boot.catalog.map((c) => `<option value="${esc(c.name)}">`).join('');
route();

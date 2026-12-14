import { mountInvoice } from '/shared/invoice-form.js';
import { computeTotals, lineAmount, laborAmount, money, UM_OPTIONS, normUm } from '/shared/totals.js';

/** U/M picker: ea, C (price per 100) or M (price per 1,000). */
const umSelect = (attr, um) => `<select ${attr} title="ea = price each · C = price per 100 · M = price per 1,000">${UM_OPTIONS.map((o) => `<option value="${o.value}" title="${o.title}" ${um && normUm(um) === o.value ? 'selected' : ''}>${o.label}</option>`).join('')}</select>`;

const API = '/office/api';
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const when = (s) => (s ? new Date(s.replace(' ', 'T') + 'Z') : null);
const fmtWhen = (s) => {
  const d = when(s);
  return d ? d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
};

let boot;
let jobs = [];
let filter = 'submitted';
let cur = null;          // job being edited
let saveTimer, previewTimer, saving = Promise.resolve();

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
  setTimeout(() => t.remove(), 3000);
}

const STATUS = { draft: 'In field', submitted: 'Needs pricing', invoiced: 'Ready to send', sent: 'Sent', paid: 'Paid', void: 'Void' };
const FILTERS = [['submitted', 'Needs pricing'], ['draft', 'In field'], ['invoiced', 'Ready to send'], ['sent', 'Sent'], ['paid', 'Paid'], ['', 'All']];

function badges(j) {
  const t = j.tracking || {};
  let b = `<span class="badge ${j.status}">${STATUS[j.status]}</span>`;
  const bad = ['bounced', 'complained', 'failed'].includes(t.delivery_status);
  if (bad) b += ` <span class="badge void" title="Check the email address and resend">⛔ ${DELIVERY[t.delivery_status][1]}</span>`;
  else if (t.view_count) b += ` <span class="badge opened" title="Customer opened the invoice">👁 Viewed${t.view_count > 1 ? ' ×' + t.view_count : ''}</span>`;
  else if (t.open_count) b += ` <span class="badge opened" title="Email was opened (pixel loaded)">✉ Opened</span>`;
  else if (t.delivery_status === 'delivered') b += ` <span class="badge" title="Delivered, no open recorded yet">✓ Delivered</span>`;
  else if (t.sent_count) b += ` <span class="badge" title="No open recorded yet">Not opened</span>`;
  return b;
}

// ================================================================== list

async function loadJobs() {
  jobs = await api('/jobs');
  // keep the open job visible after its status changes (e.g. Needs pricing -> Ready to send)
  if (cur?.id && filter && cur.status !== filter && jobs.some((j) => j.id === cur.id)) filter = cur.status;
  renderList();
}

function renderList() {
  const q = $('#q').value.trim().toLowerCase();
  const counts = Object.fromEntries(FILTERS.map(([k]) => [k, k ? jobs.filter((j) => j.status === k).length : jobs.length]));
  $('#chips').innerHTML = FILTERS.map(([k, l]) => `<button data-f="${k}" class="${filter === k ? 'on' : ''}">${l}<span class="n">${counts[k]}</span></button>`).join('');
  const shown = jobs.filter((j) => (!filter || j.status === filter) &&
    (!q || [j.customer_line1, j.customer_line2, j.job_address, j.invoice_number, j.created_by].some((v) => String(v ?? '').toLowerCase().includes(q))));
  $('#items').innerHTML = shown.length ? shown.map((j) => `
    <div class="item ${cur?.id === j.id ? 'on' : ''}" data-id="${j.id}">
      <div class="r1"><span class="c">${esc(j.customer_line1 || '(no customer)')}</span><span class="amt">${j.total ? money(j.total, { symbol: true }) : ''}</span></div>
      <div class="a">${j.invoice_number ? '#' + j.invoice_number + ' · ' : ''}${esc(j.job_address || '')}</div>
      <div class="r3">${badges(j)}<span class="spacer"></span>${esc(j.created_by || '')}</div>
    </div>`).join('') : `<div class="blank" style="padding:30px 10px">Nothing here.</div>`;
}

// ================================================================== editor

async function openJob(id) {
  await saving;
  cur = await api('/jobs/' + id);
  renderList();
  renderEditor();
  renderPreview();
  loadActivity();
}

function newJob() {
  cur = { status: 'submitted', customer_line1: '', customer_line2: '', contract_type: 'tm', materials: [], labor: [], other_charges: [],
    start_date: (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })(), created_by: 'Office' };
  renderEditor();
  renderPreview();
}

const field = (k, label, opts = {}) => `<label class="f"><span>${label}</span>${opts.area
  ? `<textarea data-k="${k}" rows="${opts.rows || 4}">${esc(cur[k] ?? '')}</textarea>`
  : `<input data-k="${k}" type="${opts.type || 'text'}" ${opts.step ? `step="${opts.step}"` : ''} value="${esc(cur[k] ?? '')}" ${opts.ph ? `placeholder="${esc(opts.ph)}"` : ''}>`}</label>`;

function renderEditor() {
  const j = cur;
  const s = j.status;
  const finalized = !!j.invoice_number;
  const actions = [];
  if (!finalized) actions.push(`<button class="btn primary" data-a="finalize">Generate invoice</button>`);
  if (finalized && s !== 'void') actions.push(`<button class="btn primary" data-a="send">${j.tracking?.sent_count ? 'Resend' : 'Send'}</button>`);
  actions.push(`<button class="btn" data-a="print">Print / PDF</button>`);
  if (finalized && s !== 'paid' && s !== 'void') actions.push(`<button class="btn" data-a="paid">Mark paid</button>`);
  const more = [];
  if (finalized) more.push(`<a class="btn sm ghost" href="/i/${j.public_token}?preview=1" target="_blank">Customer view ↗</a>`);
  if (s === 'paid') more.push(`<button class="btn sm ghost" data-a="unpaid">Mark unpaid</button>`);
  if (finalized && s !== 'void') more.push(`<button class="btn sm ghost danger" data-a="void">Void</button>`);
  if (s === 'void') more.push(`<button class="btn sm ghost" data-a="unvoid">Un-void</button>`);
  if (!finalized && j.id) more.push(`<button class="btn sm ghost" data-a="${s === 'draft' ? 'submitted' : 'draft'}">${s === 'draft' ? 'Take from field' : 'Send back to field'}</button>`,
    `<button class="btn sm ghost danger" data-a="delete">Delete</button>`);

  const matRows = j.materials.map((m, i) => `<tr data-i="${i}">
      <td style="width:58px"><input type="number" step="any" data-m="qty" value="${esc(m.qty ?? '')}"></td>
      <td style="width:58px">${umSelect('data-m="um"', m.um)}</td>
      <td><input data-m="description" list="cat" value="${esc(m.description ?? '')}"></td>
      <td style="width:82px"><input type="number" step="0.01" data-m="price" value="${esc(m.price ?? '')}" class="${m.price == null || m.price === '' ? 'miss' : ''}"></td>
      <td class="amt" style="width:70px">${money(lineAmount(m))}</td>
      <td class="rowbtns"><button class="x" data-dup="materials" title="Duplicate line" aria-label="Duplicate line">⧉</button><button class="x" data-del="materials" title="Remove line" aria-label="Remove line">×</button></td></tr>`).join('');
  const labRows = j.labor.map((l, i) => `<tr data-i="${i}">
      <td><input data-l="worker_name" list="wk" value="${esc(l.worker_name ?? '')}"></td>
      <td style="width:66px"><input type="number" step="0.25" data-l="hours" value="${esc(l.hours ?? '')}"></td>
      <td style="width:82px"><input type="number" step="0.01" data-l="rate" value="${esc(l.rate ?? '')}" class="${l.rate == null || l.rate === '' ? 'miss' : ''}"></td>
      <td class="amt" style="width:70px">${money(laborAmount(l))}</td>
      <td class="rowbtns"><button class="x" data-dup="labor" title="Duplicate line" aria-label="Duplicate line">⧉</button><button class="x" data-del="labor" title="Remove line" aria-label="Remove line">×</button></td></tr>`).join('');
  const othRows = j.other_charges.map((o, i) => `<tr data-i="${i}">
      <td><input data-o="description" value="${esc(o.description ?? '')}"></td>
      <td style="width:96px"><input type="number" step="0.01" data-o="amount" value="${esc(o.amount ?? '')}"></td>
      <td class="rowbtns"><button class="x" data-dup="other_charges" title="Duplicate line" aria-label="Duplicate line">⧉</button><button class="x" data-del="other_charges" title="Remove line" aria-label="Remove line">×</button></td></tr>`).join('');

  $('#editor').innerHTML = `
    <div class="bar">
      <div class="st"><b>${j.invoice_number ? 'Invoice #' + j.invoice_number : j.id ? 'Job ticket' : 'New job'}</b>
        <span>${j.id ? badges(j) : ''} <span class="saving" id="saving"></span></span></div>
      ${actions.join('')}
      <div style="width:100%;display:flex;gap:2px;flex-wrap:wrap;margin:-2px -8px -4px">${more.join('')}</div>
    </div>
    <div class="body">
      ${s === 'sent' || s === 'paid' ? `<div class="card small" style="background:#fff8e6;border-color:#f0d9a0">This invoice was already sent. Changes appear on the customer's link right away; use <b>Resend</b> to email it again.</div>` : ''}
      ${j.id ? `<div class="card" id="activity"><h3>Delivery &amp; tracking</h3><div class="mute small">Loading…</div></div>` : ''}
      <div class="card stack">
        <h3>Bill to</h3>
        ${field('customer_line1', 'To – line 1')}
        ${field('customer_line2', 'To – line 2')}
        ${field('customer_email', 'Customer email (for sending)', { type: 'email' })}
      </div>
      <div class="card stack">
        <h3>Job</h3>
        <div class="grid2">${field('start_date', 'Start date', { type: 'date' })}${field('date_completed', 'Date completed', { type: 'date' })}</div>
        <div class="grid2">${field('phone', 'Phone', { type: 'tel' })}${field('order_date', 'Order date', { type: 'date' })}</div>
        <div class="grid2">${field('customer_order_number', 'Customer order #')}
          <label class="f"><span>Contract type</span><select data-k="contract_type">
            ${[['', '—'], ['contract', 'Contract'], ['tm', 'Time & Material'], ['nte', 'Not-to-exceed']].map(([k, l]) => `<option value="${k}" ${(j.contract_type || '') === k ? 'selected' : ''}>${l}</option>`).join('')}
          </select></label></div>
        ${field('job_address', 'Job address')}
        ${field('description', 'Description of work', { area: true })}
      </div>
      <div class="card"><h3>Materials <span class="spacer"></span><button class="btn sm" data-add="materials">＋ Add</button></h3>
        <table class="lines"><thead><tr><th>Qty</th><th>U/M</th><th>Item</th><th>Price</th><th style="text-align:right">Amount</th><th></th></tr></thead><tbody>${matRows}</tbody></table>
        <p class="small mute" style="margin:6px 0 0">U/M: <b>ea</b> = price each, <b>C</b> = price per 100, <b>M</b> = price per 1,000.</p></div>
      <div class="card"><h3>Labor <span class="spacer"></span><button class="btn sm" data-add="labor">＋ Add</button></h3>
        <table class="lines"><thead><tr><th>Worker</th><th>Hrs</th><th>Rate</th><th style="text-align:right">Amount</th><th></th></tr></thead><tbody>${labRows}</tbody></table></div>
      <div class="card"><h3>Other charges <span class="spacer"></span><button class="btn sm" data-add="other_charges">＋ Add</button></h3>
        <table class="lines"><thead><tr><th>Description</th><th>Amount</th><th></th></tr></thead><tbody>${othRows}</tbody></table></div>
      <div class="card">
        <div class="grid2" style="margin-bottom:12px">${field('inspection_permit', 'Inspection permit', { type: 'number', step: '0.01' })}
          ${field('tax_rate', 'Materials tax %', { type: 'number', step: '0.001', ph: String(boot.settings.tax_rate) })}</div>
        <div class="tot" id="totals"></div>
      </div>
    </div>
    <datalist id="cat">${boot.catalog.map((c) => `<option value="${esc(c.name)}">`).join('')}</datalist>
    <datalist id="wk">${boot.workers.map((w) => `<option value="${esc(w.name)}">`).join('')}</datalist>
`;
  renderTotals();
}

/** Re-renders the editor without losing the cursor position of the field being typed in. */
function rerenderKeepFocus() {
  const a = document.activeElement;
  const ed = $('#editor');
  let sel = null, start, end;
  if (a && ed.contains(a)) {
    const attr = ['k', 'm', 'l', 'o'].find((x) => a.dataset[x] !== undefined);
    const row = a.closest('tr[data-i]');
    const card = a.closest('.card');
    sel = { attr, val: a.dataset[attr], i: row?.dataset.i, card: [...ed.querySelectorAll('.card')].indexOf(card) };
    try { start = a.selectionStart; end = a.selectionEnd; } catch {}
  }
  const scroll = ed.scrollTop;
  renderEditor();
  ed.scrollTop = scroll;
  if (!sel?.attr) return;
  const card = ed.querySelectorAll('.card')[sel.card] || ed;
  const scope = sel.i !== undefined ? card.querySelector(`tr[data-i="${sel.i}"]`) : card;
  const el = scope?.querySelector(`[data-${sel.attr}="${sel.val}"]`);
  if (el) { el.focus(); try { if (start != null) el.setSelectionRange(start, end); } catch {} }
}

function renderTotals() {
  const t = computeTotals(cur, boot.settings);
  $('#totals').innerHTML = `
    <span>Total labor (${t.hours} hrs)</span><span>${money(t.labor)}</span>
    <span>Inspection permit</span><span>${money(t.permit)}</span>
    <span>Materials</span><span>${money(t.materials)}</span>
    <span>Total other</span><span>${money(t.other)}</span>
    <span>Materials sales tax ${t.taxRate}%</span><span>${money(t.tax)}</span>
    <span class="g">TOTAL</span><span class="g">${money(t.total, { symbol: true })}</span>`;
}

function renderPreview() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => {
    const el = $('#preview');
    if (!cur) { el.innerHTML = ''; return; }
    if (!$('.sheets', el)) el.innerHTML = '<div class="sheets"></div>';
    mountInvoice($('.sheets', el), cur, boot.settings);
  }, 60);
}

function scheduleSave() {
  $('#saving') && ($('#saving').textContent = 'Unsaved…');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 700);
}

function save() {
  clearTimeout(saveTimer);
  saving = saving.then(async () => {
    try {
      const wasNew = !cur.id;
      const saved = wasNew ? await api('/jobs', { method: 'POST', body: cur }) : await api('/jobs/' + cur.id, { method: 'PUT', body: cur });
      if (wasNew) {
        await api(`/jobs/${saved.id}/submit`, { method: 'POST', body: {} });
        const fresh = await api('/jobs/' + saved.id);
        Object.assign(cur, { id: fresh.id, status: fresh.status, tracking: fresh.tracking, created_by: fresh.created_by });
        rerenderKeepFocus();
        loadActivity();
      } else {
        cur.id = saved.id;
        cur.tracking = saved.tracking;
        // keep in-progress edits, but pick up server-filled defaults (catalog prices, worker rates) for blank cells
        saved.materials.forEach((m, i) => { const c = cur.materials[i]; if (c && (c.price === '' || c.price == null) && m.price != null) c.price = m.price; });
        saved.labor.forEach((l, i) => { const c = cur.labor[i]; if (c && (c.rate === '' || c.rate == null) && l.rate != null) c.rate = l.rate; });
      }
      $('#saving') && ($('#saving').textContent = 'Saved');
      const idx = jobs.findIndex((x) => x.id === saved.id);
      const summary = { ...saved, total: saved.totals.total };
      if (idx >= 0) jobs[idx] = { ...jobs[idx], ...summary }; else jobs.unshift(summary);
      renderList();
    } catch (e) {
      toast(e.message, true);
      $('#saving') && ($('#saving').textContent = 'Not saved');
    }
  });
  return saving;
}

function onEdit(e) {
  const t = e.target;
  if (!cur) return;
  const tr = t.closest('tr[data-i]');
  if (t.dataset.k) cur[t.dataset.k] = t.value;
  else if (tr && t.dataset.m) {
    const m = cur.materials[+tr.dataset.i];
    m[t.dataset.m] = t.value;
    if (t.dataset.m === 'description' && e.type === 'change') {
      const c = boot.catalog.find((c) => c.name.toLowerCase() === t.value.toLowerCase());
      if (c) {
        // A price list entry's price and unit go together (a per-M price needs M).
        if (m.price === '' || m.price == null) { m.price = c.price; m.um = c.um; }
        else if (!m.um) m.um = c.um;
        if (!m.qty) m.qty = 1;
        rerenderKeepFocus();
      }
    }
    tr.querySelector('.amt').textContent = money(lineAmount(m));
    if (t.dataset.m === 'price') t.classList.toggle('miss', t.value === '');
  } else if (tr && t.dataset.l) {
    const l = cur.labor[+tr.dataset.i];
    l[t.dataset.l] = t.value;
    if (t.dataset.l === 'worker_name' && e.type === 'change' && (l.rate === '' || l.rate == null)) {
      const w = boot.workers.find((w) => w.name.toLowerCase() === t.value.toLowerCase());
      if (w?.default_rate != null) { l.rate = w.default_rate; rerenderKeepFocus(); }
    }
    tr.querySelector('.amt').textContent = money(laborAmount(l));
    if (t.dataset.l === 'rate') t.classList.toggle('miss', t.value === '');
  } else if (tr && t.dataset.o) cur.other_charges[+tr.dataset.i][t.dataset.o] = t.value;
  else return;
  renderTotals();
  renderPreview();
  scheduleSave();
}

async function onAction(e) {
  const t = e.target.closest('[data-a],[data-add],[data-del],[data-dup]');
  if (!t || !cur) return;
  if (t.dataset.add) {
    cur[t.dataset.add].push(t.dataset.add === 'labor' ? { worker_name: '', hours: '', rate: '' } : t.dataset.add === 'materials' ? { qty: '', um: '', description: '', price: '' } : { description: '', amount: '' });
    renderEditor();
    const rows = $$(`#editor [data-add="${t.dataset.add}"]`)[0].closest('.card').querySelectorAll('tbody tr');
    rows[rows.length - 1]?.querySelector('input')?.focus();
    return;
  }
  if (t.dataset.dup) {
    // Insert a copy right below the original, then put the cursor in it to adjust.
    const list = cur[t.dataset.dup], i = +t.closest('tr').dataset.i;
    list.splice(i + 1, 0, { ...list[i] });
    renderEditor(); renderPreview(); scheduleSave();
    $$(`#editor [data-dup="${t.dataset.dup}"]`)[i + 1]?.closest('tr').querySelector('input')?.focus();
    return;
  }
  if (t.dataset.del) {
    cur[t.dataset.del].splice(+t.closest('tr').dataset.i, 1);
    renderEditor(); renderPreview(); scheduleSave();
    return;
  }
  const a = t.dataset.a;
  try {
    if (a === 'print') return printJob();
    if (!cur.id || a === 'finalize' || a === 'send') await save();
    if (a === 'finalize') {
      const missing = cur.materials.some((m) => m.price === '' || m.price == null) || cur.labor.some((l) => l.rate === '' || l.rate == null);
      if (missing && !confirm('Some materials or labor lines have no price/rate. Generate the invoice anyway?')) return;
      cur = await api(`/jobs/${cur.id}/finalize`, { method: 'POST' });
      toast(`Invoice #${cur.invoice_number} generated`);
    } else if (a === 'send') return openSend();
    else if (a === 'paid' || a === 'unpaid' || a === 'void' || a === 'unvoid' || a === 'draft' || a === 'submitted') {
      if (a === 'void' && !confirm('Void this invoice? The customer link will stop working.')) return;
      const status = { paid: 'paid', unpaid: cur.tracking?.sent_count ? 'sent' : 'invoiced', void: 'void', unvoid: cur.tracking?.sent_count ? 'sent' : 'invoiced', draft: 'draft', submitted: 'submitted' }[a];
      cur = await api(`/jobs/${cur.id}/status`, { method: 'POST', body: { status } });
    } else if (a === 'delete') {
      if (!confirm('Delete this job ticket? This cannot be undone.')) return;
      await api('/jobs/' + cur.id, { method: 'DELETE' });
      cur = null;
      $('#editor').innerHTML = '<div class="blank" style="padding:60px 20px">Deleted.</div>';
      $('#preview').innerHTML = '';
      return loadJobs();
    }
    renderEditor(); renderPreview(); loadActivity(); loadJobs();
  } catch (err) { toast(err.message, true); }
}

function printJob(job = cur) {
  mountInvoice($('#print-sheets'), job, boot.settings);
  window.print();
}

// ================================================================== activity / tracking

const EVENT = {
  email_open: ['✉', 'Email opened'],
  invoice_view: ['👁', 'Invoice viewed'],
  invoice_print: ['🖨', 'Invoice printed / saved'],
  email_delivered: ['✅', 'Delivered to inbox server'],
  email_delayed: ['⏳', 'Delivery delayed'],
  email_bounced: ['⛔', 'Email BOUNCED'],
  email_complained: ['🚫', 'Marked as spam by recipient'],
  email_failed: ['⚠️', 'Email failed to send'],
};
const PROVIDER_EVENTS = new Set(['email_delivered', 'email_delayed', 'email_bounced', 'email_complained', 'email_failed']);
const DELIVERY = {
  delivered: ['opened', 'Delivered'], delayed: ['submitted', 'Delayed'], bounced: ['void', 'Bounced'],
  complained: ['void', 'Spam complaint'], failed: ['void', 'Failed'],
};

function device(ua = '') {
  if (/GoogleImageProxy/i.test(ua)) return 'Gmail';
  if (/iPhone|iPad/i.test(ua)) return 'iPhone/iPad';
  if (/Android/i.test(ua)) return 'Android';
  if (/Macintosh/i.test(ua)) return 'Mac';
  if (/Windows/i.test(ua)) return 'Windows';
  return ua ? ua.slice(0, 40) : '';
}

async function loadActivity() {
  const el = $('#activity');
  if (!el || !cur?.id) return;
  const { sends, events } = await api(`/jobs/${cur.id}/activity`);
  const t = cur.tracking || {};
  const items = [
    ...sends.map((s) => ({ at: s.sent_at, ic: s.method === 'link' ? '🔗' : s.status === 'failed' ? '⚠️' : '📤',
      text: (s.method === 'link' ? 'Link copied for sharing' : `${s.status === 'failed' ? 'Email FAILED' : s.status === 'outbox' ? 'Email saved to outbox (email not set up)' : 'Emailed'} to ${esc(s.to_email)}${s.cc ? ', cc ' + esc(s.cc) : ''}${s.error ? ' – ' + esc(s.error) : ''}`) + (s.sent_by ? ` <span class="mute">by ${esc(s.sent_by)}</span>` : '') })),
    ...events.map((e) => ({ at: e.at, ic: EVENT[e.type]?.[0] || '•', text: `${EVENT[e.type]?.[1] || e.type}${e.ua ? ` <span class="mute">· ${esc(PROVIDER_EVENTS.has(e.type) ? e.ua : device(e.ua))}</span>` : ''}` })),
  ].sort((a, b) => (a.at < b.at ? 1 : -1));
  el.innerHTML = `<h3>Delivery &amp; tracking</h3>
    <div class="track-sum">
      <div><b>${t.sent_count || 0}</b><span>Times sent${t.last_sent_at ? ' · last ' + fmtWhen(t.last_sent_at) : ''}</span></div>
      <div><b>${t.open_count || 0}</b><span>Email opens${t.first_open_at ? ' · first ' + fmtWhen(t.first_open_at) : ''}</span></div>
      <div><b>${t.view_count || 0}</b><span>Invoice views${t.first_view_at ? ' · first ' + fmtWhen(t.first_view_at) : ''}</span></div>
    </div>
    ${items.length ? `<ul class="timeline">${items.slice(0, 30).map((i) => `<li><span class="ic">${i.ic}</span><span style="flex:1">${i.text}</span><span class="when">${fmtWhen(i.at)}</span></li>`).join('')}</ul>`
      : `<div class="mute small">Not sent yet.</div>`}`;
}

// ================================================================== send dialog

let sendMethod = 'email';
function openSend() {
  const dlg = $('#sendDlg');
  const t = computeTotals(cur, boot.settings);
  const fill = (tpl) => String(tpl || '').replace(/\{number\}/g, cur.invoice_number ?? '').replace(/\{customer\}/g, cur.customer_line1 ?? '')
    .replace(/\{job_address\}/g, cur.job_address ?? '').replace(/\{total\}/g, money(t.total, { symbol: true }));
  $('#sTo').value = cur.customer_email || '';
  $('#sCc').value = '';
  $('#sSubject').value = fill(boot.settings.email_subject);
  $('#sMsg').value = fill(boot.settings.email_message);
  $('#sendResult').innerHTML = '';
  setMethod('email');
  $('#sendGo').disabled = false;
  dlg.showModal();
}
function setMethod(m) {
  sendMethod = m;
  $$('#sendMethod button').forEach((b) => b.classList.toggle('on', b.dataset.m === m));
  $('#emailFields').hidden = m !== 'email';
  $('#sendGo').textContent = m === 'email' ? 'Send email' : 'Create & copy link';
  $('#sendHint').innerHTML = m === 'email'
    ? (boot.email_provider ? `Sent through ${boot.email_provider === 'resend' ? 'Resend' : 'SMTP'}. The email has a <b>View invoice</b> button. Opens of the email and views of the invoice are tracked.`
      : '<b>Email isn\'t set up yet</b> (no RESEND_API_KEY), so the message will be saved to <code>data/outbox/</code> instead of sent. Tracking still works if you open the link.')
    : 'Creates a tracked link you can paste into a text message. Views of the invoice are tracked.';
}
$('#sendMethod').onclick = (e) => { if (e.target.dataset.m) setMethod(e.target.dataset.m); };
$('#sendGo').onclick = async () => {
  const btn = $('#sendGo');
  btn.disabled = true;
  try {
    const r = await api(`/jobs/${cur.id}/send`, { method: 'POST', body: {
      method: sendMethod, to: $('#sTo').value, cc: $('#sCc').value, subject: $('#sSubject').value, message: $('#sMsg').value } });
    cur = r.job;
    if (sendMethod === 'link') { try { await navigator.clipboard.writeText(r.link); } catch {} }
    $('#sendResult').innerHTML = `<div class="card small" style="background:#eefaf2;border-color:#bfe5cd">
      ${sendMethod === 'link' ? 'Link copied to clipboard:' : r.status === 'outbox' ? 'Saved to outbox (not actually emailed). Customer link:' : 'Sent ✓ Customer link:'}
      <div style="word-break:break-all;margin-top:4px"><a href="${esc(r.link)}" target="_blank">${esc(r.link)}</a></div></div>`;
    btn.textContent = 'Done';
    btn.onclick = () => { $('#sendDlg').close(); btn.onclick = null; location.reload(); };
    btn.disabled = false;
    renderEditor(); renderPreview(); loadActivity(); loadJobs();
  } catch (e) {
    toast(e.message, true);
    btn.disabled = false;
  }
};

// ================================================================== tracking view

async function renderTracking() {
  const all = await api('/jobs');
  const billed = all.filter((j) => j.invoice_number);
  const sent = billed.filter((j) => j.tracking.sent_count);
  const opened = sent.filter((j) => j.tracking.view_count || j.tracking.open_count);
  const bounced = sent.filter((j) => ['bounced', 'complained', 'failed'].includes(j.tracking.delivery_status));
  const outstanding = billed.filter((j) => j.status === 'sent' || j.status === 'invoiced');
  const owed = outstanding.reduce((s, j) => s + j.total, 0);
  $('#tracking').innerHTML = `
    <h2>Sent &amp; tracking</h2>
    <p class="mute">Every generated invoice, when it went out, and whether the customer has opened it.</p>
    <div class="kpis">
      <div class="card"><b>${sent.length}</b><span>Invoices sent</span></div>
      <div class="card"><b>${opened.length}</b><span>Opened by customer</span></div>
      <div class="card"><b>${sent.length - opened.length}</b><span>Sent, not opened yet${bounced.length ? ` · <b style="display:inline;font-size:13px;color:var(--red)">${bounced.length} bounced</b>` : ''}</span></div>
      <div class="card"><b>${money(owed, { symbol: true })}</b><span>Outstanding (${outstanding.length} unpaid)</span></div>
    </div>
    <table class="data"><thead><tr><th>#</th><th>Customer</th><th>Job address</th><th class="num">Total</th><th>Status</th><th>Sent</th><th>Delivery</th><th>Email opened</th><th>Invoice viewed</th></tr></thead>
    <tbody>${billed.map((j) => `<tr class="click" data-id="${j.id}">
      <td>${j.invoice_number}</td><td><b>${esc(j.customer_line1 || '')}</b><div class="mute small">${esc(j.customer_email || '')}</div></td>
      <td>${esc(j.job_address || '')}</td><td class="num">${money(j.total, { symbol: true })}</td>
      <td><span class="badge ${j.status}">${STATUS[j.status]}</span></td>
      <td>${j.tracking.sent_count ? fmtWhen(j.tracking.last_sent_at) + (j.tracking.sent_count > 1 ? ` <span class="mute">(×${j.tracking.sent_count})</span>` : '') : '<span class="mute">—</span>'}</td>
      <td>${j.tracking.delivery_status ? `<span class="badge ${DELIVERY[j.tracking.delivery_status][0]}">${DELIVERY[j.tracking.delivery_status][1]}</span>` : '<span class="mute">—</span>'}</td>
      <td>${j.tracking.open_count ? `✉ ${fmtWhen(j.tracking.first_open_at)}${j.tracking.open_count > 1 ? ` <span class="mute">(×${j.tracking.open_count})</span>` : ''}` : '<span class="mute">—</span>'}</td>
      <td>${j.tracking.view_count ? `👁 ${fmtWhen(j.tracking.first_view_at)}${j.tracking.view_count > 1 ? ` <span class="mute">(×${j.tracking.view_count})</span>` : ''}` : '<span class="mute">—</span>'}</td>
    </tr>`).join('') || '<tr><td colspan="9" class="mute">No invoices generated yet.</td></tr>'}</tbody></table>
    <p class="small mute" style="margin-top:14px">“Email opened” comes from an invisible image in the email; some mail apps (Apple Mail privacy protection, corporate scanners)
      load it automatically and others block it, so treat it as a hint. “Invoice viewed” means someone actually opened the invoice page from the link.</p>`;
  $('#tracking tbody').onclick = (e) => { const tr = e.target.closest('[data-id]'); if (tr) { location.hash = '#/jobs/' + tr.dataset.id; } };
}

// ================================================================== settings view

async function renderSettings() {
  const s = boot.settings = await api('/settings');
  const b = await api('/bootstrap');
  boot.workers = b.workers; boot.catalog = b.catalog;
  const inp = (k, label, type = 'text', extra = '') => `<label class="f"><span>${label}</span><input data-s="${k}" type="${type}" value="${esc(s[k])}" ${extra}></label>`;
  $('#settings').innerHTML = `
    <h2>Settings</h2><p class="mute">The company block, terms and tax rate print on every invoice.</p>
    <div class="settings" style="margin-top:16px">
      <div class="card stack"><h3>Invoice header</h3>
        ${inp('company_name', 'Line 1 (name)')}${inp('company_address1', 'Line 2 (street)')}${inp('company_address2', 'Line 3 (city/state/zip)')}
        ${inp('company_phones', 'Line 4 (phones)')}${inp('company_contact', 'Line 5 (email / Cash App)')}${inp('terms', 'Terms')}
        <div class="grid2">${inp('tax_rate', 'Materials sales tax %', 'number', 'step="0.001"')}${inp('next_invoice_number', 'Next invoice #', 'number')}</div>
        <label class="row"><input type="checkbox" data-s="print_invoice_number" ${s.print_invoice_number ? 'checked' : ''} style="width:auto"> Print invoice # in the top margin (not on the paper form)</label>
      </div>
      <div class="card stack"><h3>Sending</h3>
        ${inp('public_base_url', 'Public web address of this app', 'text', 'placeholder="https://invoices.yourdomain.com"')}
        <p class="small mute" style="margin:0">Links and tracking images in emails point here. It must be reachable by customers from the internet.</p>
        ${inp('email_from_name', 'Email “from” name')}${inp('email_subject', 'Email subject')}
        <label class="f"><span>Email message</span><textarea data-s="email_message" rows="8">${esc(s.email_message)}</textarea></label>
        <p class="small mute" style="margin:0">Placeholders: {number} {customer} {job_address} {total}</p>
        <p class="small" style="margin:0">Email delivery: ${boot.email_provider === 'resend' ? '✅ Resend' : boot.email_provider === 'smtp' ? '✅ SMTP' : '⚠️ not configured – put RESEND_API_KEY and MAIL_FROM in the .env file and restart the server.'}</p>
      </div>
      <div class="card"><h3>Workers &amp; default hourly rates</h3>
        <table class="lines" id="wkT"><thead><tr><th>Name</th><th>Rate</th><th>Tailscale login</th><th></th></tr></thead><tbody>
        ${boot.workers.map((w) => `<tr data-id="${w.id}"><td><input data-w="name" value="${esc(w.name)}"></td><td style="width:90px"><input type="number" step="0.01" data-w="default_rate" value="${esc(w.default_rate ?? '')}"></td><td><input type="email" data-w="tailscale_login" value="${esc(w.tailscale_login ?? '')}" placeholder="name@example.com"></td><td style="width:20px"><button class="x" data-rm="workers">×</button></td></tr>`).join('')}
        <tr data-id=""><td><input data-w="name" placeholder="Add worker…"></td><td><input type="number" step="0.01" data-w="default_rate" placeholder="Rate"></td><td><input type="email" data-w="tailscale_login" placeholder="Tailscale login"></td><td></td></tr>
        </tbody></table>
        <p class="small mute" style="margin:8px 0 0">With a Tailscale login linked, the field app recognises that worker on their own phone, with no name to pick.${boot.identity?.login ? ` You are <b>${esc(boot.identity.login)}</b>.` : ''}</p></div>
      <div class="card"><h3>Materials price list</h3>
        <table class="lines" id="catT"><thead><tr><th>Item</th><th>U/M</th><th>Price</th><th></th></tr></thead><tbody>
        ${boot.catalog.map((c) => `<tr data-id="${c.id}"><td><input data-c="name" value="${esc(c.name)}"></td><td style="width:64px">${umSelect('data-c="um"', c.um)}</td><td style="width:90px"><input type="number" step="0.01" data-c="price" value="${esc(c.price ?? '')}"></td><td style="width:20px"><button class="x" data-rm="catalog">×</button></td></tr>`).join('')}
        <tr data-id=""><td><input data-c="name" placeholder="Add item…"></td><td>${umSelect('data-c="um"', 'ea')}</td><td><input type="number" step="0.01" data-c="price" placeholder="0.00"></td><td></td></tr>
        </tbody></table></div>
    </div>`;

  const page = $('#settings');
  page.onchange = async (e) => {
    const t = e.target;
    try {
      if (t.dataset.s) {
        const v = t.type === 'checkbox' ? t.checked : t.type === 'number' ? (t.value === '' ? null : +t.value) : t.value;
        boot.settings = await api('/settings', { method: 'PUT', body: { [t.dataset.s]: v } });
        toast('Saved');
        return;
      }
      const tr = t.closest('tr');
      const table = t.dataset.w ? 'workers' : t.dataset.c ? 'catalog' : null;
      if (!table) return;
      const key = table === 'workers' ? 'w' : 'c';
      const body = Object.fromEntries($$(`[data-${key}]`, tr).map((i) => [i.dataset[key], i.value]));
      if (!body.name) return;
      if (tr.dataset.id) await api(`/${table}/${tr.dataset.id}`, { method: 'PUT', body });
      else await api(`/${table}`, { method: 'POST', body });
      toast('Saved');
      if (!tr.dataset.id) renderSettings();
    } catch (err) { toast(err.message, true); }
  };
  page.onclick = async (e) => {
    const t = e.target;
    if (!t.dataset.rm) return;
    await api(`/${t.dataset.rm}/${t.closest('tr').dataset.id}`, { method: 'DELETE' });
    renderSettings();
  };
}

// ================================================================== routing

async function route() {
  const h = location.hash || '#/jobs';
  const [, view = 'jobs', id] = h.match(/^#\/(\w+)(?:\/(\d+))?/) || [];
  $$('.view').forEach((v) => v.classList.toggle('on', v.id === 'v-' + view));
  $$('.top nav a').forEach((a) => a.classList.toggle('on', a.dataset.v === view));
  try {
    if (view === 'jobs') {
      await loadJobs();
      if (id) {
        const j = jobs.find((x) => x.id === +id);
        if (j && filter && j.status !== filter) filter = '';
        await openJob(+id);
      }
    } else if (view === 'tracking') await renderTracking();
    else if (view === 'settings') await renderSettings();
  } catch (e) { toast(e.message, true); }
}

$('#q').oninput = renderList;
$('#chips').onclick = (e) => { const b = e.target.closest('[data-f]'); if (b) { filter = b.dataset.f; renderList(); } };
$('#items').onclick = (e) => { const it = e.target.closest('[data-id]'); if (it) history.replaceState(null, '', '#/jobs/' + it.dataset.id), openJob(+it.dataset.id); };
$('#newJob').onclick = newJob;
$('#editor').addEventListener('input', onEdit);
$('#editor').addEventListener('change', onEdit);
$('#editor').addEventListener('click', onAction);
window.addEventListener('hashchange', route);
window.addEventListener('beforeunload', () => { if (saveTimer) save(); });

boot = await api('/bootstrap');
if (boot.identity) $('#whoami').textContent = `👤 ${boot.identity.name || boot.identity.login || boot.identity.device}`, $('#whoami').title = [boot.identity.login, boot.identity.device].filter(Boolean).join(' · ');
$('#smtpNote').textContent = boot.email_provider ? '' : 'Email not configured – sends go to data/outbox/';
route();

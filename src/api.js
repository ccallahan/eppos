import express from 'express';
import { randomBytes } from 'node:crypto';
import { db, tx, getSettings, saveSettings } from './db.js';
import { sendMail, emailProvider, verifyResendWebhook } from './mailer.js';
import { computeTotals, money, normUm } from '../public/shared/totals.js';

const LOCKED_FOR_FIELD = new Set(['invoiced', 'sent', 'paid', 'void']);
const STATUSES = new Set(['draft', 'submitted', 'invoiced', 'sent', 'paid', 'void']);

const str = (v) => (v === undefined || v === null ? null : String(v).trim() || null);
const num = (v) => (v === undefined || v === null || v === '' || isNaN(+v) ? null : +v);

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// ---------- reads ----------

function trackingSummary(jobId) {
  const s = db.prepare(`SELECT COUNT(*) AS sent_count, MAX(sent_at) AS last_sent_at FROM sends WHERE job_id = ?`).get(jobId);
  // delivery status of the most recent email (delivered / bounced / complained / delayed / failed)
  s.delivery_status = db.prepare(`SELECT COALESCE(delivery_status, CASE WHEN status = 'failed' THEN 'failed' END) AS d FROM sends
    WHERE job_id = ? AND method = 'email' ORDER BY id DESC LIMIT 1`).get(jobId)?.d ?? null;
  const e = db.prepare(`
    SELECT
      SUM(type = 'email_open')   AS open_count,
      MIN(CASE WHEN type = 'email_open'   THEN at END) AS first_open_at,
      SUM(type = 'invoice_view') AS view_count,
      MIN(CASE WHEN type = 'invoice_view' THEN at END) AS first_view_at,
      MAX(at) AS last_activity_at
    FROM events WHERE job_id = ?`).get(jobId);
  return { ...s, open_count: e.open_count || 0, view_count: e.view_count || 0, first_open_at: e.first_open_at, first_view_at: e.first_view_at, last_activity_at: e.last_activity_at };
}

export function loadJob(id) {
  const job = db.prepare('SELECT * FROM jobs WHERE id = ?').get(id);
  if (!job) return null;
  job.materials = db.prepare('SELECT qty, um, description, price FROM materials WHERE job_id = ? ORDER BY sort').all(id);
  job.labor = db.prepare('SELECT worker_name, hours, rate FROM labor WHERE job_id = ? ORDER BY sort').all(id);
  job.other_charges = db.prepare('SELECT description, amount FROM other_charges WHERE job_id = ? ORDER BY sort').all(id);
  job.tracking = trackingSummary(id);
  job.totals = computeTotals(job, getSettings());
  return job;
}

function listJobs({ status, q, mine }) {
  const where = [];
  const args = [];
  if (status === 'open') where.push(`status IN ('draft','submitted')`);
  else if (status === 'billing') where.push(`status IN ('invoiced','sent')`);
  else if (status && STATUSES.has(status)) { where.push('status = ?'); args.push(status); }
  if (mine) { where.push('created_by = ?'); args.push(mine); }
  if (q) {
    where.push(`(customer_line1 LIKE ? OR customer_line2 LIKE ? OR job_address LIKE ? OR CAST(invoice_number AS TEXT) LIKE ?)`);
    const like = `%${q}%`;
    args.push(like, like, like, like);
  }
  const rows = db.prepare(`SELECT id FROM jobs ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY updated_at DESC LIMIT 300`).all(...args);
  return rows.map((r) => {
    const j = loadJob(r.id);
    return {
      id: j.id, status: j.status, invoice_number: j.invoice_number, customer_line1: j.customer_line1, customer_line2: j.customer_line2,
      customer_email: j.customer_email, job_address: j.job_address, start_date: j.start_date, created_by: j.created_by,
      updated_at: j.updated_at, total: j.totals.total, hours: j.totals.hours, material_count: j.materials.length,
      tracking: j.tracking,
    };
  });
}

// ---------- writes ----------

function fillDefaults(body) {
  const catalog = db.prepare('SELECT name, um, price FROM catalog WHERE active = 1').all();
  const byName = new Map(catalog.map((c) => [c.name.toLowerCase(), c]));
  const workers = new Map(db.prepare('SELECT name, default_rate FROM workers').all().map((w) => [w.name.toLowerCase(), w]));
  const settings = getSettings();
  for (const m of body.materials) {
    const c = m.description && byName.get(m.description.toLowerCase());
    if (c) {
      if (m.price === null) m.price = c.price;
      if (!m.um) m.um = c.um;
    }
    m.um = normUm(m.um);
  }
  for (const l of body.labor) {
    if (l.rate === null) {
      const w = l.worker_name && workers.get(l.worker_name.toLowerCase());
      l.rate = w?.default_rate ?? (settings.default_labor_rate || null);
    }
  }
}

function normalize(body) {
  const b = {
    customer_line1: str(body.customer_line1),
    customer_line2: str(body.customer_line2),
    customer_email: str(body.customer_email),
    phone: str(body.phone),
    order_date: str(body.order_date),
    start_date: str(body.start_date),
    date_completed: str(body.date_completed),
    contract_type: ['contract', 'tm', 'nte'].includes(body.contract_type) ? body.contract_type : null,
    customer_order_number: str(body.customer_order_number),
    job_address: str(body.job_address),
    description: body.description == null ? null : String(body.description).replace(/\s+$/, '') || null,
    inspection_permit: num(body.inspection_permit),
    tax_rate: num(body.tax_rate),
    materials: (body.materials || [])
      .map((m) => ({ qty: num(m.qty), um: str(m.um), description: str(m.description), price: num(m.price) }))
      .filter((m) => m.description || m.qty !== null),
    labor: (body.labor || [])
      .map((l) => ({ worker_name: str(l.worker_name), hours: num(l.hours), rate: num(l.rate) }))
      .filter((l) => l.worker_name || l.hours !== null),
    other_charges: (body.other_charges || [])
      .map((o) => ({ description: str(o.description), amount: num(o.amount) }))
      .filter((o) => o.description || o.amount !== null),
  };
  return b;
}

const HEADER_FIELDS = ['customer_line1', 'customer_line2', 'customer_email', 'phone', 'order_date', 'start_date', 'date_completed',
  'contract_type', 'customer_order_number', 'job_address', 'description', 'inspection_permit', 'tax_rate'];

function saveJob(id, body, { role, user }) {
  const b = normalize(body);
  // U/M sets how the price is divided (C = per 100, M = per 1,000), so like prices it's the
  // office's call: field saves keep the office's unit, or take it from the price list.
  if (role === 'field') for (const m of b.materials) m.um = null;
  return tx(() => {
    if (id) {
      const existing = db.prepare('SELECT status FROM jobs WHERE id = ?').get(id);
      if (!existing) throw new HttpError(404, 'Job not found');
      if (role === 'field' && LOCKED_FOR_FIELD.has(existing.status)) throw new HttpError(409, 'This job has been invoiced and can only be changed by the office.');
      // Field workers never see prices/rates, so keep the office's values for those.
      if (role === 'field') {
        const prevM = db.prepare('SELECT description, um, price FROM materials WHERE job_id = ?').all(id);
        const prevL = db.prepare('SELECT worker_name, rate FROM labor WHERE job_id = ?').all(id);
        for (const m of b.materials) {
          const prev = prevM.find((p) => p.description === m.description);
          if (m.price === null) m.price = prev?.price ?? null;
          m.um = prev?.um ?? null;
        }
        for (const l of b.labor) if (l.rate === null) l.rate = prevL.find((p) => p.worker_name === l.worker_name)?.rate ?? null;
        b.inspection_permit = db.prepare('SELECT inspection_permit FROM jobs WHERE id = ?').get(id).inspection_permit;
        b.tax_rate = db.prepare('SELECT tax_rate FROM jobs WHERE id = ?').get(id).tax_rate;
      }
      fillDefaults(b);
      db.prepare(`UPDATE jobs SET ${HEADER_FIELDS.map((f) => `${f} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`)
        .run(...HEADER_FIELDS.map((f) => b[f]), id);
    } else {
      fillDefaults(b);
      const r = db.prepare(`INSERT INTO jobs (${HEADER_FIELDS.join(', ')}, created_by, status) VALUES (${HEADER_FIELDS.map(() => '?').join(', ')}, ?, 'draft')`)
        .run(...HEADER_FIELDS.map((f) => b[f]), user || null);
      id = Number(r.lastInsertRowid);
    }
    for (const t of ['materials', 'labor', 'other_charges']) db.prepare(`DELETE FROM ${t} WHERE job_id = ?`).run(id);
    const im = db.prepare('INSERT INTO materials (job_id, sort, qty, um, description, price) VALUES (?, ?, ?, ?, ?, ?)');
    b.materials.forEach((m, i) => im.run(id, i, m.qty, m.um, m.description, m.price));
    const il = db.prepare('INSERT INTO labor (job_id, sort, worker_name, hours, rate) VALUES (?, ?, ?, ?, ?)');
    b.labor.forEach((l, i) => il.run(id, i, l.worker_name, l.hours, l.rate));
    const io = db.prepare('INSERT INTO other_charges (job_id, sort, description, amount) VALUES (?, ?, ?, ?)');
    b.other_charges.forEach((o, i) => io.run(id, i, o.description, o.amount));
    return id;
  });
}

function localIsoDate(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function finalize(id) {
  return tx(() => {
    const job = db.prepare('SELECT * FROM jobs WHERE id = ?').get(id);
    if (!job) throw new HttpError(404, 'Job not found');
    if (job.invoice_number) return;
    const s = getSettings();
    const maxUsed = db.prepare('SELECT MAX(invoice_number) AS m FROM jobs').get().m || 0;
    const number = Math.max(+s.next_invoice_number || 1, maxUsed + 1);
    db.prepare(`UPDATE jobs SET invoice_number = ?, public_token = ?, status = CASE WHEN status IN ('draft','submitted') THEN 'invoiced' ELSE status END,
      invoiced_at = datetime('now'), date_completed = COALESCE(date_completed, ?), updated_at = datetime('now') WHERE id = ?`)
      .run(number, randomBytes(18).toString('base64url'), localIsoDate(), id);
    saveSettings({ next_invoice_number: number + 1 });
  });
}

function baseUrl(req) {
  const s = getSettings();
  return (s.public_base_url || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
}

function fillTemplate(tpl, job) {
  return String(tpl || '')
    .replace(/\{number\}/g, job.invoice_number ?? '')
    .replace(/\{customer\}/g, job.customer_line1 ?? '')
    .replace(/\{job_address\}/g, job.job_address ?? '')
    .replace(/\{total\}/g, money(job.totals.total, { symbol: true }));
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function emailHtml({ message, link, pixel, job, settings }) {
  const paras = esc(message).split(/\n{2,}/).map((p) => `<p style="margin:0 0 14px">${p.replace(/\n/g, '<br>')}</p>`).join('');
  return `<!doctype html><html><body style="margin:0;background:#f3f4f7;font-family:Arial,Helvetica,sans-serif;color:#1d2433">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border-radius:8px;border:1px solid #dfe3ec">
<tr><td style="padding:22px 28px;border-bottom:3px solid #2a46a3">
  <div style="font-size:12px;letter-spacing:3px;color:#555">JOB INVOICE #${esc(job.invoice_number)}</div>
  <div style="font-size:18px;font-weight:bold;color:#2a46a3;margin-top:4px">${esc(settings.company_name)}</div>
</td></tr>
<tr><td style="padding:24px 28px;font-size:15px;line-height:1.5">${paras}
  <table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 6px"><tr><td style="background:#2a46a3;border-radius:6px">
    <a href="${esc(link)}" style="display:inline-block;padding:12px 22px;color:#fff;text-decoration:none;font-weight:bold;font-size:15px">View invoice</a>
  </td></tr></table>
  <p style="font-size:12px;color:#777;margin:14px 0 0">If the button does not work, copy this address into your browser:<br><a href="${esc(link)}" style="color:#2a46a3">${esc(link)}</a></p>
</td></tr></table>
</td></tr></table>
<img src="${esc(pixel)}" width="1" height="1" alt="" style="display:block;border:0;width:1px;height:1px">
</body></html>`;
}

// ---------- router ----------

const wrap = (fn) => (req, res) => {
  try {
    const r = fn(req, res);
    if (r instanceof Promise) r.catch((e) => fail(res, e));
  } catch (e) { fail(res, e); }
};
function fail(res, e) {
  if (!(e instanceof HttpError)) console.error(e);
  res.status(e.status || 500).json({ error: e.message || 'Server error' });
}

/** The active worker linked to a Tailscale identity, if any. */
function workerFor(ts) {
  if (!ts?.login) return null;
  return db.prepare('SELECT id, name FROM workers WHERE active = 1 AND lower(tailscale_login) = ?').get(ts.login) || null;
}

/** API used by both the field app and the office app; `role` decides what is allowed. */
export function jobsApi(role) {
  const r = express.Router();
  r.use(express.json({ limit: '1mb' }));

  r.get('/bootstrap', wrap((req, res) => {
    const s = getSettings();
    const ts = req.tsUser;
    res.json({
      role,
      // Who Tailscale says is on this connection, and the worker that login is linked to.
      identity: ts ? { login: ts.login, name: ts.name, device: ts.device } : null,
      me: workerFor(ts)?.name ?? null,
      workers: db.prepare('SELECT id, name, default_rate, tailscale_login FROM workers WHERE active = 1 ORDER BY name').all().map((w) => role === 'field' ? { id: w.id, name: w.name } : w),
      catalog: db.prepare('SELECT id, name, um, price FROM catalog WHERE active = 1 ORDER BY name').all().map((c) => role === 'field' ? { id: c.id, name: c.name, um: c.um } : c),
      settings: role === 'office' ? s : { tax_rate: s.tax_rate },
      email_provider: emailProvider(),
    });
  }));

  r.get('/jobs', wrap((req, res) => {
    res.json(listJobs({ status: req.query.status, q: req.query.q, mine: req.query.mine }));
  }));

  r.get('/jobs/:id', wrap((req, res) => {
    const job = loadJob(+req.params.id);
    if (!job) throw new HttpError(404, 'Job not found');
    if (role === 'field') {
      job.materials.forEach((m) => delete m.price);
      job.labor.forEach((l) => delete l.rate);
      delete job.totals; delete job.tracking; delete job.public_token;
    }
    res.json(job);
  }));

  r.post('/jobs', wrap((req, res) => {
    // A field worker recognised through Tailscale can't file tickets under someone else's name.
    const linked = role === 'field' ? workerFor(req.tsUser)?.name : null;
    const id = saveJob(null, req.body, { role, user: linked || str(req.body.created_by) });
    res.status(201).json(loadJob(id));
  }));

  r.put('/jobs/:id', wrap((req, res) => {
    saveJob(+req.params.id, req.body, { role });
    res.json(loadJob(+req.params.id));
  }));

  // Field: submit to office (or reopen a submitted ticket).
  r.post('/jobs/:id/submit', wrap((req, res) => {
    const j = db.prepare('SELECT status FROM jobs WHERE id = ?').get(+req.params.id);
    if (!j) throw new HttpError(404, 'Job not found');
    if (role === 'field' && LOCKED_FOR_FIELD.has(j.status)) throw new HttpError(409, 'Already invoiced.');
    const to = req.body?.reopen ? 'draft' : 'submitted';
    db.prepare(`UPDATE jobs SET status = ?, submitted_at = CASE WHEN ? = 'submitted' THEN datetime('now') ELSE submitted_at END, updated_at = datetime('now') WHERE id = ?`).run(to, to, +req.params.id);
    res.json(loadJob(+req.params.id));
  }));

  if (role !== 'office') return r;

  // ----- office only -----

  r.delete('/jobs/:id', wrap((req, res) => {
    const j = db.prepare('SELECT status FROM jobs WHERE id = ?').get(+req.params.id);
    if (!j) throw new HttpError(404, 'Job not found');
    if (j.status !== 'draft' && j.status !== 'submitted') throw new HttpError(409, 'Invoiced jobs cannot be deleted; mark them void instead.');
    db.prepare('DELETE FROM jobs WHERE id = ?').run(+req.params.id);
    res.json({ ok: true });
  }));

  r.post('/jobs/:id/status', wrap((req, res) => {
    const status = req.body?.status;
    if (!STATUSES.has(status)) throw new HttpError(400, 'Bad status');
    db.prepare(`UPDATE jobs SET status = ?, paid_at = CASE WHEN ? = 'paid' THEN datetime('now') ELSE paid_at END, updated_at = datetime('now') WHERE id = ?`).run(status, status, +req.params.id);
    res.json(loadJob(+req.params.id));
  }));

  r.post('/jobs/:id/finalize', wrap((req, res) => {
    finalize(+req.params.id);
    res.json(loadJob(+req.params.id));
  }));

  r.post('/jobs/:id/send', wrap(async (req, res) => {
    const id = +req.params.id;
    finalize(id);
    const job = loadJob(id);
    const settings = getSettings();
    const method = req.body?.method === 'link' ? 'link' : 'email';
    const to = str(req.body?.to);
    const cc = str(req.body?.cc);
    if (method === 'email' && !to) throw new HttpError(400, 'Recipient email is required');
    const subject = str(req.body?.subject) || fillTemplate(settings.email_subject, job);
    const message = req.body?.message != null ? String(req.body.message) : fillTemplate(settings.email_message, job);

    const sendId = Number(db.prepare(`INSERT INTO sends (job_id, method, to_email, cc, subject, message, status, sent_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, method, to, cc, subject, message, method === 'link' ? 'link' : 'pending', req.tsUser?.name || req.tsUser?.login || null).lastInsertRowid);
    const base = baseUrl(req);
    const link = `${base}/i/${job.public_token}?s=${sendId}`;
    const pixel = `${base}/o/${job.public_token}.gif?s=${sendId}`;

    let result = { status: 'link' };
    if (method === 'email') {
      try {
        result = await sendMail({ fromName: settings.email_from_name, to, cc, subject, text: `${message}\n\nView invoice: ${link}`,
          html: emailHtml({ message, link, pixel, job, settings }), sendId, jobId: id });
      } catch (e) {
        db.prepare(`UPDATE sends SET status = 'failed', error = ? WHERE id = ?`).run(String(e.message || e), sendId);
        throw new HttpError(502, 'Email failed: ' + (e.message || e));
      }
      db.prepare('UPDATE sends SET status = ?, provider_id = ? WHERE id = ?').run(result.status, result.providerId ?? null, sendId);
      if (to && !job.customer_email) db.prepare('UPDATE jobs SET customer_email = ? WHERE id = ?').run(to, id);
    }
    db.prepare(`UPDATE jobs SET status = CASE WHEN status IN ('draft','submitted','invoiced') THEN 'sent' ELSE status END, updated_at = datetime('now') WHERE id = ?`).run(id);
    res.json({ send_id: sendId, link, status: result.status, outbox_file: result.file, job: loadJob(id) });
  }));

  r.get('/jobs/:id/activity', wrap((req, res) => {
    const id = +req.params.id;
    res.json({
      sends: db.prepare('SELECT * FROM sends WHERE job_id = ? ORDER BY id DESC').all(id),
      events: db.prepare('SELECT * FROM events WHERE job_id = ? ORDER BY id DESC LIMIT 200').all(id),
    });
  }));

  r.get('/settings', wrap((req, res) => res.json(getSettings())));
  r.put('/settings', wrap((req, res) => res.json(saveSettings(req.body || {}))));

  const clean = (c, v) => (c === 'price' || c === 'default_rate' ? num(v) : c === 'tailscale_login' ? (str(v) || '').toLowerCase() || null : c === 'um' ? normUm(v) : str(v));
  for (const [table, cols] of [['workers', ['name', 'default_rate', 'tailscale_login']], ['catalog', ['name', 'um', 'price']]]) {
    r.post(`/${table}`, wrap((req, res) => {
      const vals = cols.map((c) => clean(c, req.body[c]));
      if (!vals[0]) throw new HttpError(400, 'Name is required');
      const id = db.prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...vals).lastInsertRowid;
      res.status(201).json({ id: Number(id) });
    }));
    r.put(`/${table}/:id`, wrap((req, res) => {
      const vals = cols.map((c) => clean(c, req.body[c]));
      db.prepare(`UPDATE ${table} SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).run(...vals, +req.params.id);
      res.json({ ok: true });
    }));
    r.delete(`/${table}/:id`, wrap((req, res) => {
      db.prepare(`UPDATE ${table} SET active = 0 WHERE id = ?`).run(+req.params.id);
      res.json({ ok: true });
    }));
  }

  return r;
}

// ---------- public (customer-facing) ----------

const PIXEL = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

function logEvent(req, token, type) {
  const job = db.prepare('SELECT id FROM jobs WHERE public_token = ?').get(token);
  if (!job) return null;
  const sendId = num(req.query.s ?? req.body?.s);
  const validSend = sendId && db.prepare('SELECT id FROM sends WHERE id = ? AND job_id = ?').get(sendId, job.id) ? sendId : null;
  const ip = req.ip || '';
  db.prepare('INSERT INTO events (job_id, send_id, type, ip, ua) VALUES (?, ?, ?, ?, ?)').run(job.id, validSend, type, ip, (req.get('user-agent') || '').slice(0, 300));
  return job.id;
}

export function publicApi() {
  const r = express.Router();
  r.use(express.json());

  r.get('/o/:token.gif', (req, res) => {
    try { logEvent(req, req.params.token, 'email_open'); } catch (e) { console.error(e); }
    res.set({ 'Content-Type': 'image/gif', 'Cache-Control': 'no-store, no-cache, must-revalidate, private', Pragma: 'no-cache' });
    res.end(PIXEL);
  });

  r.get('/api/public/invoice/:token', wrap((req, res) => {
    const row = db.prepare('SELECT id FROM jobs WHERE public_token = ?').get(req.params.token);
    if (!row) throw new HttpError(404, 'Invoice not found');
    const job = loadJob(row.id);
    if (job.status === 'void') throw new HttpError(410, 'This invoice has been voided.');
    const s = getSettings();
    delete job.tracking; delete job.created_by; delete job.customer_email;
    res.json({ job, settings: s });
  }));

  // Logged from the page's script, so link scanners that only fetch the HTML don't count as views.
  r.post('/api/public/invoice/:token/event', wrap((req, res) => {
    const type = req.body?.type === 'print' ? 'invoice_print' : 'invoice_view';
    if (!logEvent(req, req.params.token, type)) throw new HttpError(404, 'Invoice not found');
    res.json({ ok: true });
  }));

  return r;
}

// ---------- Resend webhooks (delivery / bounce / spam complaint) ----------

const RESEND_EVENTS = {
  'email.delivered': ['email_delivered', 'delivered'],
  'email.delivery_delayed': ['email_delayed', 'delayed'],
  'email.bounced': ['email_bounced', 'bounced'],
  'email.complained': ['email_complained', 'complained'],
  'email.failed': ['email_failed', 'failed'],
};
// Once an email has bounced or been marked spam, a later "delayed" must not hide that.
const STATUS_RANK = { delayed: 1, delivered: 2, failed: 3, bounced: 3, complained: 4 };

export function resendWebhook() {
  const r = express.Router();
  r.post('/webhooks/resend', express.raw({ type: '*/*', limit: '1mb' }), (req, res) => {
    const raw = req.body?.toString('utf8') || '';
    if (!verifyResendWebhook(raw, req.headers)) return res.status(401).json({ error: 'Bad signature' });
    let evt;
    try { evt = JSON.parse(raw); } catch { return res.status(400).json({ error: 'Bad JSON' }); }
    const map = RESEND_EVENTS[evt.type];
    if (!map) return res.json({ ok: true, ignored: evt.type });   // sent/opened/clicked: we track opens ourselves

    const d = evt.data || {};
    const tags = Array.isArray(d.tags) ? Object.fromEntries(d.tags.map((t) => [t.name, t.value])) : d.tags || {};
    const send = db.prepare('SELECT id, job_id, delivery_status FROM sends WHERE provider_id = ?').get(d.email_id)
      || (tags.send_id ? db.prepare('SELECT id, job_id, delivery_status FROM sends WHERE id = ?').get(+tags.send_id) : null);
    if (!send) return res.json({ ok: true, unknown: true });

    const [eventType, status] = map;
    if ((STATUS_RANK[status] || 0) >= (STATUS_RANK[send.delivery_status] || 0)) {
      db.prepare('UPDATE sends SET delivery_status = ? WHERE id = ?').run(status, send.id);
    }
    const detail = d.bounce?.message || d.bounce?.subType || d.failed?.reason || (Array.isArray(d.to) ? d.to.join(', ') : d.to) || null;
    db.prepare('INSERT INTO events (job_id, send_id, type, ua) VALUES (?, ?, ?, ?)').run(send.job_id, send.id, eventType, detail ? String(detail).slice(0, 300) : null);
    res.json({ ok: true });
  });
  return r;
}

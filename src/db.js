import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const DB_PATH = resolve(process.env.DB_PATH || 'data/eppay.db');
mkdirSync(dirname(DB_PATH), { recursive: true });

export const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workers (
  id           INTEGER PRIMARY KEY,
  name         TEXT NOT NULL,
  default_rate REAL,
  active       INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS catalog (
  id     INTEGER PRIMARY KEY,
  name   TEXT NOT NULL,
  um     TEXT,
  price  REAL,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS jobs (
  id                    INTEGER PRIMARY KEY,
  status                TEXT NOT NULL DEFAULT 'draft',  -- draft | submitted | invoiced | sent | paid | void
  invoice_number        INTEGER UNIQUE,
  public_token          TEXT UNIQUE,
  customer_line1        TEXT,
  customer_line2        TEXT,
  customer_email        TEXT,
  phone                 TEXT,
  order_date            TEXT,
  start_date            TEXT,
  date_completed        TEXT,
  contract_type         TEXT,          -- contract | tm | nte
  customer_order_number TEXT,
  job_address           TEXT,
  description           TEXT,
  inspection_permit     REAL,
  tax_rate              REAL,
  created_by            TEXT,
  created_at            TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at            TEXT NOT NULL DEFAULT (datetime('now')),
  submitted_at          TEXT,
  invoiced_at           TEXT,
  paid_at               TEXT
);

CREATE TABLE IF NOT EXISTS materials (
  id          INTEGER PRIMARY KEY,
  job_id      INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  sort        INTEGER NOT NULL,
  qty         REAL,
  um          TEXT,
  description TEXT,
  price       REAL
);

CREATE TABLE IF NOT EXISTS labor (
  id          INTEGER PRIMARY KEY,
  job_id      INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  sort        INTEGER NOT NULL,
  worker_name TEXT,
  hours       REAL,
  rate        REAL
);

CREATE TABLE IF NOT EXISTS other_charges (
  id          INTEGER PRIMARY KEY,
  job_id      INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  sort        INTEGER NOT NULL,
  description TEXT,
  amount      REAL
);

CREATE TABLE IF NOT EXISTS sends (
  id         INTEGER PRIMARY KEY,
  job_id     INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  method     TEXT NOT NULL,             -- email | link
  to_email   TEXT,
  cc         TEXT,
  subject    TEXT,
  message    TEXT,
  status     TEXT NOT NULL,             -- sent | outbox | failed | link
  error      TEXT,
  sent_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS events (
  id      INTEGER PRIMARY KEY,
  job_id  INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  send_id INTEGER REFERENCES sends(id) ON DELETE SET NULL,
  type    TEXT NOT NULL,               -- email_open | invoice_view | invoice_print
  ip      TEXT,
  ua      TEXT,
  at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_events_job ON events(job_id);
CREATE INDEX IF NOT EXISTS idx_sends_job ON sends(job_id);
`);

// Migrations for databases created before these columns existed.
const sendCols = db.prepare('PRAGMA table_info(sends)').all().map((c) => c.name);
if (!sendCols.includes('provider_id')) db.exec('ALTER TABLE sends ADD COLUMN provider_id TEXT');
if (!sendCols.includes('delivery_status')) db.exec('ALTER TABLE sends ADD COLUMN delivery_status TEXT');   // delivered | bounced | complained | delayed | failed
if (!sendCols.includes('sent_by')) db.exec('ALTER TABLE sends ADD COLUMN sent_by TEXT');            // Tailscale name of the office user who sent it
db.exec('CREATE INDEX IF NOT EXISTS idx_sends_provider ON sends(provider_id)');
const workerCols = db.prepare('PRAGMA table_info(workers)').all().map((c) => c.name);
if (!workerCols.includes('tailscale_login')) db.exec('ALTER TABLE workers ADD COLUMN tailscale_login TEXT'); // links a worker to their Tailscale account

// U/M is limited to ea, C (price per 100) and M (price per 1,000). Older units are converted
// without changing any amount: per-foot prices become per-M at 1,000x, everything else is "each".
for (const table of ['materials', 'catalog']) {
  db.exec(`UPDATE ${table} SET um = 'M', price = price * 1000 WHERE lower(um) IN ('ft', 'feet', 'foot', 'lf')`);
  db.exec(`UPDATE ${table} SET um = CASE WHEN um IN ('c', 'C') THEN 'C' WHEN um IN ('m', 'M') THEN 'M' ELSE 'ea' END
           WHERE um IS NOT NULL AND um NOT IN ('ea', 'C', 'M')`);
}

const DEFAULT_SETTINGS = {
  company_name: 'DAVID F. OLDHAM',
  company_address1: '1427 E. Beaumont Drive',
  company_address2: 'Park City. Ks.  67219-2212',
  company_phones: 'Cell Phone  (316) 734-0533  Office Cell 734-0536',
  company_contact: 'elektrik.physician@gmail.com \\CASH APP: $DavidFOldham',
  terms: 'Invoice amt. due at completion of work & presentation of billing.',
  tax_rate: 7.5,
  default_labor_rate: 0,
  next_invoice_number: 1001,
  print_invoice_number: false,
  public_base_url: process.env.PUBLIC_BASE_URL || '',
  email_from_name: 'David F. Oldham Electric',
  email_subject: 'Invoice #{number} – {job_address}',
  email_message: 'Hello,\n\nThank you for your business. Your invoice for the work at {job_address} is ready. Click the button below to view or print it.\n\nAmount due: {total}\n\nDavid F. Oldham\n(316) 734-0533',
};

export function getSettings() {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const s = { ...DEFAULT_SETTINGS };
  for (const r of rows) s[r.key] = JSON.parse(r.value);
  return s;
}

export function saveSettings(patch) {
  const stmt = db.prepare('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in DEFAULT_SETTINGS)) continue;
    stmt.run(k, JSON.stringify(v));
  }
  return getSettings();
}

// Seed a few workers and catalog items on first run so the app is usable immediately.
if (db.prepare('SELECT COUNT(*) AS n FROM workers').get().n === 0) {
  const w = db.prepare('INSERT INTO workers(name, default_rate) VALUES (?, ?)');
  w.run('Conley', 85);
  w.run('Gary', 85);
}
if (db.prepare('SELECT COUNT(*) AS n FROM catalog').get().n === 0) {
  const c = db.prepare('INSERT INTO catalog(name, um, price) VALUES (?, ?, ?)');
  for (const [name, um, price] of [
    ['GFCI 20A', 'ea', 24.95],
    ['GFCI 15A', 'ea', 19.95],
    ['Decora coverplate', 'ea', 2.49],
    ['Nail-up box', 'ea', 1.89],
    ['Old-work box', 'ea', 2.79],
    ['Duplex receptacle 15A', 'ea', 3.29],
    ['Single-pole switch', 'ea', 3.49],
    ['12/2 NM-B Romex', 'M', 950.00],
    ['14/2 NM-B Romex', 'M', 720.00],
    ['Wire nuts', 'ea', 4.99],
    ['20A breaker', 'ea', 12.99],
    ['20A GFCI/AFCI breaker', 'ea', 54.99],
  ]) c.run(name, um, price);
}

export function tx(fn) {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

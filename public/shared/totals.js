// Shared by the server (email text) and the browser (form + editors).
const n = (v) => (v === null || v === undefined || v === '' || isNaN(+v) ? 0 : +v);
const round2 = (v) => Math.round((v + Number.EPSILON) * 100) / 100;

export function lineAmount(m) {
  if (m.price === null || m.price === undefined || m.price === '') return null;
  return round2(n(m.qty) * n(m.price));
}

export function laborAmount(l) {
  if (l.rate === null || l.rate === undefined || l.rate === '') return null;
  return round2(n(l.hours) * n(l.rate));
}

export function computeTotals(job, settings = {}) {
  const materials = round2((job.materials || []).reduce((s, m) => s + n(lineAmount(m)), 0));
  const labor = round2((job.labor || []).reduce((s, l) => s + n(laborAmount(l)), 0));
  const other = round2((job.other_charges || []).reduce((s, o) => s + n(o.amount), 0));
  const permit = round2(n(job.inspection_permit));
  const taxRate = job.tax_rate ?? settings.tax_rate ?? 0;
  const tax = round2(materials * n(taxRate) / 100);
  const total = round2(materials + labor + other + permit + tax);
  const hours = round2((job.labor || []).reduce((s, l) => s + n(l.hours), 0));
  return { materials, labor, other, permit, taxRate: n(taxRate), tax, total, hours };
}

export function money(v, { blankZero = false, symbol = false } = {}) {
  if (v === null || v === undefined || v === '') return '';
  if (blankZero && +v === 0) return '';
  const s = (+v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return symbol ? '$' + s : s;
}

export function qtyFmt(v) {
  if (v === null || v === undefined || v === '') return '';
  return String(+(+v).toFixed(2));
}

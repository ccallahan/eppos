// Shared by the server (email text) and the browser (form + editors).
const n = (v) => (v === null || v === undefined || v === '' || isNaN(+v) ? 0 : +v);
const round2 = (v) => Math.round((v + Number.EPSILON) * 100) / 100;

/**
 * Units of measure. The price is per unit: "ea" per each, "C" per hundred and
 * "M" per thousand (the Roman numerals), so 250 ft of wire at $95.00 / C is $237.50.
 */
export const UM_OPTIONS = [
  { value: 'ea', label: 'ea', title: 'Each: price is per piece' },
  { value: 'C', label: 'C', title: 'Per hundred: price is per 100' },
  { value: 'M', label: 'M', title: 'Per thousand: price is per 1,000' },
];
const DIVISORS = { ea: 1, C: 100, M: 1000 };

/** Any typed unit becomes one of ea, C, M (case-insensitive; anything else counts as each). */
export function normUm(v) {
  const u = String(v ?? '').trim();
  if (/^c$/i.test(u)) return 'C';
  if (/^m$/i.test(u)) return 'M';
  return 'ea';
}

export const umDivisor = (um) => DIVISORS[normUm(um)];

export function lineAmount(m) {
  if (m.price === null || m.price === undefined || m.price === '') return null;
  return round2(n(m.qty) * n(m.price) / umDivisor(m.um));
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

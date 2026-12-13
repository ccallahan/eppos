// Renders a job as a replica of the printed "JOB INVOICE" form.
// Output is one SVG per page (8.5in x 11in, 816 x 1056 user units = CSS px at 96dpi),
// so it scales cleanly on screen and prints at true size.
import { computeTotals, lineAmount, laborAmount, money, qtyFmt } from './totals.js';

const W = 816, H = 1056;
const BLUE = '#2c47a3';
const INK = '#16161a';
const FILL = '#0d1b4d';          // filled-in values
const RED = '#d3343f';
const SANS = 'Arial, Helvetica, sans-serif';
const SERIF = '"Times New Roman", Times, serif';

// Columns (x)
const X0 = 31, XQ = 66, XU = 100, XM = 342, XP = 394, XR = 451, XE = 784;
const XL1 = 561, XL2 = 619, XA = 697;
// Rows (y)
const T = 202, HB = 217, RH = 18;
const rowTop = (i) => HB + (i - 1) * RH;
const rowBot = (i) => HB + i * RH;
const LAST_LEFT = 41;                    // "Total Materials" row
const TOT_ROWS = [rowBot(38), rowBot(39), rowBot(40), rowBot(41), rowBot(41) + 21, rowBot(41) + 42, rowBot(41) + 63];
const BOTTOM = TOT_ROWS[6];

// Capacity of one sheet
const CAP = { materials: 40, description: 14, other: 7, labor: 12 };
const DESC_ROW0 = 1, OTHER_ROW0 = 18, LABOR_ROW0 = 27;

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

let ctx;
function measure(text, size, family = SANS, weight = 'normal') {
  if (!ctx) {
    if (typeof document === 'undefined') return String(text).length * size * 0.55;
    ctx = document.createElement('canvas').getContext('2d');
  }
  ctx.font = `${weight} ${size}px ${family}`;
  return ctx.measureText(String(text)).width;
}

/** Shrinks the font (down to 70%) and then truncates so the text fits `max` px. */
function fit(text, max, size, family = SANS, weight = 'normal') {
  text = String(text ?? '');
  let s = size;
  while (s > size * 0.7 && measure(text, s, family, weight) > max) s -= 0.25;
  if (measure(text, s, family, weight) <= max) return { text, size: s };
  while (text.length > 1 && measure(text + '…', s, family, weight) > max) text = text.slice(0, -1);
  return { text: text + '…', size: s };
}

/** Word-wraps the description into lines that fit the "DESCRIPTION OF WORK" rows. */
export function wrapLines(text, max, size = 11, family = SANS) {
  const out = [];
  for (const para of String(text || '').split('\n')) {
    if (!para.trim()) { out.push(''); continue; }
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const tryLine = line ? line + ' ' + word : word;
      if (measure(tryLine, size, family) <= max) { line = tryLine; continue; }
      if (line) out.push(line);
      line = word;
      while (measure(line, size, family) > max && line.length > 1) {          // very long word
        let cut = line.length - 1;
        while (cut > 1 && measure(line.slice(0, cut), size, family) > max) cut--;
        out.push(line.slice(0, cut));
        line = line.slice(cut);
      }
    }
    out.push(line);
  }
  while (out.length && out[out.length - 1] === '') out.pop();
  return out;
}

function text(x, y, s, o = {}) {
  const attrs = [
    `x="${x}"`, `y="${y}"`,
    `font-family='${o.family || SANS}'`,
    `font-size="${o.size || 10}"`,
    o.weight ? `font-weight="${o.weight}"` : '',
    o.anchor ? `text-anchor="${o.anchor}"` : '',
    `fill="${o.fill || INK}"`,
    o.ls ? `letter-spacing="${o.ls}"` : '',
    o.tl ? `textLength="${o.tl}" lengthAdjust="spacingAndGlyphs"` : '',
    o.space ? 'xml:space="preserve"' : '',
  ].filter(Boolean).join(' ');
  return `<text ${attrs}>${esc(s)}</text>`;
}
const line = (x1, y1, x2, y2, w = 0.9) => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${BLUE}" stroke-width="${w}"/>`;
const hline = (y, x1, x2, w) => line(x1, y, x2, y, w);
const vline = (x, y1, y2, w) => line(x, y1, x, y2, w);

/** Value text helper that fits within a cell. */
function val(x, y, s, max, o = {}) {
  if (s === null || s === undefined || s === '') return '';
  const f = fit(s, max, o.size || 10.5, o.family || SANS, o.weight || 'normal');
  return text(x, y, f.text, { ...o, size: f.size, fill: o.fill || FILL });
}

// ---------------------------------------------------------------- static form

function formTemplate(settings, taxRate) {
  const p = [];
  // Title
  p.push(text(468, 45, 'JOB INVOICE', { size: 20.5, tl: 205, family: SANS, fill: '#1e1e22' }));

  // Company block (blue, centered)
  const cx = 252;
  const co = { size: 10.6, weight: 'bold', anchor: 'middle', fill: BLUE };
  p.push(text(cx, 64, settings.company_name, co));
  p.push(text(cx, 80, settings.company_address1, co));
  p.push(text(cx, 96.5, settings.company_address2, { ...co, space: true }));
  p.push(text(cx, 113, settings.company_phones, { ...co, space: true }));
  p.push(text(cx, 127.5, settings.company_contact, { ...co, space: true }));

  // To / Terms
  p.push(text(44, 142, 'To:', { size: 10.5, fill: '#333' }));
  p.push(hline(146.5, 74, 396, 0.8), hline(161, 74, 396, 0.8));
  p.push(text(38, 182, 'Terms:', { size: 6.4, fill: '#333' }));
  p.push(text(73, 186, settings.terms, { size: 11.2, family: SERIF, fill: '#222' }));

  // Start date
  p.push(text(557, 80, 'Start Date', { size: 10.4, fill: '#222' }));
  p.push(hline(83.5, 611, 772, 0.8));

  // Info box
  const bx0 = XR, bx1 = XE, by0 = 99, by1 = 190;
  p.push(`<rect x="${bx0}" y="${by0}" width="${bx1 - bx0}" height="${by1 - by0}" fill="none" stroke="${BLUE}" stroke-width="1.6"/>`);
  p.push(hline(128, bx0, bx1, 1), hline(142.5, bx0, bx1, 1), hline(157, bx0, bx1, 1));
  const lb = { size: 6.3, fill: '#333' };
  p.push(text(453, 106, 'PHONE', lb), text(699, 106, 'ORDER DATE', lb));
  p.push(text(453, 137.5, 'CONTRACT', lb), text(525, 137.5, 'TIME & MATERIAL', lb), text(627, 137.5, 'NOT-TO-EXCEED CONTRACT', lb));
  for (const x of [506, 610, 763]) p.push(`<rect x="${x}" y="${132}" width="4.2" height="4.2" fill="none" stroke="#333" stroke-width="0.7"/>`);
  p.push(text(453, 149, 'CUSTOMER ORDER NUMBER', lb), text(453, 163.5, 'JOB ADDRESS', lb));

  // ---- Table header
  const hd = { size: 10.4, weight: 'bold', family: SERIF, anchor: 'middle' };
  p.push(text((X0 + XQ) / 2, 213.5, 'Qty.', hd), text((XQ + XU) / 2, 213.5, 'U/M', hd), text(221, 213.5, 'MATERIALS', hd),
    text((XM + XP) / 2, 213.5, 'Price', hd), text((XP + XR) / 2, 213.5, 'Amount', hd), text(618, 213.5, 'DESCRIPTION OF WORK', hd));

  // ---- Left (materials) grid
  p.push(hline(T, X0, XR, 1.1));
  p.push(vline(X0, T, rowBot(LAST_LEFT), 1.1));
  for (const x of [XQ, XU, XM]) p.push(vline(x, T, rowBot(40)));
  p.push(vline(XP, T, rowBot(LAST_LEFT)));
  for (let i = 0; i <= 40; i++) p.push(hline(HB + i * RH, X0, XR));
  p.push(hline(rowBot(LAST_LEFT), X0, XR, 1.1));
  p.push(text(34, rowTop(LAST_LEFT) + 6.3, 'DATE COMPLETED', { size: 6, family: SERIF, weight: 'bold', fill: '#333' }));
  p.push(text(222, rowBot(LAST_LEFT) - 4.5, 'Total Materials', { size: 10.4, family: SERIF, weight: 'bold', anchor: 'middle' }));

  // Signature
  p.push(hline(1000, X0, XP, 0.9));
  p.push(text(33, 1012, 'Signature', { size: 7.4, fill: '#333' }));

  // ---- Right section frame
  p.push(vline(XR, T, BOTTOM, 1.1));
  p.push(vline(XE, HB, BOTTOM, 1.1));
  // Description rows 1..14 (header bottom is drawn by the materials loop, extended here)
  p.push(hline(HB, XR, XE));
  for (let i = 1; i <= 14; i++) p.push(hline(rowBot(i), XR, XE));

  // Other charges
  p.push(text((XR + XA) / 2, rowBot(16) - 7, 'OTHER CHARGES', { size: 11.2, weight: 'bold', anchor: 'middle' }));
  p.push(vline(XA, rowTop(17), BOTTOM));
  p.push(text((XA + XE) / 2, rowBot(17) - 5, 'AMOUNT', { size: 9.2, weight: 'bold', anchor: 'middle' }));
  for (let i = 17; i <= 38; i++) p.push(hline(rowBot(i), XR, XE));
  p.push(text((XL2 + XA) / 2, rowBot(25) - 4.5, 'Total Other', { size: 11.2, weight: 'bold', anchor: 'middle' }));

  // Labor
  const lh = { size: 11.2, weight: 'bold', anchor: 'middle' };
  p.push(text((XR + XL1) / 2, rowBot(26) - 4.5, 'Labor', lh), text((XL1 + XL2) / 2, rowBot(26) - 4.5, 'Hrs', lh),
    text((XL2 + XA) / 2, rowBot(26) - 4.5, 'Rate', lh), text((XA + XE) / 2, rowBot(26) - 4.5, 'Amount', lh));
  p.push(vline(XL1, rowTop(26), rowBot(38)), vline(XL2, rowTop(26), rowBot(38)));

  // Totals block
  for (let k = 1; k < TOT_ROWS.length; k++) p.push(hline(TOT_ROWS[k], XA, XE, k === TOT_ROWS.length - 1 ? 1.1 : 0.9));
  const tl = { size: 9.8, weight: 'bold', family: SERIF, anchor: 'end', space: true };
  const taxLabel = `MTRLS. SALES TAX ${+(+taxRate).toFixed(3)}%`;
  [['TOTAL  LABOR', 4], ['INSPECTION PERMIT', 21], ['MATERIALS', 13], ['TOTAL OTHER', 13], [taxLabel, 2], ['TOTAL', 13]]
    .forEach(([label, off], k) => p.push(text(XA - off, TOT_ROWS[k + 1] - 6, label, { ...tl, size: k === 5 ? 10.8 : 9.8 })));

  // Thank-you box
  const ty0 = TOT_ROWS[3], tx1 = 576;
  p.push(hline(ty0, XR, tx1, 1.1), vline(tx1, ty0, BOTTOM, 1.1), hline(BOTTOM, XR, tx1, 1.1));
  p.push(text((XR + tx1) / 2, ty0 + 24, 'THANK YOU', { size: 15.6, weight: 'bold', anchor: 'middle', fill: RED }));

  return p.join('\n');
}

// ---------------------------------------------------------------- values

/** ISO yyyy-mm-dd -> 12-8-2026 (as written on the paper form); anything else passes through. */
export function formDate(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v || '');
  return m ? `${+m[2]}-${+m[3]}-${m[1]}` : v;
}

function chunk(arr, size, page) { return arr.slice(page * size, (page + 1) * size); }

/**
 * @returns {string[]} one <svg> string per page
 */
export function renderInvoice(job, settings = {}) {
  const totals = computeTotals(job, settings);
  const desc = wrapLines(job.description, XE - XR - 9, 11);
  const mats = job.materials || [], labor = job.labor || [], other = job.other_charges || [];
  const pages = Math.max(1,
    Math.ceil(mats.length / CAP.materials), Math.ceil(desc.length / CAP.description),
    Math.ceil(other.length / CAP.other), Math.ceil(labor.length / CAP.labor));

  const out = [];
  for (let pg = 0; pg < pages; pg++) {
    const last = pg === pages - 1;
    const v = [];
    const base = { size: 11 };

    // Header values (repeated on each page)
    v.push(val(80, 143, job.customer_line1, 314, { size: 12 }));
    v.push(val(80, 157.5, job.customer_line2, 314, { size: 12 }));
    v.push(val(615, 80, formDate(job.start_date), 158, { size: 12 }));
    v.push(val(456, 122, job.phone, 230, { size: 11 }));
    v.push(val(699, 122, formDate(job.order_date), 82, { size: 10.5 }));
    const box = { contract: 506, tm: 610, nte: 763 }[job.contract_type];
    if (box) v.push(`<rect x="${box + 0.6}" y="132.6" width="3" height="3" fill="${FILL}"/>`);
    v.push(val(548, 153.5, job.customer_order_number, 230, { size: 9.5 }));
    v.push(val(470, 182, job.job_address, 308, { size: 13 }));

    // Materials
    chunk(mats, CAP.materials, pg).forEach((m, i) => {
      const y = rowBot(i + 1) - 5;
      v.push(val((X0 + XQ) / 2, y, qtyFmt(m.qty), XQ - X0 - 4, { ...base, anchor: 'middle' }));
      v.push(val((XQ + XU) / 2, y, m.um, XU - XQ - 4, { size: 9.5, anchor: 'middle' }));
      v.push(val(XU + 4, y, m.description, XM - XU - 8, base));
      v.push(val(XP - 3, y, money(m.price), XP - XM - 5, { size: 10, anchor: 'end' }));
      v.push(val(XR - 3, y, money(lineAmount(m)), XR - XP - 5, { size: 10, anchor: 'end' }));
    });

    // Description of work
    chunk(desc, CAP.description, pg).forEach((ln, i) => v.push(val(456, rowBot(DESC_ROW0 + i) - 5, ln, XE - XR - 8, base)));

    // Other charges
    chunk(other, CAP.other, pg).forEach((o, i) => {
      const y = rowBot(OTHER_ROW0 + i) - 5;
      v.push(val(456, y, o.description, XA - XR - 8, base));
      v.push(val(XE - 4, y, money(o.amount), XE - XA - 7, { size: 10.5, anchor: 'end' }));
    });

    // Labor
    chunk(labor, CAP.labor, pg).forEach((l, i) => {
      const y = rowBot(LABOR_ROW0 + i) - 5;
      v.push(val(456, y, l.worker_name, XL1 - XR - 8, base));
      v.push(val((XL1 + XL2) / 2, y, qtyFmt(l.hours), XL2 - XL1 - 6, { ...base, anchor: 'middle' }));
      v.push(val(XA - 4, y, money(l.rate), XA - XL2 - 7, { size: 10.5, anchor: 'end' }));
      v.push(val(XE - 4, y, money(laborAmount(l)), XE - XA - 7, { size: 10.5, anchor: 'end' }));
    });

    if (last) {
      const tv = { size: 10.5, anchor: 'end' };
      v.push(val(XE - 4, rowBot(25) - 5, money(totals.other, { blankZero: !other.length }), XE - XA - 7, tv));
      v.push(val(XR - 3, rowBot(LAST_LEFT) - 5, money(totals.materials, { blankZero: !mats.length }), XR - XP - 5, { size: 10, anchor: 'end', weight: 'bold' }));
      v.push(val(X0 + 3, rowBot(LAST_LEFT) - 2.5, formDate(job.date_completed), 60, { size: 8 }));
      const vals = [
        money(totals.labor, { blankZero: !labor.length }),
        money(totals.permit, { blankZero: true }),
        money(totals.materials, { blankZero: !mats.length }),
        money(totals.other, { blankZero: !other.length }),
        money(totals.tax, { blankZero: !mats.length }),
      ];
      vals.forEach((s, k) => v.push(val(XE - 4, TOT_ROWS[k + 1] - 6, s, XE - XA - 7, tv)));
      const empty = !mats.length && !labor.length && !other.length && !totals.permit;
      if (!empty) v.push(val(XE - 4, TOT_ROWS[6] - 6, money(totals.total, { symbol: true }), XE - XA - 7, { ...tv, size: 11.5, weight: 'bold' }));
    } else {
      v.push(val(XE - 4, TOT_ROWS[6] - 6, 'CONT’D', XE - XA - 7, { size: 9, anchor: 'end', weight: 'bold' }));
    }

    if (settings.print_invoice_number && job.invoice_number) {
      v.push(text(X0, 30, `No. ${job.invoice_number}`, { size: 13, weight: 'bold', fill: RED, family: SANS }));
    }
    if (pages > 1) v.push(text(XE, 1044, `Page ${pg + 1} of ${pages}`, { size: 8, anchor: 'end', fill: '#555' }));

    out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="100%" class="invoice-page" role="img" aria-label="Job invoice page ${pg + 1}">
<rect width="${W}" height="${H}" fill="#fff"/>
${formTemplate(settings, totals.taxRate)}
${v.join('\n')}
</svg>`);
  }
  return out;
}

/** Renders into a container element, one .sheet per page. */
export function mountInvoice(el, job, settings) {
  el.innerHTML = renderInvoice(job, settings).map((svg) => `<div class="sheet">${svg}</div>`).join('');
}

import nodemailer from 'nodemailer';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const OUTBOX = resolve('data/outbox');
const RESEND_API = (process.env.RESEND_API_URL || 'https://api.resend.com').replace(/\/+$/, '');

/** Which delivery method is in use: 'resend' | 'smtp' | null (outbox only). */
export function emailProvider() {
  if (process.env.RESEND_API_KEY) return 'resend';
  if (process.env.SMTP_HOST) return 'smtp';
  return null;
}
export const emailConfigured = () => emailProvider() !== null;

function fromHeader(fromName) {
  const from = process.env.MAIL_FROM || process.env.SMTP_USER || 'invoices@localhost';
  // MAIL_FROM may already be a full "Name <addr>" value
  if (/<.+>/.test(from) || !fromName) return from;
  return `"${fromName.replace(/"/g, '')}" <${from}>`;
}

const splitAddrs = (s) => (s ? String(s).split(/[,;]/).map((a) => a.trim()).filter(Boolean) : []);

async function sendViaResend({ fromName, to, cc, subject, text, html, sendId, jobId }) {
  const res = await fetch(`${RESEND_API}/emails`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
      // Retrying the same send never produces a duplicate email.
      'Idempotency-Key': `invoice-send-${sendId}`,
    },
    body: JSON.stringify({
      from: fromHeader(fromName),
      to: splitAddrs(to),
      cc: splitAddrs(cc).length ? splitAddrs(cc) : undefined,
      reply_to: process.env.MAIL_REPLY_TO || undefined,
      subject,
      text,
      html,
      tags: [{ name: 'send_id', value: String(sendId) }, { name: 'job_id', value: String(jobId ?? '') }],
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || data.error || `Resend returned HTTP ${res.status}`);
  return { status: 'sent', providerId: data.id };
}

let smtpTransport;
async function sendViaSmtp({ fromName, to, cc, subject, text, html }) {
  smtpTransport ??= nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: +(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === 'true' || process.env.SMTP_PORT === '465',
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
  });
  const info = await smtpTransport.sendMail({ from: fromHeader(fromName), to, cc: cc || undefined, subject, text, html });
  return { status: 'sent', providerId: info.messageId };
}

/**
 * Sends the email via Resend (RESEND_API_KEY) or SMTP (SMTP_HOST). With neither configured
 * it is written to data/outbox/ instead, so the whole flow (including open tracking) can be tried locally.
 */
export async function sendMail(msg) {
  const provider = emailProvider();
  if (provider === 'resend') return sendViaResend(msg);
  if (provider === 'smtp') return sendViaSmtp(msg);
  mkdirSync(OUTBOX, { recursive: true });
  const file = resolve(OUTBOX, `send-${msg.sendId}.html`);
  writeFileSync(file, `<!-- To: ${msg.to}${msg.cc ? ' Cc: ' + msg.cc : ''} | Subject: ${msg.subject} -->\n${msg.html}`);
  return { status: 'outbox', file };
}

/**
 * Verifies a Resend webhook (Resend signs webhooks the Svix way):
 * HMAC-SHA256 of `${svix-id}.${svix-timestamp}.${rawBody}` with the base64 secret after "whsec_".
 */
export function verifyResendWebhook(rawBody, headers, secret = process.env.RESEND_WEBHOOK_SECRET) {
  if (!secret) return false;
  const id = headers['svix-id'], ts = headers['svix-timestamp'], sigs = headers['svix-signature'];
  if (!id || !ts || !sigs) return false;
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 5 * 60) return false;      // replay protection
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const expected = createHmac('sha256', key).update(`${id}.${ts}.${rawBody}`).digest();
  return String(sigs).split(' ').some((part) => {
    const [, sig] = part.split(',');
    if (!sig) return false;
    const got = Buffer.from(sig, 'base64');
    return got.length === expected.length && timingSafeEqual(got, expected);
  });
}

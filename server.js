import express from 'express';
import { resolve } from 'node:path';
import { jobsApi, publicApi, resendWebhook } from './src/api.js';
import { emailProvider } from './src/mailer.js';
import { getSettings } from './src/db.js';
import { isTailnetIp, isLoopbackIp, tailscaleIdentity, officeLoginGuard } from './src/tailscale.js';

const app = express();
// Only trust X-Forwarded-* from a proxy on this machine (Caddy), so clients can't spoof their IP.
app.set('trust proxy', 'loopback');
const PUBLIC = resolve('public');

/** Optional shared-password protection (HTTP Basic auth) for the field and office sides. */
function requirePassword(envVar, realm) {
  return (req, res, next) => {
    const password = process.env[envVar];
    if (!password) return next();
    const [, b64] = (req.get('authorization') || '').split(' ');
    const supplied = b64 ? Buffer.from(b64, 'base64').toString().split(':').slice(1).join(':') : '';
    if (supplied === password) return next();
    res.set('WWW-Authenticate', `Basic realm="${realm}"`).status(401).send('Password required');
  };
}

/**
 * PORTAL_ACCESS=tailscale: the field and office portals (and the landing page) answer only
 * Tailscale addresses, plus this machine itself. Customer invoice links stay public.
 * The Caddyfile does the same; this is a second lock in case the app is reached some other way.
 */
function portalGuard(req, res, next) {
  if (process.env.PORTAL_ACCESS !== 'tailscale' || isTailnetIp(req.ip) || isLoopbackIp(req.ip)) return next();
  res.status(404).send('Not found');
}

// Resend delivery webhooks (needs the raw body, so it comes before any JSON parser).
app.use(resendWebhook());

// Customer-facing: invoice page + open-tracking pixel. Never password protected.
app.use(publicApi());
app.get('/i/:token', (req, res) => res.sendFile(resolve(PUBLIC, 'invoice.html')));

// Field side
app.use(['/field', '/office'], portalGuard, tailscaleIdentity());
app.use('/office', officeLoginGuard());
app.use('/field', requirePassword('FIELD_PASSWORD', 'Field'));
app.use('/field/api', jobsApi('field'));
app.use('/field', express.static(resolve(PUBLIC, 'field')));

// Office side (preview, invoicing, sending, tracking)
app.use('/office', requirePassword('OFFICE_PASSWORD', 'Office'));
app.use('/office/api', jobsApi('office'));
app.use('/office', express.static(resolve(PUBLIC, 'office')));

app.use('/shared', express.static(resolve(PUBLIC, 'shared')));
app.get('/', portalGuard, (req, res) => res.sendFile(resolve(PUBLIC, 'index.html')));

const port = +(process.env.PORT || 3000);
// Behind Caddy set HOST=127.0.0.1 so the app is only reachable through the proxy.
const host = process.env.HOST || undefined;
app.listen(port, host, () => {
  console.log(`EP Pay running on http://localhost:${port}`);
  console.log(`  Field:  http://localhost:${port}/field/   Office: http://localhost:${port}/office/`);
  if (process.env.PORTAL_ACCESS === 'tailscale') {
    console.log('  Field and office portals: Tailscale only');
    if (process.env.OFFICE_LOGINS) console.log(`  Office limited to: ${process.env.OFFICE_LOGINS}`);
    if (!getSettings().public_base_url) console.log('  ⚠ PUBLIC_BASE_URL not set: invoice links would point at the Tailscale address, which customers cannot open.');
  }
  const provider = emailProvider();
  if (provider === 'resend') {
    console.log(`  Email: Resend (from ${process.env.MAIL_FROM || '⚠ MAIL_FROM not set'})`);
    if (!process.env.RESEND_WEBHOOK_SECRET) console.log('  RESEND_WEBHOOK_SECRET not set: delivery/bounce updates from Resend are disabled.');
  } else if (provider === 'smtp') console.log('  Email: SMTP');
  else console.log('  Email not configured: emails are saved to data/outbox/ instead of being sent.');
});

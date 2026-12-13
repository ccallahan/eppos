# EP Pay

Job tickets, invoices and invoice delivery tracking for an electrical contractor. It has three parts:

| Part | URL | Who uses it |
|---|---|---|
| **Field** | `/field/` | Techs on their phones: customer, job address, work description, materials used, hours worked. Prices are hidden from them. |
| **Office: Invoices** | `/office/#/jobs` | Price tickets (catalog prices and worker rates fill in automatically), edit with a live preview of the paper **JOB INVOICE** form, generate the invoice number, print or save as PDF. |
| **Office: Sent & Tracking** | `/office/#/tracking` | Email the invoice or copy a tracked link to text it. See when it was sent, when the email was opened, and when the invoice itself was viewed or printed. |

The customer gets a link (`/i/<token>`) that shows the invoice as the paper form, with a Print / Save PDF button.

## Run it

Needs Node 22.13 or newer (it uses the built-in `node:sqlite`).

```bash
npm install
npm start          # http://localhost:3000
```

Data is stored in `data/eppay.db`. Back up that file.

## Configuration

Settings are read from environment variables. `npm start` also loads a `.env` file if there is one: copy `.env.example` to `.env` and fill it in.

| Variable | Purpose |
|---|---|
| `RESEND_API_KEY` | Sends email through [Resend](https://resend.com). |
| `MAIL_FROM` | Sender, e.g. `David F. Oldham Electric <invoices@yourdomain.com>`. Must be on a domain verified in Resend. |
| `MAIL_REPLY_TO` | Optional address that customer replies go to. |
| `RESEND_WEBHOOK_SECRET` | Optional. The signing secret of a Resend webhook pointed at `https://<public address>/webhooks/resend`. Enables Delivered / Bounced / Spam-complaint status in the office. |
| `PUBLIC_BASE_URL` | Public address used in email links and tracking images (can also be set in Office → Settings). |
| `OFFICE_PASSWORD` / `FIELD_PASSWORD` | If set, `/office` or `/field` asks for that password (any username). |
| `PORT` | Port to listen on (default 3000). |
| `HOST` | Address to listen on. Set `127.0.0.1` behind Caddy so the app is only reachable through it. |
| `OFFICE_LOGINS` | Comma-separated Tailscale logins allowed into `/office`. Others on the tailnet get the field app only. |
| `TAILSCALE_IDENTITY` | Set to `off` to stop asking Tailscale who is connected. |
| `PORTAL_ACCESS` | Set to `tailscale` to allow `/field` and `/office` only from Tailscale addresses (and the server itself). Customer invoice links stay public. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_SECURE` | Alternative to Resend. Used only when `RESEND_API_KEY` is not set. |

With no email settings at all, emails are written to `data/outbox/` instead of being sent, so you can try the whole flow locally.

### Setting up Resend

1. In Resend, add and verify your domain (Domains → Add domain, then add the DNS records it shows).
2. Create an API key with "Sending access" and put it in `.env` as `RESEND_API_KEY`. Set `MAIL_FROM` to an address on that domain.
3. Optional, for bounce and delivery status: in Resend → Webhooks, add `https://<public address>/webhooks/resend` with the events `email.delivered`, `email.delivery_delayed`, `email.bounced`, `email.complained` and `email.failed`. Copy its signing secret into `RESEND_WEBHOOK_SECRET`.
4. Restart the server. The startup log says `Email: Resend`.

Leave Resend's own open and click tracking off for this domain. The app tracks opens itself, and Resend's click tracking would rewrite the invoice link.

## Putting it online with Caddy and Tailscale

The included `Caddyfile` sets up two HTTPS sites in front of the app, and Caddy gets and renews both certificates itself:

| Address | Who can reach it | What it serves |
|---|---|---|
| Your domain, e.g. `invoices.yourdomain.com` | Anyone | Only invoice links, the open-tracking image and the Resend webhook. `/field` and `/office` return 404. |
| The server's Tailscale name, e.g. `eppay.your-tailnet.ts.net` | Devices on your tailnet | The field and office portals (and everything else). |

1. Point your domain at the server and open ports 80 and 443.
2. Install Tailscale on the server and on every phone and office computer that needs the portals. In the Tailscale admin console, turn on MagicDNS and HTTPS certificates. On Linux, add `TS_PERMIT_CERT_UID=caddy` to `/etc/default/tailscaled` and restart tailscaled, so Caddy may fetch the `.ts.net` certificate.
3. In `.env`, set `HOST=127.0.0.1`, `PORTAL_ACCESS=tailscale` and `PUBLIC_BASE_URL=https://invoices.yourdomain.com`. `PUBLIC_BASE_URL` matters: invoices are sent from the office on the Tailscale address, and without it the emailed links would point there, where customers can't open them.
4. Put both names in the `Caddyfile` (or run Caddy with `EPPAY_DOMAIN=…` and `EPPAY_TAILNET_HOST=…`), then start both: `npm start` and `caddy run --config Caddyfile`.
5. Use `https://invoices.yourdomain.com/webhooks/resend` as the Resend webhook address.
6. Field workers open `https://eppay.your-tailnet.ts.net/field/`, the office opens `https://eppay.your-tailnet.ts.net/office/`.

### Recognising people through Tailscale

Each device on a tailnet has its own address, and Tailscale on the server knows whose device it is. The app asks it (`tailscale whois`) on every portal connection, so people are recognised without logging in:

- **Field:** in Office → Settings → Workers, put each worker's Tailscale login next to their name. On their phone, the field app then opens straight to their tickets under their name (marked ✓) with no name to pick, and new tickets are always filed under them. A shared device with a Tailscale tag, or a login not linked yet, gets the usual name picker.
- **Office:** the header shows who is signed in, and each send in the activity timeline records who sent it. Set `OFFICE_LOGINS` to the owners' and office staff's logins, and field workers on the tailnet are refused at `/office`.

With `OFFICE_LOGINS` set, `OFFICE_PASSWORD` and `FIELD_PASSWORD` become optional. They mainly add a second lock in case a phone that's signed in to Tailscale is lost. You can also expire or remove a device in the Tailscale admin console.

The portals are locked twice: Caddy refuses non-Tailscale addresses, and with `PORTAL_ACCESS=tailscale` the app does too. Setting `OFFICE_PASSWORD` and `FIELD_PASSWORD` is still worthwhile, so a lost phone on the tailnet doesn't open the office.

Caddy also passes the customer's real IP to the app for the tracking log, keeps invoice links out of search engines and caches, and stops the invoice link's secret token from leaking to other sites through the Referer header.

## How open tracking works

- **Delivered / Bounced / Spam complaint** (with Resend webhooks): shown as a badge on the invoice and in the Delivery column. A bounce means the address is wrong; fix it and resend.
- **Email opened**: each email has an invisible 1×1 image (`/o/<token>.gif?s=<sendId>`). Some mail apps load it automatically (Apple Mail Privacy Protection) and others block images, so treat it as a hint.
- **Invoice viewed / printed**: logged by the invoice page's script when a person opens the link, so link scanners that only fetch the HTML don't count. This is the reliable signal.

Customers can only reach tracking and the invoice link if the app is on a public address (`PUBLIC_BASE_URL`), for example behind a reverse proxy or a tunnel.

## The invoice form

`public/shared/invoice-form.js` draws the paper form as an SVG at 8.5×11 in (816×1056 units). The column and row positions are constants at the top of the file. The company header, terms and tax rate come from Office → Settings. If a job has more lines than one sheet holds (40 materials, 14 description lines, 7 other charges, 12 labor lines), it continues onto more sheets, and the totals print on the last one.

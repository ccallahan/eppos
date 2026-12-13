// Who is on the other end of a Tailscale connection?
//
// Every device on a tailnet has its own address, and the Tailscale daemon on this
// server knows which person and device each address belongs to. `tailscale whois`
// asks it, so the app can recognise people without a login screen.
import { execFile } from 'node:child_process';
import { BlockList, isIP } from 'node:net';

const tailnet = new BlockList();
tailnet.addSubnet('100.64.0.0', 10, 'ipv4');
tailnet.addSubnet('fd7a:115c:a1e0::', 48, 'ipv6');
const loopback = new BlockList();
loopback.addSubnet('127.0.0.0', 8, 'ipv4');
loopback.addAddress('::1', 'ipv6');

function check(list, ip) {
  const addr = String(ip || '').replace(/^::ffff:(?=\d+\.)/, '');
  const family = isIP(addr);
  return family ? list.check(addr, family === 4 ? 'ipv4' : 'ipv6') : false;
}
export const isTailnetIp = (ip) => check(tailnet, ip);
export const isLoopbackIp = (ip) => check(loopback, ip);

const cache = new Map(); // ip -> { at, value }
const TTL_MS = 60_000;

function runWhois(ip) {
  return new Promise((resolve) => {
    execFile(process.env.TAILSCALE_BIN || 'tailscale', ['whois', '--json', ip], { timeout: 3000 }, (err, stdout) => {
      if (err) return resolve(null);
      try {
        const d = JSON.parse(stdout);
        const tags = d.Node?.Tags || [];
        const tagged = tags.length > 0 || d.UserProfile?.LoginName === 'tagged-devices';
        resolve({
          // Tagged devices (a shared truck tablet, say) belong to the tailnet, not a person.
          login: tagged ? null : (d.UserProfile?.LoginName || '').toLowerCase() || null,
          name: tagged ? null : d.UserProfile?.DisplayName || null,
          device: d.Node?.ComputedName || (d.Node?.Name || '').split('.')[0] || null,
          tags,
        });
      } catch { resolve(null); }
    });
  });
}

/** Tailscale identity for an address, or null if it isn't a tailnet address or can't be looked up. */
export async function whois(ip) {
  if (!isTailnetIp(ip)) return null;
  const hit = cache.get(ip);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const value = await runWhois(ip);
  cache.set(ip, { at: Date.now(), value });
  return value;
}

/** Express middleware: sets req.tsUser ({ login, name, device, tags } or null). */
export function tailscaleIdentity() {
  return async (req, res, next) => {
    req.tsUser = process.env.TAILSCALE_IDENTITY === 'off' ? null : await whois(req.ip);
    next();
  };
}

/** OFFICE_LOGINS=a@x.com,b@y.com limits the office to those Tailscale logins. */
export function officeLoginGuard() {
  const allowed = (process.env.OFFICE_LOGINS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  return (req, res, next) => {
    if (!allowed.length || isLoopbackIp(req.ip)) return next();
    if (req.tsUser?.login && allowed.includes(req.tsUser.login)) return next();
    const who = req.tsUser?.login ? `You're connected as ${req.tsUser.login}` : req.tsUser ? `This device (${req.tsUser.device}) isn't signed in as a person` : 'Your Tailscale login could not be identified';
    res.status(403).type('text').send(`${who}, which doesn't have office access. Ask the office to add you to OFFICE_LOGINS.`);
  };
}

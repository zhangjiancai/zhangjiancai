// Browser secure-context facts derived from the incoming request.
// Browsers treat HTTPS, localhost and loopback addresses as trustworthy origins.
// Plain LAN HTTP (for example http://192.168.31.22:3090) is not trustworthy and
// navigator.mediaDevices is deliberately absent there.

export function isLoopbackHostname(hostname) {
  const host = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return false;
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host === '::1') return true;
  return /^127(?:\.\d{1,3}){3}$/.test(host);
}

export function requestContext(req) {
  let hostname = '';
  try {
    hostname = new URL(`http://${String(req.headers?.host || '')}`).hostname;
  } catch {
    /* Host header missing or malformed: treat it as a non-loopback HTTP request. */
  }
  const forwarded = String(req.headers?.['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  const https = Boolean(req.socket?.encrypted) || forwarded === 'https';
  const loopback = isLoopbackHostname(hostname);
  return { secureContext: https || loopback, https, loopback, hostname };
}

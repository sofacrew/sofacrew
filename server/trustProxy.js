// Which peers may tell us the real client address (the X-Forwarded-For header).
//
// Behind a reverse proxy on the same machine, the proxy connects from the loopback
// address, so 'loopback' is the right default: a header forged by a stranger who reaches
// Sofacrew directly is ignored. Without this, every visitor would share the proxy's address
// and the host-password lockout (10 failures per address) would lock everybody at once.
//
// Inside Docker the proxy is another container, on a private network address, so the
// provided compose file sets SOFACREW_TRUST_PROXY to 'loopback, uniquelocal'.
//
// The value ends up in Express, so it is checked here: only Express's own keywords, a
// number of proxy hops, or an address / network (CIDR) are accepted.
export const DEFAULT_TRUST_PROXY = 'loopback';

const KEYWORDS = new Set(['loopback', 'linklocal', 'uniquelocal']);
const ADDRESS = /^(?:\d{1,3}(?:\.\d{1,3}){3}|[0-9a-fA-F:]+:[0-9a-fA-F:.]*)(?:\/\d{1,3})?$/;

export function parseTrustProxy(value) {
  if (value === undefined || value === null || String(value).trim() === '') return DEFAULT_TRUST_PROXY;
  const parts = String(value).split(',').map((part) => part.trim());
  const valid = parts.length > 0 && parts.every((part) => (
    KEYWORDS.has(part) || /^\d{1,2}$/.test(part) || ADDRESS.test(part)
  ));
  if (!valid) {
    throw new Error(`Invalid SOFACREW_TRUST_PROXY value ${JSON.stringify(String(value).slice(0, 80))}: use loopback, linklocal, uniquelocal, a number of hops, or addresses/networks separated by commas.`);
  }
  // A single number is a hop count for Express; anything else is a list.
  return parts.length === 1 && /^\d{1,2}$/.test(parts[0]) ? Number(parts[0]) : parts.join(', ');
}

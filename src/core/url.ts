// URL input normalization and site-relationship helpers.
// Pure functions only — no Electron imports, so they are unit-testable in Node.

const SEARCH_BASE = 'https://duckduckgo.com/?q=';

/**
 * Common two-part public suffixes (a deliberately small, hand-maintained
 * subset of the Public Suffix List covering the most common cases).
 * For these, the registrable domain is the last *three* labels.
 */
const TWO_PART_SUFFIXES = new Set<string>([
  // United Kingdom
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk', 'net.uk', 'sch.uk', 'ltd.uk', 'plc.uk',
  // Australia / New Zealand
  'com.au', 'net.au', 'org.au', 'edu.au', 'gov.au', 'asn.au', 'id.au',
  'co.nz', 'org.nz', 'net.nz', 'ac.nz', 'govt.nz', 'school.nz',
  // Asia
  'co.jp', 'or.jp', 'ne.jp', 'ac.jp', 'go.jp',
  'co.kr', 'or.kr', 'ne.kr', 'ac.kr', 'go.kr',
  'com.cn', 'net.cn', 'org.cn', 'gov.cn', 'edu.cn', 'ac.cn',
  'com.tw', 'org.tw', 'net.tw', 'edu.tw', 'gov.tw',
  'com.hk', 'org.hk', 'net.hk', 'edu.hk', 'gov.hk',
  'com.sg', 'org.sg', 'net.sg', 'edu.sg', 'gov.sg',
  'co.in', 'com.in', 'net.in', 'org.in', 'ac.in', 'gov.in', 'firm.in', 'ind.in',
  'co.id', 'or.id', 'ac.id', 'sch.id', 'go.id',
  'com.my', 'org.my', 'net.my', 'edu.my', 'gov.my',
  'com.ph', 'org.ph', 'net.ph', 'gov.ph',
  'com.vn', 'net.vn', 'org.vn', 'edu.vn', 'gov.vn',
  'co.th', 'or.th', 'ac.th', 'go.th', 'in.th', 'net.th',
  'com.pk', 'org.pk', 'net.pk', 'edu.pk', 'gov.pk',
  'com.bd', 'org.bd', 'net.bd', 'edu.bd', 'gov.bd',
  'com.np', 'org.np', 'net.np', 'edu.np', 'gov.np',
  'com.lk', 'org.lk', 'net.lk', 'edu.lk', 'gov.lk',
  // Americas
  'com.br', 'net.br', 'org.br', 'gov.br', 'edu.br',
  'com.mx', 'org.mx', 'gob.mx', 'edu.mx',
  'com.ar', 'net.ar', 'org.ar', 'gob.ar',
  'com.co', 'net.co', 'org.co', 'gov.co', 'edu.co',
  'com.pe', 'org.pe', 'gob.pe', 'edu.pe',
  'com.ve', 'org.ve', 'gob.ve',
  'com.cl', 'gob.cl', 'gov.cl',
  'com.uy', 'org.uy', 'gub.uy',
  // Europe / Middle East / Africa
  'co.za', 'org.za', 'net.za', 'gov.za', 'ac.za',
  'com.tr', 'org.tr', 'net.tr', 'gov.tr', 'edu.tr',
  'com.pl', 'org.pl', 'net.pl', 'gov.pl', 'edu.pl',
  'co.il', 'org.il', 'net.il', 'gov.il', 'ac.il',
  'com.eg', 'org.eg', 'net.eg', 'gov.eg', 'edu.eg',
  'com.ng', 'org.ng', 'net.ng', 'gov.ng', 'edu.ng',
  'co.ke', 'or.ke', 'ne.ke', 'go.ke', 'ac.ke',
  'com.ua', 'org.ua', 'net.ua', 'gov.ua', 'edu.ua',
  'com.ru', 'net.ru', 'org.ru',
]);

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function isValidIpv4(host: string): boolean {
  const m = IPV4_RE.exec(host);
  if (!m) return false;
  return m.slice(1).every((octet) => {
    // Reject leading zeros ("010.0.0.1") — ambiguous/octal in some parsers.
    if (octet.length > 1 && octet.startsWith('0')) return false;
    const n = Number(octet);
    return n >= 0 && n <= 255;
  });
}

function isIpv6Literal(host: string): boolean {
  // host here includes brackets, e.g. "[::1]" or "[2001:db8::1]"
  if (!host.startsWith('[') || !host.endsWith(']')) return false;
  try {
    return new URL(`http://${host}/`).hostname.length > 0;
  } catch {
    return false;
  }
}

function isLocalHost(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  return (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    isValidIpv4(h) ||
    (h.startsWith('[') && isIpv6Literal(h))
  );
}

/** Split "host[:port]" (host may be a bracketed IPv6 literal) into parts. */
function splitHostPort(authority: string): { host: string; port: string | null } | null {
  // Strip any userinfo for host detection purposes.
  const at = authority.lastIndexOf('@');
  const hostPort = at >= 0 ? authority.slice(at + 1) : authority;
  if (!hostPort) return null;

  if (hostPort.startsWith('[')) {
    const close = hostPort.indexOf(']');
    if (close < 0) return null;
    const host = hostPort.slice(0, close + 1);
    const rest = hostPort.slice(close + 1);
    if (rest === '') return { host, port: null };
    if (/^:\d{1,5}$/.test(rest)) {
      if (Number(rest.slice(1)) > 65535) return null;
      return { host, port: rest.slice(1) };
    }
    return null;
  }

  const colon = hostPort.lastIndexOf(':');
  if (colon >= 0) {
    const port = hostPort.slice(colon + 1);
    if (!/^\d{1,5}$/.test(port)) return null;
    const portNum = Number(port);
    if (portNum < 0 || portNum > 65535) return null;
    return { host: hostPort.slice(0, colon), port };
  }
  return { host: hostPort, port: null };
}

function isPlausibleDomain(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  if (h.length > 253) return false;
  if (!h.includes('.')) return false;
  if (h.startsWith('.') || h.startsWith('-')) return false;
  const labels = h.split('.');
  if (labels.some((label) => label.length === 0 || label.length > 63)) return false;
  // All-numeric dotted strings that aren't valid IPv4 (e.g. "3.14", "1.2.3.4.5",
  // "999.1.1.1") are searches, not hosts.
  if (labels.every((label) => /^\d+$/.test(label))) return false;
  const tld = labels[labels.length - 1];
  // TLD must contain at least one letter (covers IDN/punycode "xn--…").
  if (!/[a-z\u00a1-\uffff]/.test(tld)) return false;
  // Labels: letters/digits/hyphens (incl. unicode letters for IDN), no leading/trailing hyphen.
  return labels.every(
    (label) => !label.startsWith('-') && !label.endsWith('-') && /^[\p{L}\p{N}-]+$/u.test(label),
  );
}

/**
 * Does this address-bar input look like a URL/host rather than a search query?
 * True for: explicit http(s):// URLs, about:blank, localhost/IPs (with
 * optional port/path), and dotted domain names with no spaces.
 * False for: empty input, anything containing spaces, single words, and
 * dangerous/unsupported schemes (javascript:, data:, file:, …) — those are
 * treated as search text by normalizeInput, never navigated to directly.
 */
export function isProbablyUrl(input: string): boolean {
  const value = input.trim();
  if (!value) return false;
  if (/\s/.test(value)) return false;
  if (/^about:blank$/i.test(value)) return true;

  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):(.*)$/.exec(value);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    const rest = schemeMatch[2];
    if (scheme === 'http' || scheme === 'https') {
      // Require an authority: "https://example.com" or "https:example.com"
      const authority = rest.replace(/^\/\//, '').split(/[/?#]/)[0];
      return authority.length > 0;
    }
    // "localhost:3000" / "example.com:8080" — the part before ':' is a host,
    // not a scheme. Anything else with a scheme (javascript:, data:, mailto:,
    // file:, chrome:, …) is not navigable from the address bar.
    const hostPart = schemeMatch[1];
    const portMatch = /^(\d{1,5})([/?#].*)?$/.exec(rest);
    if (!portMatch) return false;
    if (Number(portMatch[1]) > 65535) return false;
    return isLocalHost(hostPart) || isPlausibleDomain(hostPart);
  }

  const authority = value.split(/[/?#]/)[0];
  const split = splitHostPort(authority);
  if (!split) return false;
  const { host } = split;
  if (isLocalHost(host)) return true;
  return isPlausibleDomain(host);
}

/**
 * Turn address-bar input into a navigable URL.
 * - Explicit http(s) URLs are kept (normalized via the URL parser).
 * - Bare domains get https://; localhost and IPs get http://.
 * - Everything else becomes a DuckDuckGo search with an encoded query.
 * - Empty input returns 'about:blank'.
 */
export function normalizeInput(input: string): string {
  const value = input.trim();
  if (!value) return 'about:blank';
  if (/^about:blank$/i.test(value)) return 'about:blank';

  if (!isProbablyUrl(value)) {
    return SEARCH_BASE + encodeURIComponent(value);
  }

  // Explicit http(s) scheme.
  const schemeMatch = /^(https?):(.*)$/i.exec(value);
  if (schemeMatch) {
    const rest = schemeMatch[2].replace(/^\/\//, '');
    try {
      return new URL(`${schemeMatch[1].toLowerCase()}://${rest}`).toString();
    } catch {
      return SEARCH_BASE + encodeURIComponent(value);
    }
  }

  const authority = value.split(/[/?#]/)[0];
  const split = splitHostPort(authority);
  const scheme = split && isLocalHost(split.host) ? 'http' : 'https';
  try {
    return new URL(`${scheme}://${value}`).toString();
  } catch {
    return SEARCH_BASE + encodeURIComponent(value);
  }
}

/**
 * Is this URL safe to hand to the OS / open externally?
 * Only http:, https:, and mailto: (with a non-empty address part).
 */
export function isSafeExternalUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return false;
  }
  if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
    return parsed.hostname.length > 0;
  }
  if (parsed.protocol === 'mailto:') {
    // Require something address-like before any ?subject=… parameters.
    const address = parsed.pathname.trim();
    return address.length > 0 && !/[\s\u0000-\u001f\u007f]/.test(address) && !/%0[ad]/i.test(address);
  }
  return false;
}

/**
 * Approximate registrable domain ("eTLD+1") for a hostname:
 * the last two labels, or last three for common two-part suffixes
 * (co.uk, com.au, …). IPs, localhost, and single labels return as-is.
 * Accepts a bare hostname, optionally with a port and/or trailing dot.
 */
export function registrableDomain(hostname: string): string {
  let host = hostname.trim().toLowerCase();
  if (!host) return '';

  // Strip port (but keep bracketed IPv6 intact).
  if (host.startsWith('[')) {
    const close = host.indexOf(']');
    if (close >= 0) host = host.slice(0, close + 1);
    return host; // IPv6 literal — no registrable-domain concept.
  }
  const colon = host.lastIndexOf(':');
  if (colon >= 0 && /^\d+$/.test(host.slice(colon + 1))) {
    host = host.slice(0, colon);
  }
  host = host.replace(/\.$/, '');

  if (!host.includes('.')) return host; // localhost, intranet names, single labels
  if (isValidIpv4(host)) return host;

  const labels = host.split('.').filter((label) => label.length > 0);
  if (labels.length <= 2) return labels.join('.');

  const lastTwo = labels.slice(-2).join('.');
  if (TWO_PART_SUFFIXES.has(lastTwo)) {
    return labels.slice(-3).join('.');
  }
  return lastTwo;
}

/**
 * Is `requestUrl` third-party relative to `pageUrl`?
 * Compares registrable domains, so subdomains of the same site are
 * first-party. Returns false on parse errors and for non-http(s)
 * schemes (data:, blob:, about:, …), which have no site of their own.
 */
export function isThirdParty(requestUrl: string, pageUrl: string): boolean {
  let request: URL;
  let page: URL;
  try {
    request = new URL(requestUrl);
    page = new URL(pageUrl);
  } catch {
    return false;
  }
  const webSchemes = new Set(['http:', 'https:', 'ws:', 'wss:']);
  if (!webSchemes.has(request.protocol) || !webSchemes.has(page.protocol)) {
    return false;
  }
  if (!request.hostname || !page.hostname) return false;
  return registrableDomain(request.hostname) !== registrableDomain(page.hostname);
}

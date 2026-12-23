import { describe, expect, it } from 'vitest';
import {
  isProbablyUrl,
  isSafeExternalUrl,
  isThirdParty,
  normalizeInput,
  registrableDomain,
} from '../src/core/url';

describe('normalizeInput — URLs', () => {
  it('adds https:// to a bare domain', () => {
    expect(normalizeInput('example.com')).toBe('https://example.com/');
  });

  it('trims whitespace and keeps path/query/fragment', () => {
    expect(normalizeInput('  example.com/path?q=1#frag  ')).toBe(
      'https://example.com/path?q=1#frag',
    );
  });

  it('keeps an explicit https URL', () => {
    expect(normalizeInput('https://sub.example.co.uk/a')).toBe('https://sub.example.co.uk/a');
  });

  it('keeps an explicit http URL (does not force-upgrade here)', () => {
    expect(normalizeInput('http://example.com/')).toBe('http://example.com/');
  });

  it('normalizes scheme case and missing slashes', () => {
    expect(normalizeInput('HTTPS:example.com')).toBe('https://example.com/');
  });

  it('supports domain with port', () => {
    expect(normalizeInput('example.com:8443/app')).toBe('https://example.com:8443/app');
  });

  it('uses http for localhost with port and path', () => {
    expect(normalizeInput('localhost:3000/dashboard')).toBe('http://localhost:3000/dashboard');
  });

  it('uses http for bare localhost', () => {
    expect(normalizeInput('localhost')).toBe('http://localhost/');
  });

  it('uses http for IPv4 addresses', () => {
    expect(normalizeInput('192.168.1.1:8080/admin')).toBe('http://192.168.1.1:8080/admin');
    expect(normalizeInput('127.0.0.1')).toBe('http://127.0.0.1/');
  });

  it('uses http for bracketed IPv6 literals', () => {
    expect(normalizeInput('[::1]:5173/')).toBe('http://[::1]:5173/');
  });

  it('passes about:blank through', () => {
    expect(normalizeInput('about:blank')).toBe('about:blank');
  });

  it('returns about:blank for empty / whitespace input', () => {
    expect(normalizeInput('')).toBe('about:blank');
    expect(normalizeInput('   ')).toBe('about:blank');
  });
});

describe('normalizeInput — searches', () => {
  it('searches for multi-word queries', () => {
    expect(normalizeInput('how to bake bread')).toBe(
      'https://duckduckgo.com/?q=how%20to%20bake%20bread',
    );
  });

  it('searches for a single word with no dot', () => {
    expect(normalizeInput('weather')).toBe('https://duckduckgo.com/?q=weather');
  });

  it('URL-encodes special characters in the query', () => {
    expect(normalizeInput('c++ & c#?')).toBe('https://duckduckgo.com/?q=c%2B%2B%20%26%20c%23%3F');
  });

  it('does not navigate to javascript: URLs — searches instead', () => {
    const result = normalizeInput('javascript:alert(1)');
    expect(result.startsWith('https://duckduckgo.com/?q=')).toBe(true);
  });

  it('does not navigate to data:/file: URLs — searches instead', () => {
    expect(normalizeInput('data:text/html,hi').startsWith('https://duckduckgo.com/?q=')).toBe(true);
    expect(normalizeInput('file:///etc/passwd').startsWith('https://duckduckgo.com/?q=')).toBe(true);
  });

  it('treats non-IP dotted numbers as searches', () => {
    expect(normalizeInput('3.14').startsWith('https://duckduckgo.com/?q=')).toBe(true);
    expect(normalizeInput('999.1.1.1').startsWith('https://duckduckgo.com/?q=')).toBe(true);
  });

  it('treats input with spaces as a search even if it contains a domain', () => {
    expect(normalizeInput('example.com is down').startsWith('https://duckduckgo.com/?q=')).toBe(true);
  });
});

describe('isProbablyUrl', () => {
  it('recognizes hosts and URLs', () => {
    expect(isProbablyUrl('example.com')).toBe(true);
    expect(isProbablyUrl('https://example.com')).toBe(true);
    expect(isProbablyUrl('localhost:3000')).toBe(true);
    expect(isProbablyUrl('127.0.0.1:8080/x')).toBe(true);
    expect(isProbablyUrl('[2001:db8::1]')).toBe(true);
  });

  it('rejects queries and dangerous schemes', () => {
    expect(isProbablyUrl('')).toBe(false);
    expect(isProbablyUrl('hello world')).toBe(false);
    expect(isProbablyUrl('weather')).toBe(false);
    expect(isProbablyUrl('javascript:alert(1)')).toBe(false);
    expect(isProbablyUrl('chrome://settings')).toBe(false);
    expect(isProbablyUrl('example.com:99999')).toBe(false); // port out of range
    expect(isProbablyUrl('-bad-.com')).toBe(false);
  });
});

describe('isSafeExternalUrl', () => {
  it('allows http, https, and mailto', () => {
    expect(isSafeExternalUrl('https://example.com/path')).toBe(true);
    expect(isSafeExternalUrl('http://example.com')).toBe(true);
    expect(isSafeExternalUrl('mailto:someone@example.com')).toBe(true);
    expect(isSafeExternalUrl('mailto:someone@example.com?subject=Hi')).toBe(true);
  });

  it('rejects other schemes and garbage', () => {
    expect(isSafeExternalUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeExternalUrl('file:///etc/passwd')).toBe(false);
    expect(isSafeExternalUrl('data:text/html,hi')).toBe(false);
    expect(isSafeExternalUrl('ftp://example.com/file')).toBe(false);
    expect(isSafeExternalUrl('mailto:')).toBe(false);
    expect(isSafeExternalUrl('not a url')).toBe(false);
    expect(isSafeExternalUrl('')).toBe(false);
    expect(isSafeExternalUrl('https://')).toBe(false);
  });
});

describe('registrableDomain', () => {
  it('returns last two labels for ordinary domains', () => {
    expect(registrableDomain('www.example.com')).toBe('example.com');
    expect(registrableDomain('a.b.c.example.org')).toBe('example.org');
    expect(registrableDomain('example.com')).toBe('example.com');
  });

  it('returns last three labels for two-part suffixes', () => {
    expect(registrableDomain('www.bbc.co.uk')).toBe('bbc.co.uk');
    expect(registrableDomain('shop.example.com.au')).toBe('example.com.au');
    expect(registrableDomain('www.example.co.jp')).toBe('example.co.jp');
    expect(registrableDomain('example.co.uk')).toBe('example.co.uk');
  });

  it('handles case, trailing dot, and port', () => {
    expect(registrableDomain('WWW.Example.COM.')).toBe('example.com');
    expect(registrableDomain('www.example.com:8443')).toBe('example.com');
  });

  it('returns IPs and single labels as-is', () => {
    expect(registrableDomain('192.168.1.10')).toBe('192.168.1.10');
    expect(registrableDomain('localhost')).toBe('localhost');
    expect(registrableDomain('localhost:3000')).toBe('localhost');
    expect(registrableDomain('[::1]:8080')).toBe('[::1]');
    expect(registrableDomain('')).toBe('');
  });
});

describe('isThirdParty', () => {
  it('treats subdomains of the same site as first-party', () => {
    expect(isThirdParty('https://cdn.example.com/a.js', 'https://www.example.com/')).toBe(false);
    expect(isThirdParty('https://example.com/a.js', 'https://example.com/')).toBe(false);
  });

  it('treats different registrable domains as third-party', () => {
    expect(isThirdParty('https://tracker.net/pixel.gif', 'https://www.example.com/')).toBe(true);
    expect(isThirdParty('https://example.com.evil.com/', 'https://example.com/')).toBe(true);
  });

  it('respects two-part suffixes', () => {
    expect(isThirdParty('https://cdn.bbc.co.uk/a.js', 'https://www.bbc.co.uk/news')).toBe(false);
    expect(isThirdParty('https://www.itv.co.uk/a.js', 'https://www.bbc.co.uk/news')).toBe(true);
  });

  it('ignores scheme and port differences', () => {
    expect(isThirdParty('http://example.com:8080/a', 'https://example.com/')).toBe(false);
    expect(isThirdParty('wss://socket.example.com/', 'https://example.com/')).toBe(false);
  });

  it('returns false on parse errors and non-web schemes', () => {
    expect(isThirdParty('not a url', 'https://example.com/')).toBe(false);
    expect(isThirdParty('https://tracker.net/', 'not a url')).toBe(false);
    expect(isThirdParty('data:image/png;base64,AAAA', 'https://example.com/')).toBe(false);
    expect(isThirdParty('blob:https://example.com/1234', 'https://example.com/')).toBe(false);
    expect(isThirdParty('about:blank', 'https://example.com/')).toBe(false);
  });
});

describe('audit regressions — url', () => {
  it('rejects out-of-range port on bracketed IPv6 hosts', () => {
    expect(isProbablyUrl('[::1]:99999')).toBe(false);
    expect(isProbablyUrl('[::1]:8080')).toBe(true);
  });
  it('treats over-long dotted hosts as searches, not URLs', () => {
    const host = `${'a'.repeat(250)}.example.com`;
    expect(isProbablyUrl(host)).toBe(false);
  });
  it('rejects mailto header injection via encoded CRLF', () => {
    expect(isSafeExternalUrl('mailto:a@b.com%0d%0aBcc:%20evil@x.com')).toBe(false);
    expect(isSafeExternalUrl('mailto:a@b.com')).toBe(true);
  });
});

// Proxy rule construction, validation, and fail-closed policy.
//
// Security posture:
// - A configured-but-invalid proxy never formats to '' (direct). It formats
//   to FAIL_CLOSED_PROXY_RULES so a caller that blindly applies the rules
//   cannot leak traffic outside the proxy because of a typo.
// - resolveEffectiveProxy() is the policy layer callers should use: with
//   proxyOnly enabled, an unreachable OR merely unverified proxy blocks all
//   traffic via a dead local endpoint. It never silently falls back direct.

import type { ProxyConfig } from '../shared/types';

/**
 * Dead local endpoint (discard port 9 on loopback, nothing listens there in
 * practice; connection is refused immediately). Pointing a session at this
 * blocks navigation without any packet leaving the machine.
 */
export const FAIL_CLOSED_PROXY_RULES = 'http=127.0.0.1:9;https=127.0.0.1:9';

export interface EffectiveProxy {
  /** Value for Electron session.setProxy({ proxyRules }). '' = direct. */
  rules: string;
  /** True when navigation must be blocked (fail-closed state). */
  blocked: boolean;
  /** Human-readable explanation, safe to show in UI / diagnostics. */
  reason: string;
}

/** Wrap a bare IPv6 literal in brackets for host:port contexts. */
function formatHost(host: string): string {
  const h = host.trim();
  if (h.startsWith('[') && h.endsWith(']')) return h;
  if (h.includes(':')) return `[${h}]`; // bare IPv6 literal
  return h;
}

/**
 * Build Electron `proxyRules` for a config.
 * - none            -> '' (direct)
 * - http            -> 'http=host:port;https=host:port'
 * - https           -> 'http=https://host:port;https=https://host:port'
 *                      (TLS to the proxy itself; Chromium scheme-qualified form)
 * - socks5          -> 'socks5://host:port' (covers all schemes; Chromium
 *                      resolves DNS at the proxy for SOCKS5 by default)
 * - invalid non-none -> FAIL_CLOSED_PROXY_RULES (never direct; see header)
 */
export function buildProxyRules(cfg: ProxyConfig): string {
  if (!cfg || cfg.type === 'none') return '';
  if (validateProxy(cfg) !== null) return FAIL_CLOSED_PROXY_RULES;
  const endpoint = `${formatHost(cfg.host)}:${cfg.port}`;
  switch (cfg.type) {
    case 'http':
      return `http=${endpoint};https=${endpoint}`;
    case 'https':
      return `http=https://${endpoint};https=https://${endpoint}`;
    case 'socks5':
      return `socks5://${endpoint}`;
    default:
      return FAIL_CLOSED_PROXY_RULES;
  }
}

function isValidIpv4(host: string): boolean {
  const parts = host.split('.');
  if (parts.length !== 4) return false;
  return parts.every((p) => {
    if (!/^\d{1,3}$/.test(p)) return false;
    if (p.length > 1 && p.startsWith('0')) return false; // octal ambiguity
    const n = Number(p);
    return n >= 0 && n <= 255;
  });
}

function isValidIpv6(host: string): boolean {
  let h = host;
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  if (!h.includes(':')) return false;
  // Zone ids (%eth0) are not meaningful for a proxy endpoint.
  if (h.includes('%')) return false;
  // Embedded IPv4 tail, e.g. ::ffff:192.0.2.1
  const lastColon = h.lastIndexOf(':');
  const tail = h.slice(lastColon + 1);
  let groupsPart = h;
  if (tail.includes('.')) {
    if (!isValidIpv4(tail)) return false;
    groupsPart = h.slice(0, lastColon + 1) + '0:0'; // v4 tail counts as 2 groups
  }
  const doubleColon = groupsPart.split('::');
  if (doubleColon.length > 2) return false;
  const isGroup = (g: string) => /^[0-9a-fA-F]{1,4}$/.test(g);
  if (doubleColon.length === 2) {
    const left = doubleColon[0] === '' ? [] : doubleColon[0].split(':');
    const right = doubleColon[1] === '' ? [] : doubleColon[1].split(':');
    // '::' must compress at least one group, so total explicit groups < 8.
    if (left.length + right.length >= 8) return false;
    return [...left, ...right].every(isGroup);
  }
  const groups = groupsPart.split(':');
  return groups.length === 8 && groups.every(isGroup);
}

function isValidHostname(host: string): boolean {
  const h = host.endsWith('.') ? host.slice(0, -1) : host; // FQDN root dot
  if (h.length === 0 || h.length > 253) return false;
  return h.split('.').every(
    (label) =>
      label.length >= 1 &&
      label.length <= 63 &&
      /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(label),
  );
}

/**
 * Validate a proxy config. Returns null when valid (including type 'none',
 * where host/port are ignored), otherwise a user-facing error message.
 */
export function validateProxy(cfg: ProxyConfig): string | null {
  if (!cfg || typeof cfg !== 'object') return 'Proxy configuration is missing.';
  if (cfg.type === 'none') return null;
  if (cfg.type !== 'http' && cfg.type !== 'https' && cfg.type !== 'socks5') {
    return `Unsupported proxy type: ${String(cfg.type)}`;
  }

  const host = typeof cfg.host === 'string' ? cfg.host.trim() : '';
  if (!host) return 'Proxy host is required.';
  if (/\s/.test(host)) return 'Proxy host must not contain spaces.';
  if (host.includes('://')) {
    return 'Proxy host must not include a scheme (enter host only, e.g. proxy.example.com).';
  }
  if (/[/?#@\\]/.test(host)) {
    return 'Proxy host must be a hostname or IP address only (no path, query, or credentials).';
  }
  if (host.includes(':')) {
    // A colon is only legal inside an IPv6 literal; host:port belongs in the port field.
    if (!isValidIpv6(host)) {
      return 'Proxy host is not a valid IPv6 address (put the port in the port field, not the host).';
    }
  } else if (/^[\d.]+$/.test(host)) {
    if (!isValidIpv4(host)) return 'Proxy host is not a valid IPv4 address.';
  } else if (!isValidHostname(host)) {
    return 'Proxy host is not a valid hostname.';
  }

  if (
    typeof cfg.port !== 'number' ||
    !Number.isInteger(cfg.port) ||
    cfg.port < 1 ||
    cfg.port > 65535
  ) {
    return 'Proxy port must be an integer between 1 and 65535.';
  }

  if (cfg.username !== undefined && cfg.username !== '') {
    if (typeof cfg.username !== 'string' || /[\s:]/.test(cfg.username) || /[\u0000-\u001f\u007f]/.test(cfg.username)) {
      return 'Proxy username must not contain spaces, colons, or control characters.';
    }
  }
  if (cfg.password !== undefined && cfg.password !== '') {
    if (typeof cfg.password !== 'string' || /[\u0000-\u001f\u007f]/.test(cfg.password)) {
      return 'Proxy password must not contain control characters.';
    }
  }
  if (cfg.bypassList !== undefined && cfg.bypassList !== '') {
    if (typeof cfg.bypassList !== 'string' || /[\u0000-\u001f\u007f]/.test(cfg.bypassList)) {
      return 'Proxy bypass list contains invalid characters.';
    }
    // A catch-all bypass would silently defeat proxy-only fail-closed mode:
    // every request would go direct while the UI claims proxy protection.
    if (cfg.proxyOnly) {
      const entries = cfg.bypassList.split(/[;,]/).map((e) => e.trim());
      if (entries.includes('*')) {
        return 'Proxy bypass list must not contain * while proxy-only browsing is enabled.';
      }
    }
  }
  return null;
}

/**
 * True when the config can be applied as-is. Note: type 'none' is usable —
 * it is a deliberate direct-connection configuration, not an error.
 */
export function isProxyConfigUsable(cfg: ProxyConfig): boolean {
  return validateProxy(cfg) === null;
}

/**
 * Decide the effective proxy rules given reachability:
 * - proxyReachable: true = verified reachable, false = verified unreachable,
 *   null = not yet verified.
 *
 * Fail-closed matrix (proxyOnly = user forbids any direct traffic):
 * - none, proxyOnly off            -> direct
 * - none, proxyOnly on             -> BLOCKED (proxy demanded, none configured)
 * - invalid config, proxyOnly on   -> BLOCKED
 * - invalid config, proxyOnly off  -> direct, reason says why (user allowed fallback)
 * - reachable                      -> configured proxy rules
 * - unreachable, proxyOnly on      -> BLOCKED (dead endpoint)
 * - unreachable, proxyOnly off     -> direct, reason notes fallback allowed by user setting
 * - unverified, proxyOnly on       -> BLOCKED until verified (dead endpoint)
 * - unverified, proxyOnly off      -> configured proxy rules (Chromium errors
 *                                     rather than leaking direct if it is dead)
 */
export function resolveEffectiveProxy(
  cfg: ProxyConfig,
  proxyReachable: boolean | null,
): EffectiveProxy {
  if (!cfg || cfg.type === 'none') {
    if (cfg?.proxyOnly) {
      return {
        rules: FAIL_CLOSED_PROXY_RULES,
        blocked: true,
        reason: 'Proxy-only browsing is enabled but no proxy is configured; navigation is blocked.',
      };
    }
    return { rules: '', blocked: false, reason: 'No proxy configured; direct connection.' };
  }

  const error = validateProxy(cfg);
  if (error !== null) {
    if (cfg.proxyOnly) {
      return {
        rules: FAIL_CLOSED_PROXY_RULES,
        blocked: true,
        reason: `Invalid proxy configuration (${error}) Proxy-only browsing is enabled; navigation is blocked.`,
      };
    }
    return {
      rules: '',
      blocked: false,
      reason: `Invalid proxy configuration (${error}) Falling back to a direct connection, which your settings allow.`,
    };
  }

  if (proxyReachable === true) {
    return { rules: buildProxyRules(cfg), blocked: false, reason: 'Proxy verified reachable.' };
  }

  if (proxyReachable === false) {
    if (cfg.proxyOnly) {
      return {
        rules: FAIL_CLOSED_PROXY_RULES,
        blocked: true,
        reason: 'Proxy is unreachable and proxy-only browsing is enabled; navigation is blocked instead of falling back to a direct connection.',
      };
    }
    return {
      rules: '',
      blocked: false,
      reason: 'Proxy is unreachable; using a direct connection because proxy-only browsing is off (fallback allowed by your setting).',
    };
  }

  // proxyReachable === null: not yet verified.
  if (cfg.proxyOnly) {
    return {
      rules: FAIL_CLOSED_PROXY_RULES,
      blocked: true,
      reason: 'Proxy has not been verified yet and proxy-only browsing is enabled; navigation is blocked until the proxy check passes.',
    };
  }
  return {
    rules: buildProxyRules(cfg),
    blocked: false,
    reason: 'Proxy not yet verified; applying the configured proxy.',
  };
}

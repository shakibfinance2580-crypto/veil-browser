import { createPublicKey, verify, type KeyObject } from 'node:crypto';
import type { Entitlement } from '../shared/types';

export const FREE_MAX_PROFILES = 2;
export const PREMIUM_MAX_PROFILES = 10;
// Back-compat aliases named in docs/CONTRACT.md
export const FREE_MAX = FREE_MAX_PROFILES;
export const PREMIUM_MAX = PREMIUM_MAX_PROFILES;

/**
 * Ed25519 public key used to verify premium license tokens.
 *
 * SECURITY / OPERATIONS: Only the PUBLIC key belongs in this repo / shipped app.
 * The matching PRIVATE key must be generated and held solely by the licensing
 * server (or an offline signing machine / HSM / secret manager) and must NEVER
 * be committed, shipped, logged, or saved in this project. Anyone holding the
 * private key can mint premium licenses.
 *
 * Operator keypair generated 2026-12-23 for the project owner (admin).
 * The private half is held by the owner outside this repo — never commit it.
 */
export const EMBEDDED_PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAjkD3/adGE2LW2Lo9Ya6MBgNghJuLymrsAW+3vFFS1sg=
-----END PUBLIC KEY-----
`;

export interface LicensePayload {
  email: string;
  tier: 'premium';
  /** Issued-at, epoch milliseconds. */
  iat: number;
  /** Expiry, epoch milliseconds. */
  exp: number;
  /** Unique token id (for revocation lists server-side). */
  jti: string;
}

let keyCache: { pem: string; key: KeyObject } | null = null;
function cachedPublicKey(pem: string): KeyObject {
  if (keyCache?.pem !== pem) keyCache = { pem, key: createPublicKey(pem) };
  return keyCache.key;
}

function free(reason: string): Entitlement {
  return { tier: 'free', maxProfiles: FREE_MAX_PROFILES, valid: false, reason };
}

function isLicensePayload(v: unknown): v is LicensePayload {
  if (!v || typeof v !== 'object') return false;
  const p = v as Record<string, unknown>;
  return (
    typeof p.email === 'string' && p.email.length > 0 && p.email.length <= 254 && p.email.includes('@') &&
    p.tier === 'premium' &&
    typeof p.iat === 'number' && Number.isFinite(p.iat) && p.iat >= 0 &&
    typeof p.exp === 'number' && Number.isFinite(p.exp) && p.exp > p.iat &&
    typeof p.jti === 'string' && p.jti.length > 0 && p.jti.length <= 128
  );
}

/**
 * Decode (but do NOT trust) the payload of a license token.
 * Token format: base64url(payloadJson) + '.' + base64url(ed25519Signature)
 * where the signature is over the ASCII bytes of the payloadB64 segment.
 * Returns null for any malformed token. Callers must use verifyLicense()
 * before granting any entitlement — this function performs no verification.
 */
export function parseLicensePayload(token: unknown): LicensePayload | null {
  if (typeof token !== 'string' || token.length > 4096) return null;
  const parts = token.trim().split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  // Strict base64url alphabet (no padding required).
  if (!/^[A-Za-z0-9_-]+$/.test(parts[0]) || !/^[A-Za-z0-9_-]+$/.test(parts[1])) return null;
  try {
    const json = Buffer.from(parts[0], 'base64url').toString('utf8');
    const parsed: unknown = JSON.parse(json);
    return isLicensePayload(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Verify a license token against an Ed25519 public key (PEM, SPKI).
 * Any failure — malformed, bad signature, wrong key, not-yet-valid, expired —
 * yields the free tier with valid:false and a human-readable reason.
 * Unsigned / unverified payload data is never trusted.
 */
export function verifyLicense(
  token: unknown,
  publicKeyPem: string = EMBEDDED_PUBLIC_KEY_PEM,
  nowMs: number = Date.now(),
): Entitlement {
  if (typeof token !== 'string' || !token.trim()) return free('No license key provided.');
  if (token.length > 4096) return free('Malformed license key.');
  const parts = token.trim().split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return free('Malformed license key.');
  const [payloadB64, sigB64] = parts;
  if (!/^[A-Za-z0-9_-]+$/.test(payloadB64) || !/^[A-Za-z0-9_-]+$/.test(sigB64)) {
    return free('Malformed license key.');
  }
  const payload = parseLicensePayload(token);
  if (!payload) return free('Malformed license payload.');

  let signature: Buffer;
  try {
    signature = Buffer.from(sigB64, 'base64url');
  } catch {
    return free('Malformed license signature.');
  }
  // Ed25519 signatures are exactly 64 bytes.
  if (signature.length !== 64) return free('Invalid license signature.');

  let ok = false;
  try {
    const key = cachedPublicKey(publicKeyPem);
    if (key.asymmetricKeyType !== 'ed25519') return free('Invalid license verification key.');
    ok = verify(null, Buffer.from(payloadB64, 'utf8'), key, signature);
  } catch {
    return free('License verification failed.');
  }
  if (!ok) return free('License signature is invalid.');

  // Only now, after signature verification, may payload fields be trusted.
  if (payload.iat > nowMs + 5 * 60 * 1000) return free('License is not yet valid.');
  if (payload.exp <= nowMs) {
    return { ...free('License has expired.'), email: payload.email, expiresAt: payload.exp };
  }
  return {
    tier: 'premium',
    maxProfiles: PREMIUM_MAX_PROFILES,
    email: payload.email,
    expiresAt: payload.exp,
    valid: true,
  };
}

export function canCreateProfile(
  currentCount: number,
  entitlement: Entitlement,
): { ok: boolean; error?: string } {
  const max = entitlement?.valid && entitlement.tier === 'premium'
    ? PREMIUM_MAX_PROFILES
    : FREE_MAX_PROFILES;
  if (!Number.isFinite(currentCount) || currentCount < 0) {
    return { ok: false, error: 'Invalid profile count.' };
  }
  if (currentCount >= max) {
    return {
      ok: false,
      error: max === FREE_MAX_PROFILES
        ? `Free plan allows up to ${FREE_MAX_PROFILES} profiles. Upgrade to Premium for up to ${PREMIUM_MAX_PROFILES}.`
        : `Premium plan allows up to ${PREMIUM_MAX_PROFILES} profiles.`,
    };
  }
  return { ok: true };
}

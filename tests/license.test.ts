import { describe, it, expect, beforeAll } from 'vitest';
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import {
  FREE_MAX_PROFILES, PREMIUM_MAX_PROFILES, EMBEDDED_PUBLIC_KEY_PEM,
  parseLicensePayload, verifyLicense, canCreateProfile,
  type LicensePayload,
} from '../src/core/license';

const NOW = 1_800_000_000_000; // fixed clock for determinism
let privateKey: KeyObject;
let publicPem: string;

function makeToken(payload: Partial<LicensePayload> = {}, key: KeyObject = privateKey): string {
  const full: LicensePayload = {
    email: 'user@example.com', tier: 'premium',
    iat: NOW - 1000, exp: NOW + 365 * 24 * 3600 * 1000, jti: 'test-jti-1',
    ...payload,
  };
  const payloadB64 = Buffer.from(JSON.stringify(full), 'utf8').toString('base64url');
  const sig = sign(null, Buffer.from(payloadB64, 'utf8'), key);
  return `${payloadB64}.${sig.toString('base64url')}`;
}

beforeAll(() => {
  const pair = generateKeyPairSync('ed25519');
  privateKey = pair.privateKey;
  publicPem = pair.publicKey.export({ type: 'spki', format: 'pem' }) as string;
});

describe('license constants', () => {
  it('free=2 premium=10 and embedded key is a public PEM only', () => {
    expect(FREE_MAX_PROFILES).toBe(2);
    expect(PREMIUM_MAX_PROFILES).toBe(10);
    expect(EMBEDDED_PUBLIC_KEY_PEM).toContain('BEGIN PUBLIC KEY');
    expect(EMBEDDED_PUBLIC_KEY_PEM).not.toContain('PRIVATE');
  });
});

describe('verifyLicense', () => {
  it('accepts a valid premium token', () => {
    const ent = verifyLicense(makeToken(), publicPem, NOW);
    expect(ent).toMatchObject({ tier: 'premium', maxProfiles: 10, valid: true, email: 'user@example.com' });
    expect(ent.expiresAt).toBeGreaterThan(NOW);
  });

  it('rejects expired tokens as free', () => {
    const ent = verifyLicense(makeToken({ exp: NOW - 1 }), publicPem, NOW);
    expect(ent).toMatchObject({ tier: 'free', maxProfiles: 2, valid: false });
    expect(ent.reason).toMatch(/expired/i);
  });

  it('rejects a tampered payload (signature no longer matches)', () => {
    const token = makeToken();
    const [, sig] = token.split('.');
    const forgedPayload = Buffer.from(JSON.stringify({
      email: 'attacker@example.com', tier: 'premium', iat: NOW - 1000,
      exp: NOW + 10 * 365 * 24 * 3600 * 1000, jti: 'forged',
    }), 'utf8').toString('base64url');
    const ent = verifyLicense(`${forgedPayload}.${sig}`, publicPem, NOW);
    expect(ent).toMatchObject({ tier: 'free', valid: false });
    expect(ent.reason).toMatch(/signature/i);
  });

  it('rejects tokens signed with a different (wrong) key', () => {
    const other = generateKeyPairSync('ed25519');
    const ent = verifyLicense(makeToken({}, other.privateKey), publicPem, NOW);
    expect(ent).toMatchObject({ tier: 'free', valid: false });
  });

  it('rejects a valid token checked against the embedded key when signed by a test key', () => {
    const ent = verifyLicense(makeToken(), EMBEDDED_PUBLIC_KEY_PEM, NOW);
    expect(ent.valid).toBe(false);
    expect(ent.tier).toBe('free');
  });

  it('rejects malformed tokens without throwing', () => {
    for (const bad of ['', '   ', 'abc', 'a.b.c', '.', '!!!.???', 'e30.e30', null, undefined, 42, {}]) {
      const ent = verifyLicense(bad as never, publicPem, NOW);
      expect(ent).toMatchObject({ tier: 'free', maxProfiles: 2, valid: false });
      expect(ent.reason).toBeTruthy();
    }
  });

  it('rejects unsigned payload claiming premium', () => {
    const payloadB64 = Buffer.from(JSON.stringify({
      email: 'a@b.com', tier: 'premium', iat: NOW, exp: NOW + 1e9, jti: 'x',
    }), 'utf8').toString('base64url');
    const fakeSig = Buffer.alloc(64, 7).toString('base64url');
    expect(verifyLicense(`${payloadB64}.${fakeSig}`, publicPem, NOW).valid).toBe(false);
  });
});

describe('parseLicensePayload', () => {
  it('decodes a well-formed payload (unverified)', () => {
    expect(parseLicensePayload(makeToken())).toMatchObject({ email: 'user@example.com', tier: 'premium' });
  });
  it('returns null for malformed input', () => {
    for (const bad of ['', 'abc', 'a.b.c', '!!!.???', null, undefined, 7]) {
      expect(parseLicensePayload(bad as never)).toBeNull();
    }
    const notPremium = Buffer.from(JSON.stringify({ email: 'a@b.com', tier: 'free', iat: 1, exp: 2, jti: 'x' })).toString('base64url');
    expect(parseLicensePayload(`${notPremium}.AAAA`)).toBeNull();
  });
});

describe('canCreateProfile', () => {
  // Computed lazily inside tests: describe bodies run before beforeAll.
  const free = () => verifyLicense('', publicPem, NOW);
  const premium = () => verifyLicense(makeToken(), publicPem, NOW);

  it('enforces free limit of 2', () => {
    expect(canCreateProfile(0, free()).ok).toBe(true);
    expect(canCreateProfile(1, free()).ok).toBe(true);
    const blocked = canCreateProfile(2, free());
    expect(blocked.ok).toBe(false);
    expect(blocked.error).toMatch(/2 profiles/);
  });

  it('enforces premium limit of 10', () => {
    expect(canCreateProfile(2, premium()).ok).toBe(true);
    expect(canCreateProfile(9, premium()).ok).toBe(true);
    const blocked = canCreateProfile(10, premium());
    expect(blocked.ok).toBe(false);
    expect(blocked.error).toMatch(/10 profiles/);
  });

  it('treats an invalid/expired premium entitlement as free', () => {
    const expired = verifyLicense(makeToken({ exp: NOW - 1 }), publicPem, NOW);
    expect(canCreateProfile(2, expired).ok).toBe(false);
  });
});

describe('audit regressions — license', () => {
  it('rejects oversized tokens without parsing them', () => {
    expect(parseLicensePayload('a'.repeat(5000) + '.' + 'b'.repeat(88))).toBeNull();
    expect(verifyLicense('a'.repeat(5000), publicPem, NOW).valid).toBe(false);
  });
  it('rejects payloads with exp <= iat even when correctly signed', () => {
    const payload = { email: 'a@b.com', tier: 'premium', iat: NOW, exp: NOW, jti: 'x1' };
    const b64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const sig = sign(null, Buffer.from(b64), privateKey).toString('base64url');
    expect(verifyLicense(`${b64}.${sig}`, publicPem, NOW - 1000).valid).toBe(false);
  });
});

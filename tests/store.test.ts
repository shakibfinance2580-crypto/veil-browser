import { describe, expect, it } from 'vitest';
import {
  createProfileRecord,
  dedupeBookmarks,
  isValidProfileId,
  partitionForProfile,
  pruneHistory,
  sanitizeProfilePatch,
} from '../src/core/store';
import { Bookmark, DEFAULT_PRIVACY, DEFAULT_PROXY, HistoryEntry } from '../src/shared/types';

const ID = '3f8a1c2e-1111-4222-8333-444455556666';

function history(profileId: string, visitedAt: number, url = `https://example.com/${visitedAt}`): HistoryEntry {
  return { id: `${profileId}-${visitedAt}`, profileId, url, title: 't', visitedAt };
}

function bookmark(profileId: string, url: string, createdAt: number, id = `${profileId}-${createdAt}`): Bookmark {
  return { id, profileId, url, title: 't', createdAt };
}

describe('createProfileRecord', () => {
  it('creates a profile with defaults and the given identity', () => {
    const p = createProfileRecord('Work', '💼', '#FF8800', ID, 1234);
    expect(p).toMatchObject({ id: ID, name: 'Work', icon: '💼', color: '#ff8800', createdAt: 1234 });
    expect(p.privacy).toEqual(DEFAULT_PRIVACY);
    expect(p.proxy).toEqual(DEFAULT_PROXY);
  });

  it('deep-copies default privacy/proxy so profiles cannot mutate each other', () => {
    const a = createProfileRecord('A', 'a', '#111111', ID, 1);
    const b = createProfileRecord('B', 'b', '#222222', 'other-id', 2);
    a.privacy.canvasProtection = false;
    a.privacy.permissions.media = 'deny';
    a.proxy.host = '127.0.0.1';
    expect(b.privacy.canvasProtection).toBe(true);
    expect(b.privacy.permissions.media).toBe('ask');
    expect(b.proxy.host).toBe('');
    expect(DEFAULT_PRIVACY.canvasProtection).toBe(true);
    expect(DEFAULT_PRIVACY.permissions.media).toBe('ask');
  });

  it('trims and caps the name, and falls back for blank name/icon and bad color', () => {
    const p = createProfileRecord(`  ${'x'.repeat(60)}  `, '   ', 'red', ID, 1);
    expect(p.name).toHaveLength(40);
    expect(p.icon).toBe('●');
    expect(p.color).toBe('#6d5df6');
    expect(createProfileRecord('   ', '', '#12345', ID, 1).name).toBe('Profile');
  });

  it('rejects an invalid profile id', () => {
    expect(() => createProfileRecord('A', 'a', '#111111', '../escape', 1)).toThrow(/Invalid profile id/);
  });
});

describe('sanitizeProfilePatch', () => {
  it('strips id, createdAt, and unknown keys', () => {
    const patch = sanitizeProfilePatch({
      id: 'hacked', createdAt: 0, name: 'New',
      ...({ isPremium: true } as object),
    } as never);
    expect(patch).toEqual({ name: 'New' });
  });

  it('trims/caps name and drops blank names', () => {
    expect(sanitizeProfilePatch({ name: '  Personal  ' }).name).toBe('Personal');
    expect(sanitizeProfilePatch({ name: 'y'.repeat(80) }).name).toHaveLength(40);
    expect(sanitizeProfilePatch({ name: '   ' })).not.toHaveProperty('name');
  });

  it('validates hex colors and normalizes case', () => {
    expect(sanitizeProfilePatch({ color: '#ABC' }).color).toBe('#abc');
    expect(sanitizeProfilePatch({ color: '#A1B2C3' }).color).toBe('#a1b2c3');
    expect(sanitizeProfilePatch({ color: 'blue' })).not.toHaveProperty('color');
    expect(sanitizeProfilePatch({ color: '#12345g' })).not.toHaveProperty('color');
  });

  it('caps icon to two glyphs without splitting emoji', () => {
    expect(sanitizeProfilePatch({ icon: '🦊🦊🦊' }).icon).toBe('🦊🦊');
    expect(sanitizeProfilePatch({ icon: 'ab' }).icon).toBe('ab');
    expect(sanitizeProfilePatch({ icon: '' })).not.toHaveProperty('icon');
  });

  it('copies nested privacy/proxy and trims downloadDir', () => {
    const privacy = { ...DEFAULT_PRIVACY, permissions: { media: 'deny' as const } };
    const patch = sanitizeProfilePatch({ privacy, downloadDir: '  /tmp/dl  ' });
    expect(patch.downloadDir).toBe('/tmp/dl');
    expect(patch.privacy?.permissions.media).toBe('deny');
    expect(patch.privacy?.permissions.geolocation).toBe('ask'); // defaults merged
    patch.privacy!.permissions.media = 'allow';
    expect(privacy.permissions.media).toBe('deny');
    expect(sanitizeProfilePatch({ downloadDir: '  ' }).downloadDir).toBeUndefined();
  });

  it('returns an empty patch for empty/garbage input', () => {
    expect(sanitizeProfilePatch({})).toEqual({});
    expect(sanitizeProfilePatch(null as never)).toEqual({});
  });
});

describe('partitionForProfile / isValidProfileId', () => {
  it('names partitions persist:veil-<id>, distinct per profile', () => {
    expect(partitionForProfile(ID)).toBe(`persist:veil-${ID}`);
    expect(partitionForProfile('a')).not.toBe(partitionForProfile('b'));
  });

  it('throws for ids that could escape the partition namespace', () => {
    for (const bad of ['', '../x', 'a/b', 'a b', 'a.b', 'persist:veil-x', '-lead', 'trail-', 'x'.repeat(65)]) {
      expect(isValidProfileId(bad)).toBe(false);
      expect(() => partitionForProfile(bad)).toThrow(/Invalid profile id/);
    }
  });

  it('accepts uuids and simple alphanumeric-dash ids', () => {
    expect(isValidProfileId(ID)).toBe(true);
    expect(isValidProfileId('profile-1')).toBe(true);
    expect(isValidProfileId('A')).toBe(true);
    expect(isValidProfileId(42)).toBe(false);
    expect(isValidProfileId(undefined)).toBe(false);
  });
});

describe('pruneHistory', () => {
  it('keeps the newest entries per profile, independently', () => {
    const entries = [
      history('a', 1), history('a', 5), history('a', 3),
      history('b', 2), history('b', 4),
    ];
    const kept = pruneHistory(entries, 2);
    expect(kept.map((e) => e.id)).toEqual(['a-5', 'b-4', 'a-3', 'b-2']);
  });

  it('defaults to 1000 per profile and does not mutate input', () => {
    const entries = Array.from({ length: 1005 }, (_, i) => history('a', i));
    const copy = [...entries];
    const kept = pruneHistory(entries);
    expect(kept).toHaveLength(1000);
    expect(kept[0].visitedAt).toBe(1004);
    expect(kept[kept.length - 1].visitedAt).toBe(5);
    expect(entries).toEqual(copy);
  });

  it('handles empty input and non-positive limits', () => {
    expect(pruneHistory([])).toEqual([]);
    expect(pruneHistory([history('a', 1)], 0)).toEqual([]);
    expect(pruneHistory([history('a', 1)], -3)).toEqual([]);
  });
});

describe('dedupeBookmarks', () => {
  it('keeps the earliest bookmark per profile+url', () => {
    const out = dedupeBookmarks([
      bookmark('a', 'https://x.com', 300, 'late'),
      bookmark('a', 'https://x.com', 100, 'early'),
      bookmark('a', 'https://y.com', 200, 'other'),
    ]);
    expect(out.map((b) => b.id)).toEqual(['early', 'other']);
  });

  it('does not dedupe the same URL across different profiles', () => {
    const out = dedupeBookmarks([
      bookmark('a', 'https://x.com', 100),
      bookmark('b', 'https://x.com', 50),
    ]);
    expect(out).toHaveLength(2);
  });

  it('handles empty input', () => {
    expect(dedupeBookmarks([])).toEqual([]);
  });
});

describe('audit regressions — store', () => {
  it('sanitizeProfilePatch strips injected passwordEnc and wrong-typed fields', () => {
    const patch = sanitizeProfilePatch({
      privacy: { userAgent: 123, javascriptEnabled: 'false', secureDns: 'bogus' } as never,
      proxy: { type: 'http', host: 'p.example.com', port: 8080, proxyOnly: true, passwordEnc: 'AAAA', hasPassword: true } as never,
    });
    expect(patch.privacy?.userAgent).toBe('');
    expect(patch.privacy?.javascriptEnabled).toBe(true); // string 'false' not trusted
    expect(patch.privacy?.secureDns).toBe('automatic');
    expect(patch.proxy).not.toHaveProperty('passwordEnc');
    expect(patch.proxy).not.toHaveProperty('hasPassword');
    expect(patch.proxy?.host).toBe('p.example.com');
  });
  it('pruneHistory and dedupeBookmarks tolerate malformed entries', () => {
    const entries = [
      { id: '1', profileId: 'p1', url: 'https://a.com', title: '', visitedAt: 5 },
      { id: '2', profileId: 'p1', url: 'https://b.com', title: '', visitedAt: NaN },
      null,
    ] as never[];
    expect(pruneHistory(entries)).toHaveLength(1);
    expect(dedupeBookmarks([null, { id: '1', profileId: 'p', url: 'https://a.com', title: '', createdAt: 1 }] as never[])).toHaveLength(1);
  });
});

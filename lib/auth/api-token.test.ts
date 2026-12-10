import { describe, expect, it } from 'vitest';
import { cleanTokenName, hashApiToken, mintApiToken, readBearerToken, MAX_TOKEN_NAME_LENGTH } from './api-token';

describe('mintApiToken', () => {
  it('mints a fresh, prefixed token each time, with its hash and a short display prefix', () => {
    const a = mintApiToken();
    const b = mintApiToken();
    expect(a.token).toMatch(/^hilka_[A-Za-z0-9_-]{43}$/);
    expect(a.token).not.toBe(b.token);
    expect(a.hash).toBe(hashApiToken(a.token));
    expect(a.token.startsWith(a.prefix)).toBe(true);
    expect(a.prefix.length).toBeLessThan(a.token.length / 2);
  });

  it('hashes deterministically and never returns the token itself', () => {
    const { token } = mintApiToken();
    expect(hashApiToken(token)).toBe(hashApiToken(token));
    expect(hashApiToken(token)).not.toContain(token);
  });
});

describe('readBearerToken', () => {
  const { token } = mintApiToken();

  it('reads a bearer token, case-insensitively on the scheme', () => {
    expect(readBearerToken(`Bearer ${token}`)).toBe(token);
    expect(readBearerToken(`bearer ${token}`)).toBe(token);
  });

  it('refuses anything that is not one of our tokens', () => {
    expect(readBearerToken(null)).toBeNull();
    expect(readBearerToken('')).toBeNull();
    expect(readBearerToken(token)).toBeNull();
    expect(readBearerToken(`Basic ${token}`)).toBeNull();
    expect(readBearerToken('Bearer hilka_short')).toBeNull();
    expect(readBearerToken(`Bearer ${token.slice(6)}`)).toBeNull();
    expect(readBearerToken(`Bearer ${token} extra`)).toBeNull();
  });
});

describe('cleanTokenName', () => {
  it('trims and collapses spaces', () => {
    expect(cleanTokenName('  Claude   Code ')).toBe('Claude Code');
  });

  it('refuses empty, overlong and non-string names', () => {
    expect(cleanTokenName('   ')).toBeNull();
    expect(cleanTokenName('x'.repeat(MAX_TOKEN_NAME_LENGTH + 1))).toBeNull();
    expect(cleanTokenName(42)).toBeNull();
  });
});

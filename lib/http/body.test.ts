import { describe, expect, it } from 'vitest';
import { readJson } from './body';

const post = (body: BodyInit, headers?: HeadersInit) => new Request('http://test/', { method: 'POST', body, headers });

describe('readJson', () => {
  it('parses a body within the limit, multi-byte text included', async () => {
    expect(await readJson(post('{"a":"їжак"}'), 100)).toEqual({ ok: true, value: { a: 'їжак' } });
  });

  it('refuses a body over the limit, whether or not it said how long it is', async () => {
    const tooLarge = { ok: false, status: 413, error: 'too_large' };
    expect(await readJson(post('"aaaaaaaaaaaa"'), 10)).toEqual(tooLarge);
    expect(await readJson(post('"a"', { 'content-length': '999' }), 10)).toEqual(tooLarge);
    expect(await readJson(post('"aaaaaaaaaaaa"', { 'content-length': '3' }), 10)).toEqual(tooLarge);
  });

  it('counts bytes, not characters', async () => {
    expect(await readJson(post('"їїїїї"'), 10)).toMatchObject({ status: 413 });
  });

  it('calls broken JSON and no body invalid', async () => {
    const invalid = { ok: false, status: 400, error: 'invalid_body' };
    expect(await readJson(post('{'), 10)).toEqual(invalid);
    expect(await readJson(new Request('http://test/', { method: 'POST' }), 10)).toEqual(invalid);
  });
});

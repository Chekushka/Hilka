import { describe, expect, it } from 'vitest';
import { OWN_SNIPPET_LIMIT, TYPED_INSERT_LIMIT, blocksInsertion, isOwnText, rememberSnippet } from './paste-guard';

const doc = 'n = int(input())\nfor i in range(n):\n    print(i * 2)\n';

describe('isOwnText', () => {
  it('accepts text already in the editor, ignoring indentation', () => {
    expect(isOwnText('print(i * 2)', doc, [])).toBe(true);
    expect(isOwnText('        print(i * 2)\n', doc, [])).toBe(true);
    expect(isOwnText('for i in range(n):\n print(i * 2)', doc, [])).toBe(true);
    expect(isOwnText('range(n)', doc, [])).toBe(true);
  });

  it('accepts text copied or cut from the editor earlier', () => {
    expect(isOwnText('total = 0', doc, ['total = 0\n'])).toBe(true);
  });

  it('accepts whitespace', () => {
    expect(isOwnText('  \n\n', doc, [])).toBe(true);
  });

  it('refuses code from elsewhere', () => {
    expect(isOwnText('print(sum(range(n)))', doc, [])).toBe(false);
    expect(isOwnText('n = int(input())\nprint(n)', doc, [])).toBe(false);
  });
});

describe('blocksInsertion', () => {
  it('blocks a paste from outside, however short', () => {
    expect(blocksInsertion({ text: 'x', pasted: true }, doc, [])).toBe(true);
  });

  it('lets a paste of own text through', () => {
    expect(blocksInsertion({ text: 'print(i * 2)', pasted: true }, doc, [])).toBe(false);
  });

  it('never judges ordinary typing, a new line with indentation included', () => {
    expect(blocksInsertion({ text: 'q', pasted: false }, doc, [])).toBe(false);
    expect(blocksInsertion({ text: '\n        ', pasted: false }, doc, [])).toBe(false);
    expect(blocksInsertion({ text: 'a'.repeat(TYPED_INSERT_LIMIT), pasted: false }, doc, [])).toBe(false);
  });

  it('treats a long typed insertion (a phone keyboard clipboard) like a paste', () => {
    const program = 'for i in range(10):\n    print(i)\n';
    expect(blocksInsertion({ text: program, pasted: false }, doc, [])).toBe(true);
    expect(blocksInsertion({ text: program, pasted: false }, program, [])).toBe(false);
  });
});

describe('rememberSnippet', () => {
  it('keeps the newest first, without repeats or blanks', () => {
    let snippets = rememberSnippet([], 'a = 1');
    snippets = rememberSnippet(snippets, 'b = 2');
    snippets = rememberSnippet(snippets, 'a = 1');
    snippets = rememberSnippet(snippets, '   ');
    expect(snippets).toEqual(['a = 1', 'b = 2']);
  });

  it('forgets the oldest past the limit', () => {
    let snippets: string[] = [];
    for (let i = 0; i <= OWN_SNIPPET_LIMIT; i++) snippets = rememberSnippet(snippets, `x = ${i}`);
    expect(snippets).toHaveLength(OWN_SNIPPET_LIMIT);
    expect(snippets).not.toContain('x = 0');
  });
});

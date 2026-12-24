/**
 * Text Postgres will take. It refuses a NUL character, and half of a surrogate
 * pair inside jsonb, with an error — so one stray character in a student's
 * program would lose the whole attempt. Each becomes U+FFFD, as a decoder would make it.
 */
export function storableText(text: string): string {
  // With the `u` flag a paired surrogate is one code point and never matches the range.
  return text.replace(/[\u0000\ud800-\udfff]/gu, '\ufffd');
}

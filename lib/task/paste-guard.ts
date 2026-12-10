/**
 * Which insertions into the code editor count as bringing code in from
 * outside, for sessions where the teacher has not allowed pasting
 * (`sessions.allow_paste`). Decided with the project owner: students were
 * pasting whole programs instead of working through them; the editor now
 * refuses them, so the code has to be typed.
 *
 * Moving one's own code around stays allowed: text that is already in the
 * editor, or was copied or cut from it on this screen, may be pasted back.
 * Indentation is ignored in that comparison, since moving a line into a block
 * changes it.
 *
 * Not every paste arrives as one: a phone keyboard's clipboard strip inserts
 * the text as if typed. A single typed insertion this long is not typing, so
 * it is judged the same way. Pure, so it is unit-tested apart from CodeMirror.
 */

/** A typed insertion of more characters than this at once is treated like a paste. */
export const TYPED_INSERT_LIMIT = 24;

/** How many copied or cut snippets the editor remembers. */
export const OWN_SNIPPET_LIMIT = 20;

function normalize(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join('\n');
}

/** Whether `inserted` is the student's own text: already in the editor, or copied or cut from it. */
export function isOwnText(inserted: string, doc: string, ownSnippets: readonly string[]): boolean {
  const wanted = normalize(inserted);
  if (wanted.length === 0) return true;
  if (normalize(doc).includes(wanted)) return true;
  return ownSnippets.some((snippet) => normalize(snippet).includes(wanted));
}

/**
 * Whether one insertion must be refused. `pasted` is true for a paste or a
 * drop; otherwise the insertion was typed (or came from the keyboard), and
 * only an implausibly long one is judged.
 */
export function blocksInsertion(
  insertion: { text: string; pasted: boolean },
  doc: string,
  ownSnippets: readonly string[]
): boolean {
  if (!insertion.pasted && insertion.text.length <= TYPED_INSERT_LIMIT) return false;
  return !isOwnText(insertion.text, doc, ownSnippets);
}

/** The snippet list after one more copy or cut: newest first, no repeats, at most OWN_SNIPPET_LIMIT. */
export function rememberSnippet(snippets: readonly string[], text: string): string[] {
  if (normalize(text).length === 0) return [...snippets];
  return [text, ...snippets.filter((s) => s !== text)].slice(0, OWN_SNIPPET_LIMIT);
}

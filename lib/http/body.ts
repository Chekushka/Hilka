/**
 * Reads a JSON request body no larger than `maxBytes`. For the routes anyone
 * can call: `request.json()` takes whatever is sent, up to the host's 4.5 MB,
 * and what it takes may be stored. Stops reading once over, whatever
 * `Content-Length` claimed.
 */
export type JsonBody = { ok: true; value: unknown } | { ok: false; status: 400 | 413; error: 'invalid_body' | 'too_large' };

const TOO_LARGE: JsonBody = { ok: false, status: 413, error: 'too_large' };

export async function readJson(request: Request, maxBytes: number): Promise<JsonBody> {
  if (Number(request.headers.get('content-length') ?? 0) > maxBytes) return TOO_LARGE;
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    const reader = request.body?.getReader();
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        void reader.cancel().catch(() => undefined);
        return TOO_LARGE;
      }
      chunks.push(value);
    }
    return { ok: true, value: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
  } catch {
    return { ok: false, status: 400, error: 'invalid_body' };
  }
}

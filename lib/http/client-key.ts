/**
 * Who a request came from, for a rate limiter. On Vercel the platform sets
 * `x-forwarded-for` itself and drops whatever the caller sent, so the first
 * address is the real one; anywhere else a caller could write their own.
 * A whole school usually shares one address, so a limit keyed on it must fit a class.
 */
export function clientKey(request: Request): string {
  return request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
}

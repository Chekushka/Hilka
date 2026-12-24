const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * An id from a URL or a request body that is not a uuid names nothing — a 404,
 * not a Postgres cast error. The queries that take such an id check it themselves.
 */
export function isUuid(value: string): boolean {
  return UUID.test(value);
}

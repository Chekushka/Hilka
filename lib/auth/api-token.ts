/**
 * Personal access tokens for the MCP endpoint (app/api/mcp): the pure half —
 * minting, hashing, and reading one back from a request's Authorization
 * header. The database half is lib/db/api-tokens.ts.
 *
 * A token is a bearer credential for everything the teacher can do to their
 * own classes, so it is treated like a login link: 256 random bits, stored
 * only as a SHA-256 hash (no salt or slow hash needed at that entropy — there
 * is nothing to guess), shown once.
 */
import { createHash, randomBytes } from 'node:crypto';

export const API_TOKEN_PREFIX = 'hilka_';
/** How much of the token the list shows, so a teacher can tell two apart. Not enough to use. */
const DISPLAY_PREFIX_LENGTH = API_TOKEN_PREFIX.length + 6;
export const MAX_TOKEN_NAME_LENGTH = 60;
/** More than anyone needs; a bound on what one account can mint. */
export const MAX_ACTIVE_TOKENS = 10;

/** A token as its owner's list shows it: never the token itself. Dates are ISO. */
export interface ApiTokenSummary {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

const TOKEN_RE = /^hilka_[A-Za-z0-9_-]{43}$/;

export function mintApiToken(): { token: string; hash: string; prefix: string } {
  const token = API_TOKEN_PREFIX + randomBytes(32).toString('base64url');
  return { token, hash: hashApiToken(token), prefix: token.slice(0, DISPLAY_PREFIX_LENGTH) };
}

export function hashApiToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** The token in `Authorization: Bearer <token>`, or null when the header is missing or is not one of ours. */
export function readBearerToken(header: string | null): string | null {
  if (!header) return null;
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
  if (!match) return null;
  return TOKEN_RE.test(match[1]) ? match[1] : null;
}

/** A token's name as the teacher typed it: trimmed, non-empty, bounded. Null when unusable. */
export function cleanTokenName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const name = value.trim().replace(/\s+/g, ' ');
  return name.length > 0 && name.length <= MAX_TOKEN_NAME_LENGTH ? name : null;
}

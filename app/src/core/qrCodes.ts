// The three QR codes used while pairing, and how to tell them apart.
// Kept free of phone-only imports so it can be tested in Node.
import type { PairQr, PairReplyQr } from '../../../shared/protocol';

/** The code the server prints after install: where it is and the one-time setup token. */
export interface ServerQr {
  v: 1;
  url: string;
  token: string;
}

export type ParsedQr =
  | { kind: 'server'; url: string; token: string }
  | ({ kind: 'partner' } & PairQr)
  | ({ kind: 'reply' } & PairReplyQr)
  | { kind: 'unknown' };

/** A public signing key: 32 bytes as URL-safe base64 without padding. */
export const isSignPk = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{43}$/.test(v);

const isToken = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200;

/**
 * Turns whatever was typed or scanned into a WebSocket address.
 * "ourspace.duckdns.org", "https://ourspace.duckdns.org/" and "wss://ourspace.duckdns.org" all give
 * "wss://ourspace.duckdns.org". Plain ws:// and http:// stay unencrypted (only for testing at home).
 */
export function normalizeServerUrl(input: string): string {
  let u = input.trim().replace(/\/+$/, '');
  if (/^https:\/\//i.test(u)) u = 'wss://' + u.slice(8);
  else if (/^http:\/\//i.test(u)) u = 'ws://' + u.slice(7);
  else if (!/^wss?:\/\//i.test(u)) u = 'wss://' + u;
  return u;
}

const isUrl = (v: unknown): v is string => {
  if (typeof v !== 'string' || v.length > 300) return false;
  return /^wss?:\/\/[^\s/]+/i.test(normalizeServerUrl(v));
};

export function parseQr(text: string): ParsedQr {
  let d: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(text.trim());
    if (!parsed || typeof parsed !== 'object') return { kind: 'unknown' };
    d = parsed as Record<string, unknown>;
  } catch {
    return { kind: 'unknown' };
  }
  if (d.v !== 1) return { kind: 'unknown' };
  const hasUrl = isUrl(d.url) && isToken(d.token);
  if (hasUrl && isSignPk(d.signPk)) {
    return { kind: 'partner', v: 1, url: normalizeServerUrl(d.url as string), token: d.token as string, signPk: d.signPk };
  }
  if (hasUrl && d.signPk === undefined) return { kind: 'server', url: normalizeServerUrl(d.url as string), token: d.token as string };
  if (!('url' in d) && !('token' in d) && isSignPk(d.signPk)) return { kind: 'reply', v: 1, signPk: d.signPk };
  return { kind: 'unknown' };
}

/** Plain words for the server's refusal codes. */
export function registerError(code: string): string {
  switch (code) {
    case 'bad_token': return 'The server did not accept that setup code. Check it, or scan the code again.';
    case 'registration_closed': return 'This server is already paired with two phones. To start over, reset the pairing on the server.';
    case 'rate_limited': return 'Too many tries. Wait a minute and try again.';
    case 'timeout':
    case 'network': return 'Could not reach the server. Check the address and your internet connection.';
    default: return 'The server refused (' + code + ').';
  }
}

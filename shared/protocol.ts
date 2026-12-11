// Wire format between phone and server. Everything private is inside `blob`.

export type ClientMsg =
  | { t: 'register'; token: string; signPk: string }
  | { t: 'auth'; signPk: string; sig: string }
  | { t: 'send'; cid: string; blob: string; ephemeral?: boolean; urgent?: boolean } // urgent: wake the other phone now (a call)
  | { t: 'ack'; ids: number[] }
  | { t: 'push'; token: string; kind?: 'calculator' | 'notes' | 'chat'; bg?: boolean } // phone's notification address (no content ever goes through it). bg: the app collects messages itself when woken, so send a silent wake-up
  | { t: 'ice' } // ask for relay (TURN) addresses for a call
  | { t: 'ping' };

export type ServerMsg =
  | { t: 'hello'; nonce: string; registrationOpen: boolean }
  | { t: 'registered'; slot: number }
  | { t: 'ready'; peerSignPk: string | null; peerOnline: boolean }
  | { t: 'sent'; cid: string; id: number | null } // id null for ephemeral
  | { t: 'msg'; id: number; blob: string; ts: number }
  | { t: 'peer'; online: boolean; signPk: string | null }
  | { t: 'error'; code: string }
  | { t: 'ice'; servers: IceServer[] }
  | { t: 'pong' };

export interface IceServer { urls: string[]; username?: string; credential?: string }

/** What goes inside an encrypted blob. */
export type Envelope =
  | { k: 'msg'; id: string; ts: number; text: string; replyTo?: string; once?: boolean; ttl?: number }
  | { k: 'edit'; id: string; text: string }
  | { k: 'del'; id: string }
  | { k: 'react'; id: string; emoji: string | null }
  | { k: 'rcpt'; ids: string[]; state: 'delivered' | 'read' }
  | { k: 'typing'; on: boolean }
  | { k: 'hi' } // "thinking of you"
  | { k: 'img'; id: string; ts: number; data: string; thumb: string; w: number; h: number; once?: boolean; ttl?: number; replyTo?: string }
  | { k: 'aud'; id: string; ts: number; data: string; dur: number; ttl?: number; replyTo?: string } // voice note (data = base64 m4a)
  | { k: 'imp'; items: { id: string; ts: number; m: 0 | 1; text: string }[] } // imported chat history. m = 1: written by the sender of this envelope
  | { k: 'impimg'; id: string; ts: number; m: 0 | 1; text: string; data: string; thumb: string; w: number; h: number }
  | { k: 'since'; date: string } // the day you started, shared so both phones count the same days
  | { k: 'stk'; id: string; ts: number; sid: string; ttl?: number; replyTo?: string } // a sticker (just its id)
  | { k: 'album'; id: string; name: string; on: boolean } // a photo added to or removed from an album
  | { k: 'viewed'; id: string } // a view-once picture was opened
  | { k: 'pin'; id: string; on: boolean }
  | { k: 'call'; op: 'offer' | 'answer' | 'ice' | 'end' | 'busy'; cid: string; ts: number; sdp?: string; cand?: string; why?: 'declined' | 'missed' | 'hangup' | 'failed' } // a voice call
  | { k: 'snote'; id: string; title: string; body: string; ts: number; del?: boolean }; // shared notes

/** What the first phone shows as a QR code. */
export interface PairQr {
  v: 1;
  url: string; // wss://host
  token: string; // setup token
  signPk: string; // first phone's public key
}
/** What the second phone shows back. */
export interface PairReplyQr {
  v: 1;
  signPk: string;
}

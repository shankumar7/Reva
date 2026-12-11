import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import sodium from 'libsodium-wrappers';
import { makeCrypto } from '../../shared/crypto.js';
import type { ClientMsg, ServerMsg } from '../../shared/protocol.js';
import { Store } from './db.js';
import { latestBackup, makeBackup } from './backup.js';
import type { Fcm } from './fcm.js';

export interface Options {
  dbPath: string;
  setupToken: string;
  port?: number;
  host?: string;
  updatesDir?: string;
  backupDir?: string;
  backupKey?: string; // 64 hex characters
  fcm?: Fcm | null; // free push notifications, optional
  turnHost?: string; // address of the call relay (coturn), optional
  turnSecret?: string; // shared with coturn; makes the short-lived logins
  maxMsgBytes?: number;
  heartbeatMs?: number; // how often a silent connection is checked (default 25 s)
  wakeAfterMs?: number; // a message the partner's phone has not confirmed by then sends a wake-up (default 8 s)
}

interface Conn {
  ws: WebSocket;
  nonce: string;
  slot: number | null;
  signPk: string | null;
  ip: string;
  tokens: number; // rate limit bucket
  last: number;
  alive: boolean; // answered the last heartbeat
}

const RATE_PER_SEC = 20;
const BURST = 60;

export async function createServer(opts: Options) {
  await sodium.ready;
  const c = makeCrypto(sodium);
  const store = new Store(opts.dbPath);
  const maxBytes = opts.maxMsgBytes ?? 8 * 1024 * 1024;
  const conns = new Set<Conn>();
  const tokenBuf = Buffer.from(opts.setupToken);

  const badLogins = new Map<string, { n: number; until: number }>();
  const ipBlocked = (ip: string) => (badLogins.get(ip)?.until ?? 0) > Date.now();
  const noteBad = (ip: string) => {
    const e = badLogins.get(ip) ?? { n: 0, until: 0 };
    e.n += 1;
    if (e.n >= 5) {
      e.until = Date.now() + 15 * 60_000;
      e.n = 0;
    }
    badLogins.set(ip, e);
  };

  const send = (ws: WebSocket, m: ServerMsg) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m));
  };
  const other = (slot: number) => (slot === 1 ? 2 : 1);
  const online = (slot: number) => [...conns].find((x) => x.slot === slot);
  const peerPk = (slot: number) => store.devices().find((d) => d.slot === other(slot))?.signPk ?? null;

  function deliverPending(cn: Conn) {
    if (cn.slot == null) return;
    for (const m of store.pending(cn.slot)) send(cn.ws, { t: 'msg', id: m.id, blob: m.blob, ts: m.ts });
  }

  // at most one wake-up per 20 seconds, however many messages arrive
  const lastPush = new Map<number, number>();
  function wake(slot: number, urgent = false) {
    if (!opts.fcm) return;
    const p = store.getPush(slot);
    if (!p) return;
    // a visible notification at most every 20 s; a silent wake-up (the app collects and confirms by itself) every 3 s,
    // so a message sent just after the phone went back to sleep still gets collected
    const gap = p.kind.endsWith(':bg') ? 3_000 : 20_000;
    if (!urgent && Date.now() - (lastPush.get(slot) ?? 0) < gap) return;
    lastPush.set(slot, Date.now());
    void opts.fcm.send(p.token, urgent ? 'alarm' : p.kind).then((r) => {
      if (r === 'gone') store.setPush(slot, null, null);
    });
  }

  function announce(slot: number) {
    // tell the other phone this one went on/offline, and its key once known
    const peer = online(other(slot));
    if (peer) send(peer.ws, { t: 'peer', online: !!online(slot), signPk: store.devices().find((d) => d.slot === slot)?.signPk ?? null });
  }

  // A message handed to a connection the partner's phone no longer answers on (Android put the app to sleep and the
  // network dropped it without a word) would wait unseen. If it is not confirmed in a few seconds, wake the phone.
  const wakeTimers = new Set<ReturnType<typeof setTimeout>>();
  function wakeIfUnconfirmed(slot: number, id: number, urgent: boolean) {
    const tm = setTimeout(() => {
      wakeTimers.delete(tm);
      if (store.isPending(slot, id)) wake(slot, urgent);
    }, urgent ? Math.min(3000, opts.wakeAfterMs ?? 3000) : opts.wakeAfterMs ?? 8000);
    tm.unref?.();
    wakeTimers.add(tm);
  }

  // ---- HTTP: health, plus authenticated update files ----
  const updatesDir = opts.updatesDir;
  const httpServer = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    res.setHeader('Cache-Control', 'no-store');
    if (url.pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      return res.end('ok');
    }
    const isUpdate = url.pathname === '/update/latest.json' || url.pathname === '/update/app.apk';
    const isBackup = url.pathname === '/backup/latest.enc';
    if (isUpdate || isBackup) {
      // Only a registered device may ask: it signs the current minute.
      const pk = String(req.headers['x-device'] ?? '');
      const sig = String(req.headers['x-sig'] ?? '');
      const minute = String(req.headers['x-minute'] ?? '');
      const ip = String(req.socket.remoteAddress);
      const fresh = Math.abs(Date.now() / 60000 - Number(minute)) <= 2;
      const scope = isBackup ? 'backup|' : 'update|';
      if (ipBlocked(ip) || !fresh || !store.bySignPk(pk) || !c.verifyChallenge(pk, scope + minute, sig)) {
        noteBad(ip);
        res.writeHead(401);
        return res.end();
      }
      let file: string | null = null;
      if (isBackup) file = opts.backupDir ? latestBackup(opts.backupDir) : null;
      else if (updatesDir) file = path.join(updatesDir, url.pathname.endsWith('.json') ? 'latest.json' : 'app.apk');
      if (!file || !fs.existsSync(file)) {
        res.writeHead(404);
        return res.end();
      }
      res.writeHead(200, {
        'Content-Type': file.endsWith('.json') ? 'application/json' : 'application/octet-stream',
        'Content-Length': fs.statSync(file).size,
      });
      return fs.createReadStream(file).pipe(res);
    }
    res.writeHead(404);
    res.end();
  });

  const wss = new WebSocketServer({ server: httpServer, path: '/ws', maxPayload: maxBytes });

  wss.on('connection', (ws, req) => {
    const ip = String(req.socket.remoteAddress);
    if (ipBlocked(ip)) {
      ws.close(1008, 'blocked');
      return;
    }
    const cn: Conn = {
      ws, ip, slot: null, signPk: null, last: Date.now(), tokens: BURST, alive: true,
      nonce: c.b64(sodium.randombytes_buf(24)),
    };
    conns.add(cn);
    send(ws, { t: 'hello', nonce: cn.nonce, registrationOpen: store.registrationOpen() });

    ws.on('pong', () => { cn.alive = true; });
    ws.on('message', (raw) => {
      cn.alive = true;
      // rate limit
      const now = Date.now();
      cn.tokens = Math.min(BURST, cn.tokens + ((now - cn.last) / 1000) * RATE_PER_SEC);
      cn.last = now;
      if (cn.tokens < 1) return send(ws, { t: 'error', code: 'rate_limited' });
      cn.tokens -= 1;

      let m: ClientMsg;
      try {
        m = JSON.parse(raw.toString());
      } catch {
        return send(ws, { t: 'error', code: 'bad_json' });
      }

      if (m.t === 'ping') return send(ws, { t: 'pong' });

      if (m.t === 'register') {
        if (ipBlocked(cn.ip)) return ws.close(1008, 'blocked');
        const given = Buffer.from(String(m.token ?? ''));
        const okToken = given.length === tokenBuf.length && crypto.timingSafeEqual(given, tokenBuf);
        if (!okToken || typeof m.signPk !== 'string' || m.signPk.length > 100) {
          noteBad(cn.ip);
          return send(ws, { t: 'error', code: 'bad_token' });
        }
        // Re-registering the same key is fine (lost the reply); a new key needs an open slot.
        const existing = store.bySignPk(m.signPk);
        const slot = existing ? existing.slot : store.register(m.signPk);
        if (slot == null) return send(ws, { t: 'error', code: 'registration_closed' });
        return send(ws, { t: 'registered', slot });
      }

      if (m.t === 'auth') {
        if (ipBlocked(cn.ip)) return ws.close(1008, 'blocked');
        const dev = store.bySignPk(m.signPk);
        if (!dev || !c.verifyChallenge(m.signPk, cn.nonce, m.sig)) {
          noteBad(cn.ip);
          send(ws, { t: 'error', code: 'auth_failed' });
          return ws.close(1008, 'auth');
        }
        // a second connection from the same device replaces the first
        for (const o of conns) if (o !== cn && o.slot === dev.slot) o.ws.close(1000, 'replaced');
        cn.slot = dev.slot;
        cn.signPk = dev.signPk;
        send(ws, { t: 'ready', peerSignPk: peerPk(dev.slot), peerOnline: !!online(other(dev.slot)) });
        announce(dev.slot);
        deliverPending(cn);
        return;
      }

      if (cn.slot == null) return send(ws, { t: 'error', code: 'not_authed' });

      if (m.t === 'send') {
        if (typeof m.blob !== 'string' || typeof m.cid !== 'string' || m.cid.length > 64) {
          return send(ws, { t: 'error', code: 'bad_send' });
        }
        const to = other(cn.slot);
        if (!store.devices().some((d) => d.slot === to)) return send(ws, { t: 'error', code: 'no_peer' });
        if (m.ephemeral) {
          const peer = online(to);
          if (peer) send(peer.ws, { t: 'msg', id: 0, blob: m.blob, ts: Date.now() });
          return send(ws, { t: 'sent', cid: m.cid, id: null });
        }
        const id = store.enqueue(to, m.blob);
        send(ws, { t: 'sent', cid: m.cid, id });
        const peer = online(to);
        if (peer) {
          send(peer.ws, { t: 'msg', id, blob: m.blob, ts: Date.now() });
          wakeIfUnconfirmed(to, id, m.urgent === true);
        } else wake(to, m.urgent === true);
        return;
      }

      if (m.t === 'ice') {
        // short-lived relay login for a call (valid one hour, useless afterwards)
        const host = opts.turnHost, secret = opts.turnSecret;
        if (!host || !secret) return send(ws, { t: 'ice', servers: [] });
        const username = String(Math.floor(Date.now() / 1000) + 3600) + ':reva';
        const credential = crypto.createHmac('sha1', secret).update(username).digest('base64');
        return send(ws, { t: 'ice', servers: [{ urls: [`stun:${host}:3478`, `turn:${host}:3478?transport=udp`, `turn:${host}:3478?transport=tcp`], username, credential }] });
      }

      if (m.t === 'push') {
        if (m.token === '') {
          store.setPush(cn.slot, null, null); // the phone was wiped or switched notifications off: stop waking it
        } else if (typeof m.token === 'string' && m.token.length > 20 && m.token.length < 400) {
          const kind = m.kind === 'notes' ? 'notes' : m.kind === 'chat' ? 'chat' : 'calculator';
          store.setPush(cn.slot, m.token, m.bg === true ? kind + ':bg' : kind); // ':bg': this app collects messages itself when woken
        }
        return;
      }

      if (m.t === 'ack') {
        if (Array.isArray(m.ids)) store.ack(cn.slot, m.ids.filter((n) => Number.isInteger(n)).slice(0, 500));
        return;
      }
    });

    ws.on('close', () => {
      conns.delete(cn);
      if (cn.slot != null) announce(cn.slot);
    });
    ws.on('error', () => ws.terminate());
  });

  // Heartbeat: a phone that went quiet without closing (sleep, lost signal) is dropped, so its partner sees it as
  // offline and new messages wake it with a notification instead of going into a dead connection.
  const beat = setInterval(() => {
    for (const x of conns) {
      if (!x.alive) { x.ws.terminate(); continue; }
      x.alive = false;
      try { x.ws.ping(); } catch { /* closing */ }
    }
  }, opts.heartbeatMs ?? 25_000);
  beat.unref();

  const pruneTimer = setInterval(() => store.prune(), 6 * 3600_000);
  pruneTimer.unref();

  // one encrypted backup a day, plus one shortly after start-up
  let backupTimer: ReturnType<typeof setInterval> | null = null;
  if (opts.backupDir && opts.backupKey) {
    const run = () => {
      try {
        makeBackup(store, opts.backupDir!, opts.backupKey!);
      } catch (e) {
        console.error('backup failed:', (e as Error).message);
      }
    };
    setTimeout(run, 30_000).unref();
    backupTimer = setInterval(run, 24 * 3600_000);
    backupTimer.unref();
  }

  await new Promise<void>((r) => httpServer.listen(opts.port ?? 8080, opts.host ?? '0.0.0.0', r));
  const addr = httpServer.address();
  const port = typeof addr === 'object' && addr ? addr.port : opts.port ?? 8080;

  return {
    port,
    store,
    async close() {
      clearInterval(pruneTimer);
      clearInterval(beat);
      for (const tm of wakeTimers) clearTimeout(tm);
      if (backupTimer) clearInterval(backupTimer);
      for (const x of conns) x.ws.terminate();
      await new Promise((r) => wss.close(() => r(null)));
      await new Promise((r) => httpServer.close(() => r(null)));
      store.close();
    },
  };
}

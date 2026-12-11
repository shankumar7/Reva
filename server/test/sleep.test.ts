// A phone that goes quiet without closing its connection (Android put the app to sleep, the signal dropped).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { WebSocket as NodeWs } from 'ws';
import { Fcm } from '../src/fcm.js';
import { createServer, type Options } from '../src/server.js';
import { setup, until, wait, TOKEN, RevaClient, registerDevice, MemoryStore } from './helpers.js';

async function fakeGoogle() {
  const sends: string[] = [];
  const google = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (req.url === '/send') sends.push(body);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(req.url === '/token' ? JSON.stringify({ access_token: 'a', expires_in: 3600 }) : '{}');
    });
  });
  await new Promise<void>((r) => google.listen(0, '127.0.0.1', r));
  const port = (google.address() as any).port;
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sleep-'));
  const saFile = path.join(dir, 'fcm.json');
  fs.writeFileSync(saFile, JSON.stringify({ project_id: 'demo', client_email: 'x@demo.iam.gserviceaccount.com', token_uri: `http://127.0.0.1:${port}/token`, private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() }));
  return { sends, dir, fcm: new Fcm(saFile, { send: () => `http://127.0.0.1:${port}/send` }), close: () => google.close() };
}

async function pair(extra: Partial<Options>, dir: string) {
  const ctx = await setup();
  await ctx.srv.close();
  const srv = await createServer({ dbPath: path.join(dir, 'c.db'), setupToken: TOKEN, port: 0, host: '127.0.0.1', ...extra });
  const url = `ws://127.0.0.1:${srv.port}`;
  const c = ctx.c;
  const a = c.newIdentity(), b = c.newIdentity();
  await registerDevice(url, TOKEN, c.b64(a.signPk));
  await registerDevice(url, TOKEN, c.b64(b.signPk));
  const A = new RevaClient({ url, identity: a, crypto: c, peer: c.peerFromSignPk(b.signPk), store: new MemoryStore() });
  const got: string[] = [];
  const B = new RevaClient({ url, identity: b, crypto: c, peer: c.peerFromSignPk(a.signPk), store: new MemoryStore(), autoReconnect: false, WS: NodeWs as any,
    events: { onEnvelope: (e) => { if (e.k === 'msg') got.push(e.text); } } });
  return { srv, A, B, got };
}

/** Stop reading from B's connection: it neither answers heartbeats nor sees messages, but it is not closed. */
const frozen: any[] = [];
const freeze = (cl: RevaClient) => { const sock = (cl as any).ws._socket; sock.pause(); frozen.push(sock); };
const thaw = () => { for (const s of frozen.splice(0)) s.destroy(); };

test('sleep: a phone that stops answering is dropped, and its partner sees it go offline', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sleep-'));
  const { srv, A, B } = await pair({ heartbeatMs: 120 }, dir);
  A.connect(); B.connect();
  await until(() => A.status === 'online' && B.status === 'online');
  await until(() => A.peerOnline);
  freeze(B);
  await until(() => !A.peerOnline, 3000);
  thaw();
  A.disconnect(); B.disconnect();
  await srv.close();
});

test('sleep: a message the sleeping phone does not confirm wakes it with a notification, and arrives once it is back', async () => {
  const g = await fakeGoogle();
  const { srv, A, B, got } = await pair({ fcm: g.fcm, wakeAfterMs: 150, heartbeatMs: 60_000 }, g.dir);
  A.connect(); B.connect();
  await until(() => A.status === 'online' && B.status === 'online');
  B.setPush('z'.repeat(40), 'chat');
  await wait(100);
  freeze(B);
  A.send({ k: 'msg', id: '1', ts: 1, text: 'are you there?' }, 'c1');
  await until(() => g.sends.length === 1, 3000);
  assert.ok(!g.sends[0].includes('are you there'), 'no message content in the notification');
  // the phone wakes up and connects again: the message is waiting for it
  thaw();
  B.disconnect();
  B.connect();
  await until(() => got.includes('are you there?'));
  A.disconnect(); B.disconnect();
  await srv.close();
  g.close();
});

test('sleep: a phone that confirms in time is not woken', async () => {
  const g = await fakeGoogle();
  const { srv, A, B, got } = await pair({ fcm: g.fcm, wakeAfterMs: 300 }, g.dir);
  A.connect(); B.connect();
  await until(() => A.status === 'online' && B.status === 'online');
  B.setPush('z'.repeat(40), 'chat');
  await wait(100);
  A.send({ k: 'msg', id: '1', ts: 1, text: 'hello' }, 'c1');
  await until(() => got.includes('hello'));
  await wait(500);
  assert.equal(g.sends.length, 0);
  A.disconnect(); B.disconnect();
  await srv.close();
  g.close();
});

test('silent wake-up: a new app gets a data-only wake-up it can act on; a call still rings visibly', async () => {
  const g = await fakeGoogle();
  const { srv, A, B } = await pair({ fcm: g.fcm }, g.dir);
  A.connect(); B.connect();
  await until(() => A.status === 'online' && B.status === 'online');
  B.setPush('s'.repeat(40), 'calculator', true);
  await wait(100);
  B.disconnect();
  await until(() => !A.peerOnline);
  A.send({ k: 'msg', id: '1', ts: 1, text: 'secret words' }, 'c1');
  await until(() => g.sends.length === 1);
  const silent = JSON.parse(g.sends[0]).message;
  assert.equal(silent.notification, undefined, 'nothing shown by the system: the app shows it after collecting');
  assert.deepEqual(silent.data, { wake: '1', kind: 'calculator' });
  assert.ok(!g.sends[0].includes('secret'));
  // a second message 4 s later is not held back by the 20 s gap of visible notifications
  await wait(3100);
  A.send({ k: 'msg', id: '2', ts: 2, text: 'again' }, 'c2');
  await until(() => g.sends.length === 2);
  assert.ok(A.sendUrgent({ k: 'call', op: 'offer', cid: 'x', ts: Date.now(), sdp: 'v=0' }));
  await until(() => g.sends.length === 3);
  const call = JSON.parse(g.sends[2]).message;
  assert.equal(call.notification.title, 'Alarm');
  A.disconnect();
  await srv.close();
  g.close();
});

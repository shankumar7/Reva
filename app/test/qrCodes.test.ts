import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeServerUrl, parseQr, registerError } from '../src/core/qrCodes';

const KEY = 'A'.repeat(42) + 'g'; // 43 URL-safe base64 characters = 32 bytes

test('server, partner and reply codes are told apart', () => {
  assert.deepEqual(parseQr('{"v":1,"url":"wss://ourspace.duckdns.org","token":"abc123"}'),
    { kind: 'server', url: 'wss://ourspace.duckdns.org', token: 'abc123' });
  assert.deepEqual(parseQr(JSON.stringify({ v: 1, url: 'wss://x.duckdns.org', token: 't', signPk: KEY })),
    { kind: 'partner', v: 1, url: 'wss://x.duckdns.org', token: 't', signPk: KEY });
  assert.deepEqual(parseQr(JSON.stringify({ v: 1, signPk: KEY })), { kind: 'reply', v: 1, signPk: KEY });
});

test('anything else is unknown', () => {
  for (const s of ['', 'hello', '42', 'null', '{}', '{"v":2,"url":"wss://a","token":"t"}',
    JSON.stringify({ v: 1, signPk: 'short' }), JSON.stringify({ v: 1, url: 'wss://a', token: '', signPk: KEY }),
    JSON.stringify({ v: 1, url: 'wss://a', token: 't', signPk: 'bad key' })]) {
    assert.equal(parseQr(s).kind, 'unknown', s);
  }
});

test('typed server addresses become WebSocket addresses', () => {
  assert.equal(normalizeServerUrl(' ourspace.duckdns.org/ '), 'wss://ourspace.duckdns.org');
  assert.equal(normalizeServerUrl('https://ourspace.duckdns.org'), 'wss://ourspace.duckdns.org');
  assert.equal(normalizeServerUrl('http://192.168.1.5:8080'), 'ws://192.168.1.5:8080');
  assert.equal(normalizeServerUrl('wss://a.b'), 'wss://a.b');
});

test('server refusals are explained in plain words', () => {
  assert.match(registerError('registration_closed'), /already paired/);
  assert.match(registerError('bad_token'), /setup code/);
  assert.match(registerError('network'), /reach the server/);
});

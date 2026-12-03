// Pairing two phones through the server.
//
// 1. Phone 1 scans the server's code, registers its key with the setup token and shows
//    a code with the server address, the token and its own public key.
// 2. Phone 2 scans that, registers its own key with the same token (the server then closes
//    registration: two phones, never a third) and shows its public key back.
// 3. Phone 1 scans the reply. Each phone now knows the other's key, so messages are
//    encrypted end to end and the server only ever sees sealed blobs.
import { registerDevice } from '../../../shared/client';
import type { PairQr, PairReplyQr } from '../../../shared/protocol';
import { getCrypto } from './sodium';
import { Vault } from './storage';
import { isSignPk, normalizeServerUrl, registerError } from './qrCodes';

export { parseQr } from './qrCodes';

type Result<Q> = { ok: true; qr: Q } | { ok: false; error: string };

/** This phone's identity. A phone that pairs again (server was reset) keeps its key. */
async function myIdentity() {
  const c = await getCrypto();
  const seed = await Vault.seed(true);
  if (!seed) throw new Error('Could not create the device key.');
  return { c, me: c.identityFromSeed(seed) };
}

/** Phone 1: register with the server and make the code for the partner to scan. */
export async function startAsFirst(url: string, token: string): Promise<Result<PairQr>> {
  const serverUrl = normalizeServerUrl(url);
  token = token.trim();
  const { c, me } = await myIdentity();
  const signPk = c.b64(me.signPk);
  const r = await registerDevice(serverUrl, token, signPk);
  if (!r.ok) return { ok: false, error: registerError(r.code) };
  // The token is kept until the partner's reply arrives, so the code can be shown again.
  await Vault.savePairing({ serverUrl, token, peerSignPk: null, registered: true });
  return { ok: true, qr: { v: 1, url: serverUrl, token, signPk } };
}

/** Phone 1: the partner's reply code arrived. Pairing is complete. */
export async function finishAsFirst(peerSignPk: string): Promise<void> {
  if (!isSignPk(peerSignPk)) throw new Error('That code does not hold a valid key.');
  const p = await Vault.pairing();
  if (!p) throw new Error('Start again: this phone is not registered with the server yet.');
  const { c, me } = await myIdentity();
  if (peerSignPk === c.b64(me.signPk)) throw new Error('That is this phone\'s own code. Scan the code on your partner\'s phone.');
  await Vault.savePairing({ ...p, token: '', peerSignPk, registered: true });
}

/** Phone 2: register with the server named in the partner's code and make the reply code. */
export async function joinAsSecond(p: PairQr): Promise<Result<PairReplyQr>> {
  if (!isSignPk(p.signPk)) return { ok: false, error: 'That code does not hold a valid key.' };
  const serverUrl = normalizeServerUrl(p.url);
  const { c, me } = await myIdentity();
  const signPk = c.b64(me.signPk);
  if (p.signPk === signPk) return { ok: false, error: 'That is this phone\'s own code.' };
  const r = await registerDevice(serverUrl, p.token, signPk);
  if (!r.ok) return { ok: false, error: registerError(r.code) };
  await Vault.savePairing({ serverUrl, token: '', peerSignPk: p.signPk, registered: true });
  return { ok: true, qr: { v: 1, signPk } };
}

/** The number both partners compare in Settings, or null before pairing is complete. */
export async function safetyNumber(): Promise<string | null> {
  const p = await Vault.pairing();
  const seed = await Vault.seed(false);
  if (!p?.peerSignPk || !seed) return null;
  const c = await getCrypto();
  return c.safetyNumber(c.identityFromSeed(seed).signPk, c.unb64(p.peerSignPk));
}

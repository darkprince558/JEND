// The separate WebRTC hook isn't mounted by the embedded QR page. Exercise
// initialization only, without loading React, the AWS SDK, or a real ICE agent.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

const hook = new URL('../../web/src/useWebRTC.ts', import.meta.url);
const fixtures = new Map([
  ['react', `
    export const useRef = current => ({ current });
    export const useCallback = fn => fn;
    export const useState = initial => [initial, () => {}];
  `],
  ['./useSignaling', `
    export const API_ENDPOINT = 'https://fixture.invalid';
    export const useSignaling = () => ({ clientId: 'receiver' });
  `],
]);
const loader = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL !== hook.href) return next(specifier, context);
    assert.ok(fixtures.has(specifier), `unexpected dependency: ${specifier}`);
    return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(fixtures.get(specifier)) };
  },
});
const { useWebRTC } = await import(hook);
loader.deregister();

test('TURN failure, recovery and denial never reuse stale relay credentials', async t => {
  const uris = ['turn:relay.invalid:3478?transport=udp', 'turns:relay.invalid:5349?transport=tcp'];
  const creds = { uris, username: 'fixture', password: 'fixture-only' };
  const responses = [
    new Error('unreachable'),
    Response.json(creds),
    Response.json(creds, { status: 403 }),
    Response.json({ uris, username: 'missing-password' }),
    new Response('invalid JSON'),
  ];
  const warn = t.mock.method(console, 'warn', () => {});
  const log = t.mock.method(console, 'log', () => {});
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    const response = responses.shift();
    if (response instanceof Error) throw response;
    return response;
  });
  const configs = [];
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'RTCPeerConnection');
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'RTCPeerConnection', previous);
    else delete globalThis.RTCPeerConnection;
  });
  globalThis.RTCPeerConnection = class {
    constructor(config) { configs.push(config); }
  };

  const receiver = useWebRTC('fixture', false);
  const stun = [{ urls: 'stun:stun.l.google.com:19302' }];
  const relay = uris.map(urls => ({ urls, username: creds.username, credential: creds.password }));
  const expected = [stun, [...stun, ...relay], stun, stun, stun];
  for (const iceServers of expected) {
    await receiver.initWebRTC();
    assert.equal(configs.length, 1);
    const config = configs.pop();
    assert.deepEqual(config.iceServers, iceServers);
    assert.notEqual(config.iceTransportPolicy, 'relay', 'direct candidates must remain eligible');
  }
  for (const call of [...warn.mock.calls, ...log.mock.calls]) {
    assert.ok(!JSON.stringify(call.arguments).includes(creds.password), 'TURN secret logged');
  }
  assert.deepEqual(fetch.mock.calls.map(call => call.arguments[0]),
    expected.map(() => 'https://fixture.invalid/turn-auth'));
});

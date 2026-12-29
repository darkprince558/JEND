import assert from 'node:assert/strict';
import { test } from 'node:test';
import {iceConfiguration} from '../../web/src/lib/webrtc.ts';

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
  const stun = [{ urls: 'stun:stun.l.google.com:19302' }];
  const relay = uris.map(urls => ({ urls, username: creds.username, credential: creds.password }));
  const expected = [stun, [...stun, ...relay], stun, stun, stun];
  for (const iceServers of expected) {
    const config = await iceConfiguration('https://fixture.invalid/turn-auth');
    assert.deepEqual(config.iceServers, iceServers);
    assert.notEqual(config.iceTransportPolicy, 'relay', 'direct candidates must remain eligible');
  }
  for (const call of [...warn.mock.calls, ...log.mock.calls]) {
    assert.ok(!JSON.stringify(call.arguments).includes(creds.password), 'TURN secret logged');
  }
  assert.deepEqual(fetch.mock.calls.map(call => call.arguments[0]),
    expected.map(() => 'https://fixture.invalid/turn-auth'));
});

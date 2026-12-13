import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { TokenVerifier } from 'livekit-server-sdk';
import { createApp } from '../server/app.js';
import { readConfig } from '../server/config.js';
import { MAX_AUDIO, MAX_TRANSCRIPT, ServiceError } from '../server/deepseek.js';
import { listen, notes, wavFixture } from './helpers/http.js';

const config = readConfig({});

async function start(t, overrides = {}, deepseek) {
  const app = createApp({ ...config, ...overrides }, deepseek ? { deepseek } : {});
  const server = createServer(app);
  const base = await listen(server);
  t.after(() => server.close());
  function http(path, { body, type = 'application/json', owner } = {}) {
    return fetch(base + '/api' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? {} : {
        'Content-Type': type,
        ...(owner ? { Authorization: 'Bearer ' + owner } : {}),
      },
      body: body === undefined || typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body),
    });
  }
  async function create(createKey) {
    const response = await http('/rooms', { body: { createKey } });
    assert.equal(response.status, 201);
    return response.json();
  }
  return { http, create };
}

test('configuration protects secrets and requires strong network settings', () => {
  assert.equal(config.port, 3000);
  assert.throws(() => readConfig({ PORT: '65536' }), /PORT/);
  assert.throws(() => readConfig({ PORT: '1.2' }), /PORT/);
  assert.throws(() => readConfig({ PORT: '-1' }), /PORT/);
  assert.throws(() => readConfig({ LIVEKIT_URL: 'https://example.com' }), /LIVEKIT_URL/);
  assert.throws(() => readConfig({ LIVEKIT_URL: 'wss://user:pass@example.com' }), /LIVEKIT_URL/);
  assert.throws(() => readConfig({ HOST: '0.0.0.0' }), /сетевого/);
  assert.throws(() => readConfig({ NODE_ENV: 'production' }), /сетевого/);
  const network = {
    HOST: '0.0.0.0', PORT: '4000', LIVEKIT_URL: 'wss://rtc.example.com',
    LIVEKIT_API_KEY: 'custom-key', LIVEKIT_API_SECRET: 's'.repeat(32), ROOM_CREATE_KEY: 'k'.repeat(24),
    DEEPSEEK_API_KEY: 'private', DEEPSEEK_MODEL: 'deepseek-v4-pro',
  };
  assert.deepEqual(readConfig(network), {
    host: network.HOST, port: 4000, livekitUrl: network.LIVEKIT_URL, livekitKey: network.LIVEKIT_API_KEY,
    livekitSecret: network.LIVEKIT_API_SECRET, createKey: network.ROOM_CREATE_KEY, deepseekKey: 'private',
    deepseekModel: 'deepseek-v4-pro',
  });
  assert.throws(() => readConfig({ ...network, LIVEKIT_URL: 'ws://rtc.example.com' }), /сетевого/);
  assert.throws(() => readConfig({ ...network, ROOM_CREATE_KEY: 'short' }), /сетевого/);
  assert.throws(() => readConfig({ ...network, LIVEKIT_API_SECRET: 'short' }), /сетевого/);
});

test('health and public config expose only the intended data', async t => {
  const { http } = await start(t, { createKey: 'organizer', deepseekKey: 'private' });
  assert.deepEqual(await (await http('/health')).json(), { ok: true });
  const result = await http('/config');
  assert.equal(result.headers.get('Cache-Control'), 'no-store');
  assert.equal(result.headers.get('Referrer-Policy'), 'no-referrer');
  assert.deepEqual(await result.json(), { createKeyRequired: true, aiEnabled: true });
  assert.equal((await http('/missing')).status, 404);
});

test('built files and direct invitation navigation share the application shell', async t => {
  const assets = await mkdtemp(join(tmpdir(), 'mrlocal-static-'));
  t.after(() => rm(assets, { recursive: true, force: true }));
  await writeFile(join(assets, 'index.html'), '<title>Встреча</title>');
  const server = createServer(createApp(config, { assets }));
  const base = await listen(server);
  t.after(() => server.close());
  for (const path of ['/', '/r/signed-room']) {
    const response = await fetch(base + path);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('Content-Type'), /^text\/html/);
    assert.equal(await response.text(), '<title>Встреча</title>');
  }
  assert.equal((await fetch(base + '/missing.js')).status, 404);
});

test('room signatures, separate organizer key and LiveKit grants', async t => {
  const { http, create } = await start(t, { createKey: 'organizer' });
  assert.equal((await http('/rooms', { body: {} })).status, 403);
  assert.equal((await http('/rooms', { body: { createKey: 'other' } })).status, 403);
  assert.equal((await http('/rooms', { body: { createKey: 'organizeR' } })).status, 403);
  const { room, owner } = await create('organizer');
  assert.ok(!room.includes(owner));
  const other = await create('organizer');
  assert.notEqual(room, other.room);
  const [id] = room.split('~');
  const join = name => http('/rooms/' + room + '/join', { body: { name } });
  const first = await join('  Иван ');
  const second = await join('Иван');
  assert.equal(first.status, 200);
  const verifier = new TokenVerifier(config.livekitKey, config.livekitSecret);
  const creds = await first.json();
  assert.equal(creds.url, config.livekitUrl);
  const token = await verifier.verify(creds.token);
  const secondToken = await verifier.verify((await second.json()).token);
  assert.notEqual(token.sub, secondToken.sub);
  assert.equal(token.name, 'Иван');
  assert.ok(token.exp - Math.floor(Date.now() / 1000) <= 300);
  assert.deepEqual(token.video, { room: id, roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: false });
  for (const name of ['', 'a'.repeat(61), 'A\u0000Z', 42]) assert.equal((await join(name)).status, 422);
  assert.equal((await http('/rooms/garbage/join', { body: { name: 'Иван' } })).status, 404);
  assert.equal((await http('/rooms/' + id + '~' + 'x'.repeat(43) + '/join', { body: { name: 'Иван' } })).status, 404);

  const summarize = token => http('/rooms/' + room + '/summary', { body: { transcript: 'Встреча' }, owner: token });
  assert.equal((await summarize()).status, 403);
  assert.equal((await summarize(other.owner)).status, 403);
  assert.equal((await summarize(owner)).status, 503);
});

test('AI routes validate inputs, return results and release the lock after failure', async t => {
  let summaryInput;
  let release;
  let ready;
  const entered = new Promise(resolve => { ready = resolve; });
  const pending = new Promise(resolve => { release = resolve; });
  const { http, create } = await start(t, {}, {
    enabled: true,
    async summarize(text) {
      summaryInput = text;
      if (text === 'bad') throw new ServiceError(502, 'Нет ответа');
      if (text === 'wait') {
        ready();
        await pending;
      }
      return notes;
    },
    async transcribe(audio) {
      assert.deepEqual(audio, wavFixture());
      return 'Договорились выпустить обновление.';
    },
  });
  const { room, owner } = await create();
  const base = '/rooms/' + room;
  const send = transcript => http(base + '/summary', { body: { transcript }, owner });
  const upload = (body, options) => http(base + '/transcribe', { body, type: 'application/octet-stream', owner, ...options });
  assert.equal((await send('    ')).status, 422);
  assert.equal((await send(null)).status, 422);
  assert.equal((await send('ж'.repeat(MAX_TRANSCRIPT + 1))).status, 422);
  assert.equal((await send('x'.repeat(135_000))).status, 413);
  assert.equal((await send('bad')).status, 502);
  assert.equal((await upload(wavFixture(), { owner: '' })).status, 403);
  assert.equal((await upload(Buffer.alloc(0))).status, 422);
  assert.equal((await upload(Buffer.alloc(MAX_AUDIO + 1))).status, 413);
  assert.equal((await upload(wavFixture(), { type: 'audio/wav' })).status, 415);
  assert.deepEqual(await (await upload(wavFixture())).json(), { transcript: 'Договорились выпустить обновление.' });
  assert.equal((await http(base + '/summary', { body: '{broken', owner })).status, 400);
  const first = send('wait');
  await entered;
  try {
    assert.equal((await upload(wavFixture())).status, 429);
  } finally {
    release();
  }
  assert.equal((await first).status, 200);
  assert.deepEqual(await (await send('  Итоги  ')).json(), { summary: notes });
  assert.equal(summaryInput, 'Итоги');
});

test('unexpected errors return a generic message', async t => {
  const { http, create } = await start(t, {}, {
    enabled: true,
    async summarize() { throw new Error('private upstream body'); },
  });
  const { room, owner } = await create();
  const response = await http('/rooms/' + room + '/summary', { body: { transcript: 'Текст' }, owner });
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: 'Ошибка сервера.' });
});

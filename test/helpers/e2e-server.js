import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { createApp } from '../../server/app.js';
import { readConfig } from '../../server/config.js';
import { createDeepSeek } from '../../server/deepseek.js';
import { completion, listen, notes } from './http.js';

const key = 'e2e-provider-key';
const provider = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const bytes = Buffer.concat(chunks);
  if (req.headers.authorization !== 'Bearer ' + key) return res.writeHead(401).end();
  if (req.url === '/v1/tools/asr' && bytes.includes('RIFF')) {
    return res.end(JSON.stringify({ text: 'Анна подготовит выпуск обновления к пятнице.' }));
  }
  if (req.url === '/chat/completions') {
    const { messages } = JSON.parse(bytes.toString());
    if (messages[1].content === 'Проверка сбоя') return res.writeHead(503).end();
    return res.end(JSON.stringify(completion(notes)));
  }
  res.writeHead(404).end();
});
const baseUrl = await listen(provider);
const config = readConfig({
  LIVEKIT_URL: 'ws://127.0.0.1:17880',
  LIVEKIT_API_KEY: 'mrlocaltest',
  LIVEKIT_API_SECRET: 'mrlocal-test-secret-for-loopback-only',
  ROOM_CREATE_KEY: 'test-organizer-key',
});
const assets = fileURLToPath(new URL('../../dist/', import.meta.url));
createApp(config, { assets, deepseek: createDeepSeek({ key, model: config.deepseekModel, baseUrl }) })
  .listen(3300, '127.0.0.1', () => console.log('E2E app is ready'));

import { once } from 'node:events';

export async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}

export function completion(payload, reason = 'stop') {
  return { choices: [{ finish_reason: reason, message: { content: JSON.stringify(payload) } }] };
}

export const notes = {
  overview: 'Команда согласовала выпуск обновления.',
  decisions: ['Выпустить обновление'],
  actions: ['Анна — подготовить выпуск к пятнице'],
  questions: [],
};

export function wavFixture() {
  const size = 16000 * 2;
  const bytes = Buffer.alloc(44 + size);
  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(36 + size, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(16000, 24);
  bytes.writeUInt32LE(32000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(size, 40);
  return bytes;
}

import { readFile } from 'node:fs/promises';
import { readConfig } from '../server/config.js';
import { createDeepSeek, MAX_AUDIO } from '../server/deepseek.js';

const { deepseekKey, deepseekModel } = readConfig();
const client = createDeepSeek({ key: deepseekKey, model: deepseekModel });

try {
  if (!client.enabled) throw new Error('В окружении или .env отсутствует DEEPSEEK_API_KEY.');
  const sample = 'Организатор: это тест. Решили выпустить обновление. Анна подготовит выпуск к пятнице.';
  await client.summarize(sample);
  console.log('DeepSeek Chat: получен валидный структурированный протокол.');
  if (process.argv[2]) {
    const bytes = await readFile(process.argv[2]);
    if (bytes.length > MAX_AUDIO) throw new Error('Максимальный размер файла — 8 МиБ.');
    await client.transcribe(bytes);
    console.log('DeepSeek ASR: получена непустая расшифровка.');
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

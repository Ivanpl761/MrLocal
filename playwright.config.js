import { createHash, X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig } from '@playwright/test';

const livekit = process.env.LIVEKIT_BIN || 'livekit-server';
const lanUrl = process.env.MRLOCAL_TEST_LAN_URL;
const lanDir = process.env.MRLOCAL_TEST_LAN_DIR;
const browserArgs = ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'];

if (lanUrl) {
  if (!lanDir) throw new Error('Укажите MRLOCAL_TEST_LAN_DIR — папку запущенной Wi-Fi-сессии.');
  const certificate = new X509Certificate(readFileSync(join(lanDir, 'site.cer')));
  const publicKey = certificate.publicKey.export({ type: 'spki', format: 'der' });
  const pin = createHash('sha256').update(publicKey).digest('base64');
  browserArgs.push('--ignore-certificate-errors-spki-list=' + pin);
}

export default defineConfig({
  testDir: './test/e2e',
  grep: lanUrl ? /two isolated users/ : undefined,
  fullyParallel: false,
  workers: 1,
  timeout: 45_000,
  use: {
    baseURL: lanUrl || 'http://127.0.0.1:3300',
    channel: process.env.PLAYWRIGHT_CHROME_CHANNEL || undefined,
    launchOptions: { args: browserArgs },
    trace: 'retain-on-failure',
  },
  webServer: lanUrl ? [] : [
    { command: `"${livekit}" --config test/helpers/livekit.yaml`, url: 'http://127.0.0.1:17880', timeout: 15_000 },
    { command: 'node test/helpers/e2e-server.js', url: 'http://127.0.0.1:3300/api/health', timeout: 15_000 },
  ],
});

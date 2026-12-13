import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { preview } from 'vite';
import { createApp } from '../server/app.js';
import { readConfig } from '../server/config.js';
import { lanAddress } from './lan-config.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const privateDir = join(root, '.mrlocal-lan');
const httpsPort = 3443;
const signalPort = 18880;
const tcpPort = 18881;
const udpPort = 18882;

function openssl(directory, args) {
  execFileSync('openssl', args, { cwd: directory, stdio: 'pipe' });
}

async function makeCertificates(directory, address) {
  const signingDir = await mkdtemp(join(directory, 'signing-'));
  try {
    const caKey = join(signingDir, 'ca.key');
    const caPem = join(signingDir, 'ca.pem');
    const csr = join(signingDir, 'site.csr');
    const extensions = join(signingDir, 'site.ext');
    await writeFile(extensions, 'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:' + address + '\n');
    openssl(directory, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '2',
      '-subj', '/CN=MrLocal Wi-Fi Test', '-addext', 'basicConstraints=critical,CA:TRUE,pathlen:0',
      '-addext', 'keyUsage=critical,keyCertSign,cRLSign', '-keyout', caKey, '-out', caPem]);
    openssl(directory, ['req', '-new', '-newkey', 'rsa:2048', '-nodes', '-sha256',
      '-subj', '/CN=' + address, '-keyout', 'site.key', '-out', csr]);
    openssl(directory, ['x509', '-req', '-in', csr, '-CA', caPem, '-CAkey', caKey,
      '-CAserial', join(signingDir, 'serial'), '-CAcreateserial', '-days', '2', '-sha256', '-extfile', extensions, '-out', 'site.cer']);
    openssl(directory, ['x509', '-in', caPem, '-outform', 'DER', '-out', 'mr-local-test-ca.cer']);
  } finally {
    await rm(signingDir, { recursive: true, force: true });
  }
}

async function waitForLiveKit(child, target) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) break;
    try {
      if ((await fetch(target, { signal: AbortSignal.timeout(350) })).ok) return;
    } catch {
      // The signal port is not ready yet.
    }
    await setTimeout(150);
  }
  throw new Error('LiveKit не запустился. Проверьте имя команды и доступность портов ' + [signalPort, tcpPort, udpPort].join(', ') + '.');
}

async function start() {
  const address = lanAddress(process.argv[2]);
  const url = 'https://' + address + ':' + httpsPort;
  const config = readConfig({
    NODE_ENV: 'production',
    LIVEKIT_URL: 'wss://' + address + ':' + httpsPort,
    LIVEKIT_API_KEY: 'lan' + randomBytes(8).toString('hex'),
    LIVEKIT_API_SECRET: randomBytes(32).toString('hex'),
    ROOM_CREATE_KEY: randomBytes(18).toString('hex'),
  });
  const assets = join(root, 'dist');
  await access(join(assets, 'index.html')).catch(() => { throw new Error('Сначала соберите сайт командой pnpm build.'); });

  process.umask(0o077);
  await mkdir(privateDir, { recursive: true });
  const directory = await mkdtemp(join(privateDir, 'session-'));
  await makeCertificates(directory, address);
  const livekitConfig = join(directory, 'livekit.yaml');
  await writeFile(livekitConfig, `port: ${signalPort}
bind_addresses: [127.0.0.1]
rtc:
  tcp_port: ${tcpPort}
  udp_port: ${udpPort}
  use_external_ip: false
keys:
  ${config.livekitKey}: ${config.livekitSecret}
logging:
  level: warn
`);
  await writeFile(join(directory, 'organizer-key.txt'), config.createKey + '\n');

  const livekit = spawn(process.env.LIVEKIT_BIN || 'livekit-server',
    ['--config', livekitConfig, '--node-ip', address], { stdio: ['ignore', 'inherit', 'inherit'] });
  const cleanup = () => livekit.kill();
  process.once('exit', cleanup);
  function exitOnInterrupt() { process.exit(130); }
  process.once('SIGINT', exitOnInterrupt);
  const failed = once(livekit, 'exit').then(() => { throw new Error('Сервер LiveKit остановился.'); });
  const target = 'http://127.0.0.1:' + signalPort;
  try {
    await Promise.race([waitForLiveKit(livekit, target), failed]);
    const api = createApp(config, { assets }).listen(0, '127.0.0.1');
    try {
      await once(api, 'listening');
      const site = await preview({
        root,
        configFile: false,
        preview: {
          host: address,
          port: httpsPort,
          strictPort: true,
          cors: false,
          headers: { 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY' },
          https: { key: await readFile(join(directory, 'site.key')), cert: await readFile(join(directory, 'site.cer')) },
          proxy: {
            '^/api(?:/|$)': 'http://127.0.0.1:' + api.address().port,
            '^/rtc(?:/|$)': { target, ws: true },
          },
        },
      });
      console.log('MrLocal в локальной сети: ' + url);
      console.log('Ключ организатора: ' + join(directory, 'organizer-key.txt'));
      console.log('Сертификат для устройств: ' + join(directory, 'mr-local-test-ca.cer'));
      try {
        await failed;
      } finally {
        await site.close();
      }
    } finally {
      api.close();
    }
  } finally {
    cleanup();
    process.off('exit', cleanup);
    process.off('SIGINT', exitOnInterrupt);
  }
}

start().catch(error => {
  console.error(error.code === 'ENOENT' ? 'Команда не найдена: ' + (error.path || 'openssl / livekit-server') : error.message);
  process.exitCode = 1;
});

import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { readConfig } from './config.js';

const config = readConfig();
const assets = fileURLToPath(new URL('../dist/', import.meta.url));
createApp(config, { assets }).listen(config.port, config.host, () => {
  console.log('MrLocal слушает порт ' + config.port);
});

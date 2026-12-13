import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isLanAddress, lanAddress } from '../scripts/lan-config.js';

test('Wi-Fi mode accepts only private IPv4 addresses on this computer', () => {
  for (const address of ['10.0.0.2', '172.16.0.2', '172.31.0.3', '192.168.0.2']) assert.ok(isLanAddress(address));
  for (const address of ['127.0.0.1', '172.32.0.2', '8.8.8.8', '198.18.0.1', '::1', '192.168.0.256']) assert.ok(!isLanAddress(address));
  const wiFi = { en0: [{ address: '192.168.0.2', internal: false }], lo0: [{ address: '127.0.0.1', internal: true }] };
  assert.equal(lanAddress(undefined, wiFi), '192.168.0.2');
  assert.throws(() => lanAddress('192.168.0.3', wiFi), /192\.168\.0\.2/);
  const two = { ...wiFi, en1: [{ address: '10.1.0.2', internal: false }] };
  assert.throws(() => lanAddress(undefined, two), /Доступные адреса/);
  assert.equal(lanAddress('10.1.0.2', two), '10.1.0.2');
});

import { isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';

export function isLanAddress(address) {
  if (!isIPv4(address)) return false;
  const [first, second] = address.split('.').map(Number);
  return first === 10 || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168);
}

export function lanAddress(requested, interfaces = networkInterfaces()) {
  const addresses = [...new Set(Object.values(interfaces).flat()
    .filter(entry => !entry.internal && isLanAddress(entry.address))
    .map(entry => entry.address))];
  if (requested && addresses.includes(requested)) return requested;
  if (!requested && addresses.length === 1) return addresses[0];
  const available = addresses.length ? ' Доступные адреса: ' + addresses.join(', ') : '';
  throw new Error('Укажите в команде частный IPv4-адрес этого компьютера.' + available);
}

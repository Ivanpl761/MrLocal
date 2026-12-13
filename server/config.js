export function readConfig(env = process.env) {
  const host = env.HOST || '127.0.0.1';
  const port = Number(env.PORT || 3000);
  const livekitUrl = env.LIVEKIT_URL || 'ws://127.0.0.1:7880';
  const livekitKey = env.LIVEKIT_API_KEY || 'devkey';
  const livekitSecret = env.LIVEKIT_API_SECRET || 'secret';
  const createKey = env.ROOM_CREATE_KEY || '';

  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Некорректный PORT.');
  const rtc = new URL(livekitUrl);
  if (!['ws:', 'wss:'].includes(rtc.protocol) || rtc.username || rtc.password) {
    throw new Error('LIVEKIT_URL должен быть адресом ws:// или wss:// без учётных данных.');
  }
  if (!['127.0.0.1', '::1', 'localhost'].includes(host) || env.NODE_ENV === 'production') {
    if (livekitKey === 'devkey' || livekitSecret.length < 32 || createKey.length < 24 || rtc.protocol !== 'wss:') {
      throw new Error('Для сетевого доступа задайте WSS, отдельный ключ LiveKit, секрет LiveKit от 32 символов и ROOM_CREATE_KEY от 24 символов.');
    }
  }

  return { host, port, livekitUrl, livekitKey, livekitSecret, createKey,
    deepseekKey: env.DEEPSEEK_API_KEY || '', deepseekModel: env.DEEPSEEK_MODEL || 'deepseek-flash' };
}

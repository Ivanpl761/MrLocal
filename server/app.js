import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import express from 'express';
import { AccessToken } from 'livekit-server-sdk';
import { createDeepSeek, MAX_AUDIO, MAX_TRANSCRIPT, ServiceError } from './deepseek.js';

const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const roomPattern = new RegExp('^(' + uuid + ')~([A-Za-z0-9_-]{43})$');

function sameSecret(input, expected) {
  if (typeof input !== 'string') return false;
  const submitted = Buffer.from(input);
  const target = Buffer.from(expected);
  return submitted.length === target.length && timingSafeEqual(submitted, target);
}

export function createApp(config, {
  deepseek = createDeepSeek({ key: config.deepseekKey, model: config.deepseekModel }),
  assets = null,
} = {}) {
  const app = express();
  const api = express.Router();
  const pendingAi = new Set();
  const json = express.json({ limit: '128kb' });

  function sign(purpose, id) {
    return createHmac('sha256', config.livekitSecret).update('mrlocal/' + purpose + '/' + id).digest('base64url');
  }

  function requireRoom(req, res, next) {
    const match = roomPattern.exec(req.params.room);
    if (!match || !sameSecret(match[2], sign('invite', match[1]))) {
      throw new ServiceError(404, 'Ссылка на встречу недействительна.');
    }
    req.roomId = match[1];
    next();
  }

  function requireOwner(req, res, next) {
    if (!sameSecret(req.get('Authorization'), 'Bearer ' + sign('owner', req.roomId))) {
      throw new ServiceError(403, 'Эта операция доступна организатору встречи.');
    }
    next();
  }

  async function runAi(room, work) {
    if (pendingAi.has(room) || pendingAi.size >= 4) {
      throw new ServiceError(429, 'Обработка уже выполняется. Повторите попытку чуть позже.');
    }
    pendingAi.add(room);
    try {
      return await work();
    } finally {
      pendingAi.delete(room);
    }
  }

  function requireType(type) {
    return (req, res, next) => {
      if (!req.is(type)) throw new ServiceError(415, 'Неподдерживаемый тип данных.');
      next();
    };
  }

  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set({ 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY' });
    next();
  });
  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  api.get('/health', (req, res) => res.json({ ok: true }));
  api.get('/config', (req, res) => res.json({ createKeyRequired: Boolean(config.createKey), aiEnabled: deepseek.enabled }));
  api.post('/rooms', requireType('application/json'), json, (req, res) => {
    if (config.createKey && !sameSecret(req.body?.createKey, config.createKey)) {
      throw new ServiceError(403, 'Проверьте ключ создания встречи.');
    }
    const roomId = randomUUID();
    res.status(201).json({ room: roomId + '~' + sign('invite', roomId), owner: sign('owner', roomId) });
  });

  api.post('/rooms/:room/join', requireRoom, requireType('application/json'), json, async (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (!name || name.length > 60 || /[\p{Cc}]/u.test(name)) throw new ServiceError(422, 'Введите имя длиной от 1 до 60 символов.');
    const token = new AccessToken(config.livekitKey, config.livekitSecret, {
      identity: randomUUID(), name, ttl: '5m',
    });
    token.addGrant({ room: req.roomId, roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: false });
    res.json({ token: await token.toJwt(), url: config.livekitUrl });
  });

  api.post('/rooms/:room/transcribe', requireRoom, requireOwner, requireType('application/octet-stream'),
    express.raw({ type: 'application/octet-stream', limit: MAX_AUDIO }), async (req, res) => {
      if (!Buffer.isBuffer(req.body) || !req.body.length) throw new ServiceError(422, 'Аудиофайл пуст.');
      const transcript = await runAi(req.roomId, () => deepseek.transcribe(req.body));
      res.json({ transcript });
    });

  api.post('/rooms/:room/summary', requireRoom, requireOwner, requireType('application/json'), json, async (req, res) => {
    const transcript = typeof req.body?.transcript === 'string' ? req.body.transcript.trim() : '';
    if (!transcript || transcript.length > MAX_TRANSCRIPT) {
      throw new ServiceError(422, 'Введите текст встречи длиной до 20 000 символов.');
    }
    const summary = await runAi(req.roomId, () => deepseek.summarize(transcript));
    res.json({ summary });
  });

  api.use(() => { throw new ServiceError(404, 'Маршрут не найден.'); });
  app.use('/api', api);
  if (assets && existsSync(join(assets, 'index.html'))) {
    app.use(express.static(assets));
    app.get('/r/:room', (req, res) => res.sendFile(join(assets, 'index.html')));
  }

  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof ServiceError) return res.status(error.status).json({ error: error.message });
    if (error.status === 400) return res.status(400).json({ error: 'Некорректное тело запроса.' });
    if (error.status === 413) return res.status(413).json({ error: 'Данные превышают допустимый размер.' });
    if (error.status === 415) return res.status(415).json({ error: 'Неподдерживаемая кодировка запроса.' });
    console.error('HTTP request failed', error.name);
    res.status(500).json({ error: 'Ошибка сервера.' });
  });

  return app;
}

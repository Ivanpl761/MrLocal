import { Room, RoomEvent, Track } from 'livekit-client';
import './style.css';

const byId = id => document.getElementById(id);
const roomPath = /^\/r\/([A-Za-z0-9_~-]+)\/?$/;
const participantTiles = new Map();
const attachedTracks = new Map();
const controls = new Map([
  [Track.Source.Microphone, byId('microphone')],
  [Track.Source.Camera, byId('camera')],
  [Track.Source.ScreenShare, byId('screen')],
]);
const busySources = new Set();

let invite = roomPath.exec(location.pathname)?.[1];
let owner = invite ? sessionStorage.getItem('owner:' + invite) : null;
let room;
let aiEnabled = false;
let aiBusy = false;
let summary;

function showMessage(id, message) {
  const element = byId(id);
  element.textContent = message;
  element.hidden = !message;
}

async function request(path, { body, type = 'application/json', authorization } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = type;
  if (authorization) headers.Authorization = 'Bearer ' + authorization;
  const response = await fetch('/api' + path, { method: body === undefined ? 'GET' : 'POST', headers, body });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Ошибка сервера.');
  return result;
}

function updateLobby() {
  const invited = Boolean(invite);
  byId('lobby-title').textContent = invited ? 'Вход на встречу' : 'Видеовстречи по ссылке';
  byId('lobby-description').textContent = invited ? 'Укажите имя, которое увидят участники.' : 'Создайте комнату и отправьте ссылку участникам.';
  byId('join').textContent = invited ? 'Войти во встречу' : 'Создать встречу';
  if (invited) {
    byId('create-key-field').hidden = true;
    byId('create-key').required = false;
  }
}

async function setupLobby() {
  updateLobby();
  try {
    const config = await request('/config');
    aiEnabled = config.aiEnabled;
    if (!invite && config.createKeyRequired) {
      byId('create-key-field').hidden = false;
      byId('create-key').required = true;
    }
    byId('join').disabled = false;
  } catch {
    showMessage('lobby-error', 'Не удалось загрузить настройки. Обновите страницу.');
  }
}

function tileFor(participant, type) {
  const key = participant.identity + ':' + type;
  if (participantTiles.has(key)) return participantTiles.get(key);
  const local = participant === room.localParticipant;
  const tile = document.createElement('article');
  tile.className = type === 'screen' ? 'tile screen-tile' : 'tile';
  const name = participant.name || 'Участник';
  const initial = document.createElement('span');
  initial.className = 'initial';
  initial.textContent = Array.from(name)[0].toLocaleUpperCase('ru');
  initial.setAttribute('aria-hidden', 'true');
  const label = document.createElement('span');
  label.className = 'tile-name';
  label.textContent = name + (local ? ' (вы)' : '') + (type === 'screen' ? ' · экран' : '');
  tile.append(initial, label);
  byId('videos').append(tile);
  const result = { tile, initial, label };
  participantTiles.set(key, result);
  return result;
}

function syncRoom() {
  if (!room) return;
  const participants = [room.localParticipant, ...room.remoteParticipants.values()];
  const tiles = new Set();
  const tracks = new Set();

  for (const participant of participants) {
    const local = participant === room.localParticipant;
    const cameraTile = tileFor(participant, 'camera');
    tiles.add(participant.identity + ':camera');
    cameraTile.initial.hidden = false;
    const mic = participant.getTrackPublication(Track.Source.Microphone);
    cameraTile.label.title = mic && !mic.isMuted ? 'Микрофон включён' : 'Микрофон выключен';

    for (const publication of participant.trackPublications.values()) {
      const track = publication.track;
      if (!track || publication.isMuted || (local && track.kind === Track.Kind.Audio)) continue;
      const isScreen = publication.source === Track.Source.ScreenShare;
      const target = isScreen ? tileFor(participant, 'screen') : cameraTile;
      if (isScreen) tiles.add(participant.identity + ':screen');
      if (track.kind === Track.Kind.Video) target.initial.hidden = true;
      tracks.add(track);
      if (!attachedTracks.has(track)) {
        const element = track.attach();
        if (element instanceof HTMLVideoElement) element.playsInline = true;
        target.tile.prepend(element);
        attachedTracks.set(track, element);
      }
    }
  }

  for (const [track, element] of attachedTracks) {
    if (tracks.has(track)) continue;
    track.detach(element);
    element.remove();
    attachedTracks.delete(track);
  }
  for (const [key, { tile }] of participantTiles) {
    if (tiles.has(key)) continue;
    tile.remove();
    participantTiles.delete(key);
  }

  byId('participant-count').textContent = 'Участники: ' + participants.length;
  for (const [source, button] of controls) {
    const publication = room.localParticipant.getTrackPublication(source);
    button.setAttribute('aria-pressed', String(Boolean(publication && !publication.isMuted)));
    button.disabled = busySources.has(source) || room.state !== 'connected';
  }
  byId('play-audio').hidden = room.canPlaybackAudio;
}

function finishCall() {
  room = undefined;
  for (const [track, element] of attachedTracks) track.detach(element);
  attachedTracks.clear();
  participantTiles.clear();
  busySources.clear();
  byId('videos').replaceChildren();
  byId('connection').hidden = true;
  byId('meeting').hidden = true;
  byId('after-call').hidden = false;
  byId('rejoin').href = '/r/' + invite;
}

async function connect(credentials) {
  const current = new Room({ adaptiveStream: true, dynacast: true });
  room = current;
  const events = [
    RoomEvent.ParticipantConnected, RoomEvent.ParticipantDisconnected, RoomEvent.TrackSubscribed,
    RoomEvent.TrackUnpublished, RoomEvent.TrackMuted, RoomEvent.TrackUnmuted,
    RoomEvent.LocalTrackPublished, RoomEvent.LocalTrackUnpublished, RoomEvent.AudioPlaybackStatusChanged,
  ];
  for (const event of events) current.on(event, syncRoom);
  // LiveKit emits this event before clearing the track from its publication.
  current.on(RoomEvent.TrackUnsubscribed, () => queueMicrotask(syncRoom));
  current.on(RoomEvent.Reconnecting, () => {
    showMessage('connection', 'Переподключение…');
    syncRoom();
  });
  current.on(RoomEvent.Reconnected, () => {
    showMessage('connection', 'На связи');
    syncRoom();
  });
  current.on(RoomEvent.Disconnected, () => {
    if (room === current && !byId('meeting').hidden && byId('lobby').hidden) {
      showMessage('leave-reason', 'Связь с комнатой потеряна.');
      finishCall();
    }
  });

  try {
    await current.connect(credentials.url, credentials.token);
  } catch {
    if (room === current) room = undefined;
    await current.disconnect();
    throw new Error('Не удалось подключиться к комнате. Проверьте соединение и попробуйте снова.');
  }
  room = current;
  byId('lobby').hidden = true;
  byId('workspace').hidden = false;
  byId('assistant').hidden = !owner;
  byId('ai-disabled').hidden = aiEnabled;
  byId('meeting').hidden = false;
  byId('after-call').hidden = true;
  showMessage('connection', 'На связи');
  syncRoom();
  updateAiButtons();
}

byId('lobby-form').addEventListener('submit', async event => {
  event.preventDefault();
  const button = byId('join');
  button.disabled = true;
  showMessage('lobby-error', '');
  try {
    if (!invite) {
      const created = await request('/rooms', { body: JSON.stringify({ createKey: byId('create-key').value }) });
      invite = created.room;
      owner = created.owner;
      sessionStorage.setItem('owner:' + invite, owner);
      history.replaceState(null, '', '/r/' + invite);
      updateLobby();
    }
    button.textContent = 'Подключение…';
    const credentials = await request('/rooms/' + invite + '/join', { body: JSON.stringify({ name: byId('name').value }) });
    await connect(credentials);
  } catch (error) {
    showMessage('lobby-error', error.message);
  } finally {
    updateLobby();
    button.disabled = false;
  }
});

byId('copy-invite').addEventListener('click', async () => {
  const link = byId('invite-link');
  link.value = new URL('/r/' + invite, location.origin).href;
  link.hidden = false;
  try {
    await navigator.clipboard.writeText(link.value);
    showMessage('invite-status', 'Ссылка скопирована.');
  } catch {
    link.focus();
    link.select();
    showMessage('invite-status', 'Скопируйте выделенную ссылку.');
  }
});

async function toggleSource(source, update) {
  const current = room;
  if (!current || busySources.has(source)) return;
  const button = controls.get(source);
  const enable = button.getAttribute('aria-pressed') === 'false';
  busySources.add(source);
  button.disabled = true;
  showMessage('call-error', '');
  try {
    await update(current.localParticipant, enable);
  } catch {
    if (room === current) showMessage('call-error', 'Не удалось изменить настройку. Проверьте разрешения браузера и доступность устройства.');
  } finally {
    busySources.delete(source);
    syncRoom();
  }
}

byId('microphone').addEventListener('click', () => toggleSource(Track.Source.Microphone, (participant, enable) => participant.setMicrophoneEnabled(enable)));
byId('camera').addEventListener('click', () => toggleSource(Track.Source.Camera, (participant, enable) => participant.setCameraEnabled(enable)));
byId('screen').addEventListener('click', () => toggleSource(Track.Source.ScreenShare, (participant, enable) => participant.setScreenShareEnabled(enable)));
byId('play-audio').addEventListener('click', async () => {
  try {
    await room.startAudio();
  } catch {
    showMessage('call-error', 'Браузер заблокировал воспроизведение звука.');
  }
});
byId('leave').addEventListener('click', () => {
  const current = room;
  finishCall();
  void current.disconnect();
});

function updateAiButtons() {
  const allowed = aiEnabled && byId('consent').checked && !aiBusy;
  byId('transcribe').disabled = !allowed || !byId('audio').files.length;
  byId('summarize').disabled = !allowed || !byId('transcript').value.trim();
}

async function processAi(status, work) {
  if (aiBusy || !aiEnabled || !byId('consent').checked) return;
  aiBusy = true;
  updateAiButtons();
  showMessage('ai-error', '');
  showMessage('ai-status', status);
  try {
    await work();
  } catch (error) {
    showMessage('ai-error', error.message);
  } finally {
    aiBusy = false;
    showMessage('ai-status', '');
    updateAiButtons();
  }
}

const listSections = [
  ['decisions', 'Решения'],
  ['actions', 'Задачи'],
  ['questions', 'Открытые вопросы'],
];

function renderSummary() {
  const output = byId('summary-content');
  const heading = document.createElement('h3');
  heading.textContent = 'Краткое резюме';
  const overview = document.createElement('p');
  overview.textContent = summary.overview;
  output.replaceChildren(heading, overview);

  for (const [key, label] of listSections) {
    const section = document.createElement('h3');
    section.textContent = label;
    const list = document.createElement('ul');
    for (const item of summary[key].length ? summary[key] : ['—']) {
      const entry = document.createElement('li');
      entry.textContent = item;
      list.append(entry);
    }
    output.append(section, list);
  }
  byId('summary-result').hidden = false;
}

for (const id of ['consent', 'audio', 'transcript']) byId(id).addEventListener('input', updateAiButtons);
byId('transcribe').addEventListener('click', () => processAi('Распознаём аудио…', async () => {
  const file = byId('audio').files[0];
  if (!file?.size || file.size > 8 * 1024 * 1024) throw new Error('Выберите непустой аудиофайл до 8 МиБ.');
  const result = await request('/rooms/' + invite + '/transcribe', { body: file, type: 'application/octet-stream', authorization: owner });
  const field = byId('transcript');
  const combined = [field.value.trim(), result.transcript].filter(Boolean).join('\n\n');
  if (combined.length > 20000) throw new Error('Текст превысит 20 000 символов. Сократите заметки и повторите попытку.');
  field.value = combined;
  field.focus();
}));
byId('summary-form').addEventListener('submit', event => {
  event.preventDefault();
  void processAi('Составляем протокол…', async () => {
    const result = await request('/rooms/' + invite + '/summary', {
      body: JSON.stringify({ transcript: byId('transcript').value }), authorization: owner,
    });
    summary = result.summary;
    renderSummary();
  });
});
byId('download').addEventListener('click', () => {
  const sections = listSections.map(([key, label]) => [
    '## ' + label,
    ...summary[key].map(item => '- ' + item),
  ].join('\n'));
  const content = ['# Протокол встречи', summary.overview, ...sections].join('\n\n') + '\n';
  const href = URL.createObjectURL(new Blob([content], { type: 'text/markdown;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = href;
  link.download = 'meeting-notes.md';
  link.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
});

void setupLobby();

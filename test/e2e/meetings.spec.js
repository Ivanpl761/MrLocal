import { readFile } from 'node:fs/promises';
import { join as joinPath } from 'node:path';
import { test, expect } from '@playwright/test';
import { wavFixture } from '../helpers/http.js';

async function create(page, name = 'Анна') {
  await page.goto('/');
  const lanDir = process.env.MRLOCAL_TEST_LAN_DIR;
  const key = process.env.MRLOCAL_TEST_LAN_URL ? (await readFile(joinPath(lanDir, 'organizer-key.txt'), 'utf8')).trim() : 'test-organizer-key';
  await page.getByLabel('Ваше имя').fill(name);
  await page.getByLabel('Ключ организатора').fill(key);
  await page.getByRole('button', { name: 'Создать встречу' }).click();
  await expect(page.getByText('На связи', { exact: true })).toBeVisible({ timeout: 15_000 });
}

async function join(page, url, name) {
  await page.goto(url);
  await page.getByLabel('Ваше имя').fill(name);
  await page.getByRole('button', { name: 'Войти во встречу' }).click();
  await expect(page.getByText('На связи', { exact: true })).toBeVisible({ timeout: 15_000 });
}

test('two isolated users receive live camera, audio and screen tracks, then leave and rejoin', async ({ browser, page }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  // Supply a video track in place of interacting with the browser's OS picker.
  await page.addInitScript(() => {
    navigator.mediaDevices.getDisplayMedia = () => navigator.mediaDevices.getUserMedia({ video: true, audio: false });
  });
  await create(page);
  expect(await page.evaluate(() => window.isSecureContext)).toBe(true);
  await page.getByRole('button', { name: 'Ссылка для гостей' }).click();
  await expect(page.getByText('Ссылка скопирована.')).toBeVisible();
  const url = await page.getByLabel('Ссылка на встречу').inputValue();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(url);

  const guestContext = await browser.newContext();
  try {
    const guest = await guestContext.newPage();
    await guest.addInitScript(() => {
      const connections = [];
      window.RTCPeerConnection = class extends window.RTCPeerConnection {
        constructor(...args) {
          super(...args);
          connections.push(this);
        }
      };
      window.receivedAudio = async () => {
        for (const connection of connections) {
          const reports = await connection.getStats();
          if ([...reports.values()].some(report => report.type === 'inbound-rtp' && report.kind === 'audio' && report.bytesReceived > 0)) return true;
        }
        return false;
      };
    });
    await join(guest, url, 'Борис');
    await expect(page.getByText('Участники: 2')).toBeVisible();
    await expect(guest.getByText('Участники: 2')).toBeVisible();
    await expect(guest.getByRole('heading', { name: 'Протокол встречи' })).toBeHidden();

    await page.getByRole('button', { name: 'Камера' }).click();
    await page.getByRole('button', { name: 'Микрофон' }).click();
    const cameraTile = guest.locator('.tile').filter({ has: guest.getByText('Анна', { exact: true }) });
    await expect(cameraTile.locator('video')).toBeVisible();
    await expect.poll(() => cameraTile.locator('video').evaluate(video => video.currentTime > 0 && video.videoWidth > 0)).toBe(true);
    await expect.poll(() => guest.evaluate(() => window.receivedAudio())).toBe(true);
    await page.getByRole('button', { name: 'Камера' }).click();
    await expect(cameraTile.locator('video')).toHaveCount(0);
    await page.getByRole('button', { name: 'Микрофон' }).click();
    await expect(page.getByRole('button', { name: 'Микрофон' })).toHaveAttribute('aria-pressed', 'false');
    await expect(cameraTile.locator('audio')).toHaveCount(0);

    await page.getByRole('button', { name: 'Экран' }).click();
    const screen = guest.locator('.screen-tile video');
    await expect(screen).toBeVisible();
    await expect.poll(() => screen.evaluate(video => video.currentTime > 0 && video.videoWidth > 0)).toBe(true);
    await page.getByRole('button', { name: 'Экран' }).click();
    await expect(screen).toHaveCount(0);

    await guest.getByRole('button', { name: 'Выйти' }).click();
    await expect(guest.getByRole('heading', { name: 'Вы вышли из встречи' })).toBeVisible();
    await expect(page.getByText('Участники: 1')).toBeVisible();
    await guest.getByRole('link', { name: 'Вернуться' }).click();
    await join(guest, url, 'Борис');
    await expect(page.getByText('Участники: 2')).toBeVisible();
  } finally {
    await guestContext.close();
  }
});

test('organizer consents, transcribes, retries a provider failure and downloads notes after leaving', async ({ page }) => {
  await create(page);
  await page.getByRole('button', { name: 'Выйти' }).click();
  await expect(page.getByRole('heading', { name: 'Протокол встречи' })).toBeVisible();
  const field = page.getByLabel('Заметки или расшифровка');
  const summarize = page.getByRole('button', { name: 'Составить протокол' });
  const transcribe = page.getByRole('button', { name: 'Распознать аудио' });
  const file = page.getByLabel('Аудиофайл');
  await field.fill('Проверка сбоя');
  await file.setInputFiles({ name: 'sample.wav', mimeType: 'audio/wav', buffer: wavFixture() });
  await expect(summarize).toBeDisabled();
  await expect(transcribe).toBeDisabled();
  await page.getByRole('checkbox').check();
  await summarize.click();
  await expect(page.getByRole('alert')).toHaveText('DeepSeek временно перегружен. Повторите попытку.');
  await field.fill('Обсудили обновление.');
  await transcribe.click();
  await expect(field).toHaveValue('Обсудили обновление.\n\nАнна подготовит выпуск обновления к пятнице.');
  await summarize.click();
  await expect(page.getByText('Команда согласовала выпуск обновления.')).toBeVisible();
  await expect(page.getByText('Анна — подготовить выпуск к пятнице')).toBeVisible();
  const fileReady = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Скачать протокол' }).click();
  const download = await fileReady;
  expect(download.suggestedFilename()).toBe('meeting-notes.md');
  expect(await readFile(await download.path(), 'utf8')).toContain('## Задачи\n- Анна');
});

test('creation key, invalid invitations and device denial produce recoverable messages', async ({ page }) => {
  await page.goto('/r/invalid');
  await page.getByLabel('Ваше имя').fill('Гость');
  await page.getByRole('button', { name: 'Войти во встречу' }).click();
  await expect(page.getByRole('alert')).toHaveText('Ссылка на встречу недействительна.');

  await page.goto('/');
  await page.getByLabel('Ваше имя').fill('Иван');
  await page.getByLabel('Ключ организатора').fill('неверный ключ');
  await page.getByRole('button', { name: 'Создать встречу' }).click();
  await expect(page.getByRole('alert')).toHaveText('Проверьте ключ создания встречи.');

  await page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('Denied', 'NotAllowedError'); };
  });
  await page.getByLabel('Ключ организатора').fill('test-organizer-key');
  await page.getByRole('button', { name: 'Создать встречу' }).click();
  await expect(page.getByText('На связи', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Камера' }).click();
  await expect(page.getByRole('alert')).toHaveText(/проверьте разрешения браузера/i);
  await expect(page.getByRole('button', { name: 'Камера' })).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByRole('button', { name: 'Камера' })).toBeEnabled();
});

test('mobile layout keeps controls in view and AI can be disabled', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.route('**/api/config', route => route.fulfill({ json: { createKeyRequired: true, aiEnabled: false } }));
  await create(page);
  await expect(page.getByRole('button', { name: 'Выйти' })).toBeInViewport();
  await expect(page.getByText('Для обработки организатору нужен ключ DeepSeek, настроенный на сервере.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Составить протокол' })).toBeDisabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
});

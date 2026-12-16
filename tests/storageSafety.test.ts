import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test, { after } from 'node:test';
import { cacheMessage, getCachedMessage } from '../src/services/messageCache.js';
import {
  maintainStatusStorage,
  sendStatusReport,
} from '../src/services/statusMedia.js';
import { maintainDeletedStorage } from '../src/services/deletedMessages.js';

const DATA_DIR = path.join(process.cwd(), 'data');
const SNAPSHOT_FILES = ['status-media.json', 'deleted-messages.json'];
const snapshots = new Map<string, string | null>();

for (const name of SNAPSHOT_FILES) {
  const file = path.join(DATA_DIR, name);
  snapshots.set(file, existsSync(file) ? readFileSync(file, 'utf-8') : null);
}

const tempFiles: string[] = [];

after(() => {
  for (const file of tempFiles) rmSync(file, { force: true });
  for (const [file, contents] of snapshots) {
    if (contents === null) rmSync(file, { force: true });
    else writeFileSync(file, contents, 'utf-8');
  }
});

test('message cache keeps media fields but drops bulky thumbnails and context', () => {
  const sessionId = `storage-test-${process.pid}-${Date.now()}`;
  const message = {
    key: {
      remoteJid: '120363000000000099@g.us',
      id: `slim-${Date.now()}`,
      participant: '233500000001@s.whatsapp.net',
    },
    messageTimestamp: Math.floor(Date.now() / 1000),
    pushName: 'Ama',
    message: {
      imageMessage: {
        url: 'https://mmg.whatsapp.net/test',
        directPath: '/v/t62/test',
        mimetype: 'image/jpeg',
        caption: 'look at this',
        fileLength: 1234,
        mediaKey: new Uint8Array([1, 2, 3]),
        jpegThumbnail: 'A'.repeat(20_000),
        contextInfo: { stanzaId: 'quoted', quotedMessage: { conversation: 'big' } },
      },
    },
  };

  const cached = cacheMessage(sessionId, message as any);
  assert.ok(cached);
  const raw = getCachedMessage(sessionId, message.key.remoteJid, message.key.id)?.raw as any;
  assert.equal(raw.message.imageMessage.url, 'https://mmg.whatsapp.net/test');
  assert.equal(raw.message.imageMessage.directPath, '/v/t62/test');
  assert.equal(raw.message.imageMessage.mimetype, 'image/jpeg');
  assert.equal(raw.message.imageMessage.caption, 'look at this');
  assert.equal(raw.message.imageMessage.jpegThumbnail, undefined);
  assert.equal(raw.message.imageMessage.contextInfo, undefined);
  assert.equal(raw.message.messageContextInfo, undefined);
});

test('startup status maintenance removes orphaned media files', () => {
  const mediaDir = path.join(DATA_DIR, 'status-media');
  mkdirSync(mediaDir, { recursive: true });
  const orphan = path.join(mediaDir, `orphan-${process.pid}-${Date.now()}.jpg`);
  tempFiles.push(orphan);
  writeFileSync(orphan, 'orphaned status media');

  const result = maintainStatusStorage({ startup: true });
  assert.equal(existsSync(orphan), false, 'orphan file is removed');
  assert.ok(result.removedFiles >= 1);
});

test('recovered status media is sent as a stream wrapper, not a raw ReadStream', async () => {
  const mediaDir = path.join(DATA_DIR, 'status-media');
  mkdirSync(mediaDir, { recursive: true });
  const media = path.join(mediaDir, `stream-${process.pid}-${Date.now()}.jpg`);
  tempFiles.push(media);
  writeFileSync(media, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

  const sent: Array<{ target: string; payload: any }> = [];
  const socket = {
    sendMessage: async (target: string, payload: any) => {
      sent.push({ target, payload });
    },
  };

  await sendStatusReport(socket as any, '233500000000@s.whatsapp.net', {
    id: `stream-${Date.now()}`,
    type: 'image',
    mimetype: 'image/jpeg',
    mediaPath: media,
    postedAt: Math.floor(Date.now() / 1000),
    savedAt: Date.now(),
  });

  assert.equal(sent.length, 1);
  assert.equal(sent[0].payload.caption.includes('Deleted status recovered'), true);
  assert.equal(typeof sent[0].payload.image?.stream?.pipe, 'function');
  assert.equal(sent[0].payload.image.url, undefined);
  assert.equal(sent[0].payload.image.stream.path, media);
  sent[0].payload.image.stream.destroy();
});

test('startup anti-delete maintenance removes orphaned media files', () => {
  const mediaDir = path.join(DATA_DIR, 'media');
  mkdirSync(mediaDir, { recursive: true });
  const orphan = path.join(mediaDir, `orphan-${process.pid}-${Date.now()}.jpg`);
  tempFiles.push(orphan);
  writeFileSync(orphan, 'orphaned deleted media');

  const result = maintainDeletedStorage({ startup: true });
  assert.equal(existsSync(orphan), false, 'orphan file is removed');
  assert.ok(result.removedFiles >= 1);
});

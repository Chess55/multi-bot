import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test, { after } from 'node:test';
import vvCommand, { handleViewOnce, viewOnceInternals } from '../src/plugins/basic/viewOnce.js';
import { updateViewOnceSettings } from '../src/services/viewOnceSettings.js';
import { resolveChatJid, selfChatJid } from '../src/utils/chatTarget.js';

const GROUP = '120363000000000001@g.us';
const DM = '233500000001@s.whatsapp.net';
const SENDER = '233500000001@s.whatsapp.net';
// The fake socket below belongs to this account; recovered media must land in
// its own "Message yourself" chat.
const SELF = '233500000000@s.whatsapp.net';
const VIEW_ONCE_DIR = path.join(process.cwd(), 'data', 'view-once');
const SETTINGS_FILE = path.join(process.cwd(), 'data', 'view-once-settings.json');
const SETTINGS_SNAPSHOT = existsSync(SETTINGS_FILE) ? readFileSync(SETTINGS_FILE, 'utf-8') : null;
const SESSIONS = new Set<string>();

const IMAGE_BYTES = Buffer.from('fake-jpeg-bytes');
const AUDIO_BYTES = Buffer.from('fake-ogg-bytes');

function uniqueSession(label: string): string {
  const sessionId = `vwtest-${label}-${process.pid}-${Date.now()}`;
  SESSIONS.add(sessionId);
  return sessionId;
}

type SentMessage = { jid: string; payload: any };

function createSocket() {
  const sent: SentMessage[] = [];
  const listeners = new Map<string, Set<(...args: any[]) => void>>();

  const socket: any = {
    user: { id: '233500000000:1@s.whatsapp.net' },
    sendMessage: async (jid: string, payload: any) => {
      sent.push({ jid, payload });
      return { key: { id: `sent-${sent.length}`, remoteJid: jid } };
    },
    updateMediaMessage: async (message: any) => message,
    ev: {
      on: (event: string, handler: (...args: any[]) => void) => {
        if (!listeners.has(event)) listeners.set(event, new Set());
        listeners.get(event)!.add(handler);
      },
      off: (event: string, handler: (...args: any[]) => void) => {
        listeners.get(event)?.delete(handler);
      },
    },
  };

  return { socket, sent };
}

function viewOnceMessage(options: {
  chatId: string;
  id: string;
  fromMe?: boolean;
  kind: 'image' | 'audio';
}) {
  const node = options.kind === 'audio'
    ? {
        audioMessage: {
          viewOnce: true,
          ptt: true,
          mimetype: 'audio/ogg; codecs=opus',
          mediaKey: Buffer.from('media-key'),
          directPath: `/v/t${options.id}`,
          url: `https://mmg.whatsapp.net/v/t${options.id}`,
          fileLength: AUDIO_BYTES.length,
        },
      }
    : {
        imageMessage: {
          viewOnce: true,
          mimetype: 'image/jpeg',
          mediaKey: Buffer.from('media-key'),
          directPath: `/v/t${options.id}`,
          url: `https://mmg.whatsapp.net/v/t${options.id}`,
          fileLength: IMAGE_BYTES.length,
        },
      };

  return {
    key: {
      remoteJid: options.chatId,
      id: options.id,
      fromMe: options.fromMe ?? false,
      ...(options.chatId.endsWith('@g.us') ? { participant: SENDER } : {}),
    },
    message: { viewOnceMessageV2: { message: node } },
    messageTimestamp: Math.floor(Date.now() / 1000),
  } as any;
}

function commandContext(options: {
  socket: any;
  sessionId: string;
  chatId: string;
  replyToId?: string;
  quoted?: any;
  id?: string;
}) {
  const contextInfo = options.replyToId
    ? {
        stanzaId: options.replyToId,
        participant: SENDER,
        quotedMessage: options.quoted ?? { imageMessage: { viewOnce: true } },
      }
    : undefined;

  return {
    socket: options.socket,
    sessionId: options.sessionId,
    fromJid: options.chatId,
    fromMe: true,
    message: {
      key: {
        remoteJid: options.chatId,
        id: options.id ?? `cmd-${Date.now()}`,
        fromMe: true,
        ...(options.chatId.endsWith('@g.us') ? { participant: SENDER } : {}),
      },
      message: {
        extendedTextMessage: {
          text: '.vv',
          ...(contextInfo ? { contextInfo } : {}),
        },
      },
    },
    simplified: {
      from: options.chatId,
      user_id: SENDER,
      matchedPrefix: '.',
      fromMe: true,
    },
  } as any;
}

function mediaMessages(sent: SentMessage[]) {
  return sent.filter(
    (message) => message.payload?.image || message.payload?.video || message.payload?.audio,
  );
}

function textOf(sent: SentMessage[]): string {
  return sent.map((message) => String(message.payload?.text ?? message.payload?.caption ?? '')).join('\n');
}

after(() => {
  viewOnceInternals.download = async () => IMAGE_BYTES;
  if (SETTINGS_SNAPSHOT === null) rmSync(SETTINGS_FILE, { force: true });
  else writeFileSync(SETTINGS_FILE, SETTINGS_SNAPSHOT, 'utf-8');
  if (!existsSync(VIEW_ONCE_DIR)) return;
  for (const sessionId of SESSIONS) {
    const prefix = sessionId.replace(/[^a-zA-Z0-9_-]/g, '_');
    for (const file of readdirSync(VIEW_ONCE_DIR)) {
      if (file.startsWith(prefix)) rmSync(path.join(VIEW_ONCE_DIR, file), { force: true });
    }
  }
});

test('resolveChatJid replies to the group, not to the participant', () => {
  assert.equal(resolveChatJid({ from: GROUP, user_id: SENDER }), GROUP);
  assert.equal(resolveChatJid({ from: DM, user_id: DM }), DM);
  assert.equal(resolveChatJid({ user_id: DM }), DM);
  assert.equal(resolveChatJid(undefined, DM), DM);
  // The old mapping sent group replies to the participant; prove it cannot recur.
  assert.notEqual(resolveChatJid({ from: GROUP, user_id: SENDER }), SENDER);
});

test('selfChatJid strips the device suffix to address "Message yourself"', () => {
  assert.equal(selfChatJid({ user: { id: '233500000000:12@s.whatsapp.net' } }), SELF);
  assert.equal(selfChatJid({ user: { id: '233500000000@s.whatsapp.net' } }), SELF);
  assert.equal(selfChatJid({ user: { id: '233500000000:3@lid' } }), SELF);
  assert.equal(selfChatJid({ user: {} }), null);
  assert.equal(selfChatJid({}), null);
  assert.equal(selfChatJid(undefined), null);
});

test('view-once reveal works in a group when replying to the locked photo', async () => {
  const sessionId = uniqueSession('group-reply');
  const { socket, sent } = createSocket();
  viewOnceInternals.download = async () => IMAGE_BYTES;

  const original = viewOnceMessage({ chatId: GROUP, id: `grp-${sessionId}` });
  await handleViewOnce(original, socket, sessionId, { auto: false });

  await vvCommand.handler(
    commandContext({
      socket,
      sessionId,
      chatId: GROUP,
      replyToId: original.key.id,
      id: `cmd-${sessionId}`,
    }),
    [],
  );

  const media = mediaMessages(sent);
  assert.equal(media.length, 1, `expected one revealed image, got: ${textOf(sent)}`);
  assert.equal(media[0].jid, SELF, 'saved media must go to "Message yourself", not the group');
  assert.deepEqual(media[0].payload.image, IMAGE_BYTES);
  assert.equal(
    sent.filter((message) => message.jid === GROUP).length,
    0,
    'saving must be completely silent in the group',
  );
});

test('view-once reveal works in a group without replying to anything', async () => {
  const sessionId = uniqueSession('group-last');
  const { socket, sent } = createSocket();
  viewOnceInternals.download = async () => IMAGE_BYTES;

  const original = viewOnceMessage({ chatId: GROUP, id: `last-${sessionId}` });
  await handleViewOnce(original, socket, sessionId, { auto: false });

  await vvCommand.handler(
    commandContext({ socket, sessionId, chatId: GROUP, id: `cmd-${sessionId}` }),
    [],
  );

  const media = mediaMessages(sent);
  assert.equal(media.length, 1, `expected the last group view-once, got: ${textOf(sent)}`);
  assert.equal(media[0].jid, SELF);
});

test('locked voice notes are revealed in groups as playable audio', async () => {
  const sessionId = uniqueSession('group-audio');
  const { socket, sent } = createSocket();
  viewOnceInternals.download = async () => AUDIO_BYTES;

  const original = viewOnceMessage({ chatId: GROUP, id: `audio-${sessionId}`, kind: 'audio' });
  await handleViewOnce(original, socket, sessionId, { auto: false });

  await vvCommand.handler(
    commandContext({
      socket,
      sessionId,
      chatId: GROUP,
      replyToId: original.key.id,
      quoted: { audioMessage: { viewOnce: true } },
      id: `cmd-${sessionId}`,
    }),
    [],
  );

  const media = mediaMessages(sent);
  assert.equal(media.length, 1, `expected one revealed voice note, got: ${textOf(sent)}`);
  assert.equal(media[0].jid, SELF);
  assert.deepEqual(media[0].payload.audio, AUDIO_BYTES);
  assert.equal(media[0].payload.ptt, true);
  assert.match(String(media[0].payload.mimetype), /audio\/ogg/);
  assert.equal(
    sent.filter((message) => message.payload?.text).length,
    0,
    'the reveal adds no status/caption text',
  );
});

test('a legacy context that passes the sender as fromJid still finds the media', async () => {
  const sessionId = uniqueSession('group-legacy');
  const { socket, sent } = createSocket();
  viewOnceInternals.download = async () => IMAGE_BYTES;

  const original = viewOnceMessage({ chatId: GROUP, id: `legacy-${sessionId}` });
  await handleViewOnce(original, socket, sessionId, { auto: false });

  const context = commandContext({
    socket,
    sessionId,
    chatId: SENDER, // what the old botHandler passed for group commands
    replyToId: original.key.id,
    id: `cmd-${sessionId}`,
  });
  context.message.key.remoteJid = GROUP;

  await vvCommand.handler(context, []);

  const media = mediaMessages(sent);
  assert.equal(media.length, 1, `expected a reveal, got: ${textOf(sent)}`);
  assert.equal(media[0].jid, SELF, 'must follow the chat, not the context sender');
});

test('auto view-once delivers to "Message yourself" and stays silent in the group', async () => {
  const sessionId = uniqueSession('group-auto');
  const { socket, sent } = createSocket();
  viewOnceInternals.download = async () => IMAGE_BYTES;
  updateViewOnceSettings(sessionId, { autoViewOnce: true });

  const original = viewOnceMessage({ chatId: GROUP, id: `auto-${sessionId}` });
  await handleViewOnce(original, socket, sessionId, { auto: true });

  const media = mediaMessages(sent);
  assert.equal(media.length, 1, `expected automatic reveal, got: ${textOf(sent)}`);
  assert.equal(media[0].jid, SELF);
  assert.deepEqual(media[0].payload.image, IMAGE_BYTES);
  assert.equal(
    sent.filter((message) => message.jid === GROUP).length,
    0,
    'automatic saving must not post anything into the group',
  );
  assert.equal(
    sent.filter((message) => message.payload?.text).length,
    0,
    'automatic saving adds no status text anywhere',
  );
});

test('direct messages keep working after the group fix', async () => {
  const sessionId = uniqueSession('dm-reply');
  const { socket, sent } = createSocket();
  viewOnceInternals.download = async () => IMAGE_BYTES;

  const original = viewOnceMessage({ chatId: DM, id: `dm-${sessionId}` });
  await handleViewOnce(original, socket, sessionId, { auto: false });

  await vvCommand.handler(
    commandContext({
      socket,
      sessionId,
      chatId: DM,
      replyToId: original.key.id,
      id: `cmd-${sessionId}`,
    }),
    [],
  );

  const media = mediaMessages(sent);
  assert.equal(media.length, 1, `expected DM reveal, got: ${textOf(sent)}`);
  assert.equal(media[0].jid, SELF, 'even in a DM, media is kept in "Message yourself"');
  assert.equal(
    sent.filter((message) => message.jid === DM).length,
    0,
    'the sender gets neither their media back nor a status message',
  );
});

test('without a known self JID, saved media falls back to the source chat', async () => {
  const sessionId = uniqueSession('no-self');
  const { socket, sent } = createSocket();
  socket.user = undefined;
  viewOnceInternals.download = async () => IMAGE_BYTES;

  const original = viewOnceMessage({ chatId: GROUP, id: `noself-${sessionId}` });
  await handleViewOnce(original, socket, sessionId, { auto: false });

  await vvCommand.handler(
    commandContext({ socket, sessionId, chatId: GROUP, id: `cmd-${sessionId}` }),
    [],
  );

  const media = mediaMessages(sent);
  assert.equal(media.length, 1, `expected a reveal, got: ${textOf(sent)}`);
  assert.equal(media[0].jid, GROUP);
});

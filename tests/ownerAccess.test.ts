import assert from 'node:assert/strict';
import test from 'node:test';
import NodeCache from 'node-cache';
import { BotHandler } from '../src/bot/botHandler.js';
import { getOwnerNumbers } from '../src/config/botConfig.js';
import { isOwnerAddress } from '../src/utils/owner.js';
import { setAIModeEnabled } from '../src/services/aiModePersistence.js';
import AICommand from '../src/plugins/ai/aiCommand.js';

const ownerNumber = getOwnerNumbers()[0]?.split('@')[0] ?? '';
const OWNER_LID = '228956703830109@lid';
const STRANGER_LID = '111222333444555@lid';

function socketWithLidMap(map: Record<string, string>, userId: string, sent: any[]) {
  return {
    user: { id: userId, lid: '218352446402663:13@lid' },
    ev: { on() {}, off() {} },
    signalRepository: {
      lidMapping: {
        getPNForLID: async (jid: string) => map[jid.replace(/:\d+@/, '@')] ?? jid,
      },
    },
    sendMessage: async (jid: string, payload: any) => {
      sent.push({ jid, payload });
      return { key: { id: 'test', remoteJid: jid } };
    },
    groupMetadata: async () => ({ participants: [] }),
    sendPresenceUpdate: async () => {},
  } as any;
}

test('owner is recognised by phone number, LID mapping and host fromMe; guest fromMe is not owner', async () => {
  assert.ok(ownerNumber, 'config must name the owner');
  const socket = socketWithLidMap({ [OWNER_LID]: `${ownerNumber}@s.whatsapp.net` }, '233505746530:1@s.whatsapp.net', []);

  assert.equal(await isOwnerAddress(socket, [`${ownerNumber}@s.whatsapp.net`]), true);
  assert.equal(await isOwnerAddress(socket, [`${ownerNumber}`]), true);
  assert.equal(await isOwnerAddress(socket, [OWNER_LID]), true, 'owner LID resolves to his number');
  assert.equal(await isOwnerAddress(socket, [STRANGER_LID]), false);
  assert.equal(await isOwnerAddress(socket, [OWNER_LID], { fromMe: false }), true);
  assert.equal(
    await isOwnerAddress(socket, [OWNER_LID], { fromMe: true, selfJid: '233505746530:1@s.whatsapp.net' }),
    false,
    'fromMe on a guest linked account is not the owner',
  );
  assert.equal(
    await isOwnerAddress(socket, [], { fromMe: true, selfJid: `${ownerNumber}:9@s.whatsapp.net` }),
    true,
    'fromMe on the host session is the owner',
  );
});

function incoming(text: string, remoteJid: string, id: string) {
  return {
    key: { remoteJid, fromMe: false, id },
    message: { conversation: text },
    messageTimestamp: Math.floor(Date.now() / 1000),
    pushName: 'Max',
  } as any;
}

function createHandlerStub(userId: string, ownerLidMap: Record<string, string>, processed: any[], sent: any[]) {
  const handler: any = Object.create(BotHandler.prototype);
  handler.sessionId = 'test-owner-gate';
  handler.socket = socketWithLidMap(ownerLidMap, userId, sent);
  handler.groupCache = new NodeCache({ useClones: false });
  handler.revokeSeen = new NodeCache({ useClones: false });
  handler.pluginManager = {
    getCommand: (name: string) =>
      name.toLowerCase() === 'menu' ? { config: { name: 'menu' } } : undefined,
  };
  handler.processMessage = async (_message: any, simplified: any) => {
    processed.push(simplified);
  };
  return handler;
}

test('self-only mode lets the owner text commands to a linked bot number, strangers stay ignored', async () => {
  const processed: any[] = [];
  const sent: any[] = [];
  const handler = createHandlerStub(
    '233505746530:1@s.whatsapp.net',
    { [OWNER_LID]: `${ownerNumber}@s.whatsapp.net` },
    processed,
    sent,
  );

  await handler.handleMessage(incoming('.menu', OWNER_LID, `OWNER${Date.now()}`), 'notify');
  assert.equal(processed.length, 1, 'owner command must reach processMessage');
  assert.equal(processed[0].command, 'menu');

  await handler.handleMessage(incoming('.menu', STRANGER_LID, `STRANGER${Date.now()}`), 'notify');
  assert.equal(processed.length, 1, 'stranger command must be ignored in self-only mode');
});

test('.ai on from the owner LID on a linked bot number unlocks Kay for the owner', async () => {
  const sent: any[] = [];
  const socket = socketWithLidMap({ [OWNER_LID]: `${ownerNumber}@s.whatsapp.net` }, '233505746530:1@s.whatsapp.net', sent);
  const context: any = {
    socket,
    sessionId: 'test-owner-ai',
    fromJid: OWNER_LID,
    fromMe: false,
    messageTimestamp: Math.floor(Date.now() / 1000),
    message: incoming('.ai on', OWNER_LID, `AI${Date.now()}`),
    simplified: {
      user_id: OWNER_LID,
      from: OWNER_LID,
      fromMe: false,
      matchedPrefix: '.',
      prefix: '.',
      isSticker: false,
    },
    pluginManager: {
      getAllCommands: () => [{ config: { name: 'ai', category: 'ai', description: 'AI' }, plugin: 'test' }],
      getCommand: () => undefined,
    },
  };

  await AICommand.handler(context, ['on']);

  assert.equal(sent.length, 1, 'owner receives the unlock card');
  assert.ok(sent[0].payload?.image, 'unlock card carries Kay\'s picture');
  const caption = String(sent[0].payload?.caption || '');
  assert.match(caption, /AI mode ON/i);
  assert.match(caption, /boss/i);
  assert.doesNotMatch(caption, /Only Jenny or the bot owner/i);

  await setAIModeEnabled(OWNER_LID, false);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import NodeCache from 'node-cache';
import { BotHandler } from '../src/bot/botHandler.js';
import { getOwnerNumbers } from '../src/config/botConfig.js';
import { isOwnerAddress } from '../src/utils/owner.js';
import { findLinkedAccountByJids, isLinkedAccountAddress } from '../src/utils/accounts.js';
import { setAIModeEnabled } from '../src/services/aiModePersistence.js';
import sessionManager from '../src/session/sessionManager.js';
import AICommand from '../src/plugins/ai/aiCommand.js';
import PluginManager from '../src/plugins/pluginManager.js';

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

const FRIEND_PHONE = '233505746530';
const FRIEND_LID = '218352446402663@lid';

function stubLinkedSessions() {
  const original = sessionManager.getAllSessions;
  sessionManager.getAllSessions = async () =>
    new Map([
      [
        'guest_host',
        { user: { id: `${ownerNumber}:12@s.whatsapp.net`, lid: OWNER_LID } },
      ],
      [
        'guest_friend',
        { user: { id: `${FRIEND_PHONE}:2@s.whatsapp.net`, lid: FRIEND_LID } },
      ],
      [
        'guest_jenny',
        { user: { id: '233545786628:4@s.whatsapp.net', lid: '193196336382197@lid' } },
      ],
    ]) as never;
  return () => {
    sessionManager.getAllSessions = original;
  };
}

test('any connected session owner is recognised by phone and privacy id', async () => {
  const restore = stubLinkedSessions();
  try {
    const socket = socketWithLidMap({}, `${FRIEND_PHONE}:2@s.whatsapp.net`, []);

    assert.equal(await isLinkedAccountAddress(socket, [`${FRIEND_PHONE}@s.whatsapp.net`]), true);
    assert.equal(await isLinkedAccountAddress(socket, [FRIEND_LID]), true);
    assert.equal(
      await isLinkedAccountAddress(socket, [`${ownerNumber}@s.whatsapp.net`]),
      true,
      'the main owner is a connected account too',
    );
    assert.equal(await isLinkedAccountAddress(socket, [STRANGER_LID]), false);
    assert.equal(
      await isLinkedAccountAddress(socket, [STRANGER_LID], {
        fromMe: true,
        selfJid: `${FRIEND_PHONE}:2@s.whatsapp.net`,
      }),
      true,
      'messages typed on a connected session belong to its owner',
    );

    const account = await findLinkedAccountByJids(socket, [FRIEND_LID]);
    assert.equal(account?.sessionId, 'guest_friend');
  } finally {
    restore();
  }
});

test('self-only mode lets another connected session owner text commands to a bot number', async () => {
  const restore = stubLinkedSessions();
  try {
    const processed: any[] = [];
    const sent: any[] = [];
    const handler = createHandlerStub(
      `${ownerNumber}:12@s.whatsapp.net`,
      { [OWNER_LID]: `${ownerNumber}@s.whatsapp.net` },
      processed,
      sent,
    );
    handler.sessionId = 'guest_host';

    await handler.handleMessage(incoming('.menu', FRIEND_LID, `FRIEND${Date.now()}`), 'notify');
    assert.equal(processed.length, 1, 'connected account owner must reach processMessage');
    assert.equal(processed[0].command, 'menu');
    assert.equal(processed[0].senderIsLinkedAccount, true);
    assert.equal(processed[0].senderIsOwner, false, 'he is not the main owner');

    await handler.handleMessage(incoming('.menu', STRANGER_LID, `STR2${Date.now()}`), 'notify');
    assert.equal(processed.length, 1, 'strangers stay ignored in self-only mode');
  } finally {
    restore();
  }
});

test('a connected session owner DMing another bot number is answered once by that bot', async () => {
  const restore = stubLinkedSessions();
  try {
    // Friend types to the host bot from his own linked account: his own
    // session sees fromMe and must step aside for the host bot's session.
    const friendSession: any = Object.create(BotHandler.prototype);
    friendSession.sessionId = 'guest_friend';
    friendSession.socket = socketWithLidMap({}, `${FRIEND_PHONE}:2@s.whatsapp.net`, []);
    const friendTyped = {
      from: `${ownerNumber}@s.whatsapp.net`,
      isGroup: false,
      fromMe: true,
      senderIsJenny: false,
      senderIsLinkedAccount: true,
      phoneJid: `${FRIEND_PHONE}@s.whatsapp.net`,
      user_id: `${FRIEND_PHONE}@s.whatsapp.net`,
    };
    assert.equal(
      await friendSession.shouldYieldToAnotherSession(friendTyped),
      true,
      'the recipient bot answers, not the sender account',
    );
    assert.equal(
      await friendSession.shouldYieldToAnotherSession({
        ...friendTyped,
        from: `${FRIEND_PHONE}@s.whatsapp.net`,
      }),
      false,
      'own Message-yourself chat stays with its own session',
    );
    assert.equal(
      await friendSession.shouldYieldToAnotherSession({
        ...friendTyped,
        from: '999888777666@s.whatsapp.net',
      }),
      false,
      'a chat with an ordinary contact is still handled by its own session',
    );

    const hostSession: any = Object.create(BotHandler.prototype);
    hostSession.sessionId = 'guest_host';
    hostSession.socket = socketWithLidMap({}, `${ownerNumber}:12@s.whatsapp.net`, []);
    assert.equal(
      await hostSession.shouldYieldToAnotherSession({
        ...friendTyped,
        from: `${FRIEND_PHONE}@s.whatsapp.net`,
        senderIsOwner: true,
        senderIsLinkedAccount: true,
      }),
      true,
      'the main owner texting a guest bot number is answered by that guest bot',
    );
  } finally {
    restore();
  }
});

test('connected session owners get owner-level commands, but host-only commands stay on the host', async () => {
  const restore = stubLinkedSessions();
  try {
    const pm: any = new PluginManager();
    const calls: string[] = [];
    pm.commandMap.set('secret', {
      plugin: 'test',
      config: { name: 'secret', description: 'owner only', usage: '.secret', ownerOnly: true },
      handler: async () => calls.push('secret'),
    });
    pm.commandMap.set('exec', {
      plugin: 'test',
      config: { name: 'exec', description: 'host only', usage: '.exec', ownerOnly: true },
      handler: async () => calls.push('exec'),
    });

    const makeContext = (socket: any, fromMe: boolean, sender: string) => ({
      socket,
      sessionId: 'guest_host',
      fromJid: sender,
      fromMe,
      message: incoming('.secret', sender, `PM${Date.now()}${Math.random()}`),
      simplified: { user_id: sender, phoneJid: sender, from: sender, fromMe },
    });

    // Friend types on his own linked session.
    const friendSent: any[] = [];
    const friendSocket = socketWithLidMap({}, `${FRIEND_PHONE}:2@s.whatsapp.net`, friendSent);
    await pm.executeCommand('secret', makeContext(friendSocket, true, FRIEND_LID), []);
    assert.deepEqual(calls, ['secret'], 'fromMe on a connected session is its owner');

    // Friend types from his phone to the host bot: incoming LID.
    const sent: any[] = [];
    const hostSocket = socketWithLidMap(
      { [FRIEND_LID]: `${FRIEND_PHONE}@s.whatsapp.net` },
      `${ownerNumber}:12@s.whatsapp.net`,
      sent,
    );
    await pm.executeCommand('secret', makeContext(hostSocket, false, FRIEND_LID), []);
    assert.deepEqual(calls, ['secret', 'secret'], 'incoming connected owner is recognised');

    // Host-only command from a guest session is always refused.
    await pm.executeCommand('exec', makeContext(friendSocket, true, FRIEND_LID), []);
    assert.deepEqual(calls, ['secret', 'secret'], 'guest session cannot run host-only commands');
    assert.match(String(friendSent.at(-1)?.payload?.text || ''), /main owner/i);

    // A stranger still cannot use owner-only commands.
    const strangerSent: any[] = [];
    const hostSocket2 = socketWithLidMap({}, `${ownerNumber}:12@s.whatsapp.net`, strangerSent);
    await pm.executeCommand('secret', makeContext(hostSocket2, false, STRANGER_LID), []);
    assert.deepEqual(calls, ['secret', 'secret'], 'strangers remain denied owner-only commands');
  } finally {
    restore();
  }
});

test('.ai on stays limited to Jenny and the main owner even for connected session owners', async () => {
  const restore = stubLinkedSessions();
  try {
    const sent: any[] = [];
    const socket = socketWithLidMap({}, `${FRIEND_PHONE}:2@s.whatsapp.net`, sent);
    const context: any = {
      socket,
      sessionId: 'guest_host',
      fromJid: FRIEND_LID,
      fromMe: false,
      messageTimestamp: Math.floor(Date.now() / 1000),
      message: incoming('.ai on', FRIEND_LID, `AIF${Date.now()}`),
      simplified: {
        user_id: FRIEND_LID,
        phoneJid: FRIEND_LID,
        from: FRIEND_LID,
        fromMe: false,
        matchedPrefix: '.',
        prefix: '.',
        isSticker: false,
      },
      pluginManager: {
        getAllCommands: () => [],
        getCommand: () => undefined,
      },
    };

    await AICommand.handler(context, ['on']);

    assert.equal(sent.length, 1);
    assert.match(String(sent[0].payload?.text || ''), /Only Jenny or the bot owner/i);
  } finally {
    restore();
  }
});

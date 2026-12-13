import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test, { after } from 'node:test';
import type { CommandModule } from '../src/types/index.js';
import { extractViewOnceMedia } from '../src/plugins/basic/viewOnce.js';
import { planSearchSources } from '../src/plugins/media/music.js';
import { cacheMessage, getCachedMessage } from '../src/services/messageCache.js';
import { formatDeletedReport } from '../src/services/deletedMessages.js';
import {
  cacheStatus,
  describeStatusContent,
  forgetStatus,
  formatStatusReport,
  getStatusRecord,
} from '../src/services/statusMedia.js';
import { detectMessageType } from '../src/utils/messageType.js';
import { isLidJid, phoneNumberFrom, senderJidFromKey } from '../src/utils/jid.js';
import { isJenny, getOwnerNumbers } from '../src/config/botConfig.js';
import { isJennyAddress, resolvePhoneJid } from '../src/utils/jenny.js';
import { hostInChat, jennySessionConnected } from '../src/session/chatAuthority.js';
import { setAIModeEnabled } from '../src/services/aiModePersistence.js';
import { addressesKay } from '../src/utils/kayTrigger.js';
import { allTools } from '../src/tools/definitions/index.js';
import { parseNewsRss } from '../src/tools/definitions/getNews.js';
import { classifyYtDlpFailure, describeYtDlpFailure } from '../src/utils/ytdlp.js';

// The settings commands write into data/*.json. Snapshot those files so a test
// run never leaves the repository dirty, then restore them when the file ends.
const SETTINGS_FILES = [
  'view-once-settings.json',
  'status-settings.json',
  'anti-delete-settings.json',
  'status-media.json',
  'kay-memory.json',
  'reminders.json',
];
const SETTINGS_DIR = path.join(process.cwd(), 'data');
const settingsSnapshots = new Map<string, string | null>();

for (const name of SETTINGS_FILES) {
  const file = path.join(SETTINGS_DIR, name);
  settingsSnapshots.set(file, existsSync(file) ? readFileSync(file, 'utf-8') : null);
}

after(() => {
  for (const [file, contents] of settingsSnapshots) {
    if (contents === null) rmSync(file, { force: true });
    else writeFileSync(file, contents, 'utf-8');
  }
});

const PLUGIN_ROOT = path.join(process.cwd(), 'src', 'plugins');
const SKIP_FILES = new Set(['index.ts', 'types.ts', 'pluginManager.ts']);

async function collectPluginFiles(dir: string): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectPluginFiles(fullPath)));
    } else if (entry.isFile() && entry.name.endsWith('.ts') && !SKIP_FILES.has(entry.name)) {
      files.push(fullPath);
    }
  }
  return files;
}

interface LoadedCommand {
  file: string;
  module: CommandModule;
}

async function loadAllCommands(): Promise<LoadedCommand[]> {
  const files = await collectPluginFiles(PLUGIN_ROOT);
  const loaded: LoadedCommand[] = [];
  for (const file of files) {
    const imported: any = await import(pathToFileURL(file).href);
    assert.ok(imported.default, `${file} must default-export a CommandModule`);
    loaded.push({ file: path.relative(process.cwd(), file), module: imported.default });
  }
  return loaded;
}

function createHarness(sessionId: string) {
  const sent: any[] = [];
  const socket: any = {
    user: { id: '233500000000:1@s.whatsapp.net' },
    sendMessage: async (jid: string, payload: any) => {
      sent.push({ jid, payload });
      return { key: { id: 'test-message', remoteJid: jid } };
    },
    groupMetadata: async () => ({ participants: [] }),
    ev: { on() {}, off() {} },
    updateMediaMessage: async (message: any) => message,
  };

  const context: any = {
    socket,
    sessionId,
    fromJid: '233500000000@s.whatsapp.net',
    fromMe: true,
    pushName: 'Tester',
    messageTimestamp: Math.floor(Date.now() / 1000),
    message: {
      key: {
        remoteJid: '233500000000@s.whatsapp.net',
        id: 'test-message',
        fromMe: true,
      },
      message: { conversation: '.test' },
    },
    simplified: {
      user_id: '233500000000@s.whatsapp.net',
      fromMe: true,
      timeStampHandler: Date.now(),
      matchedPrefix: '.',
      groupName: 'Test',
      isSticker: false,
      isQuotedSticker: false,
    },
  };

  return { sent, context };
}

const commands = await loadAllCommands();
const byName = new Map(commands.map((entry) => [entry.module.config.name, entry]));

test('every plugin file exports a valid, uniquely named command', () => {
  assert.ok(commands.length >= 45, `expected at least 45 commands, found ${commands.length}`);

  const allowedCategories = new Set([
    'general', 'tools', 'ai', 'media', 'group', 'owner', 'session',
  ]);
  const names = new Set<string>();

  for (const { file, module } of commands) {
    const config = module.config;
    assert.ok(config, `${file}: missing config`);
    assert.match(config.name, /^[A-Za-z0-9_]+$/, `${file}: invalid command name`);
    assert.ok(config.description?.trim(), `${file}: missing description`);
    assert.ok(config.usage?.trim(), `${file}: missing usage`);
    assert.equal(typeof module.handler, 'function', `${file}: missing handler`);
    assert.ok(
      allowedCategories.has(config.category || 'general'),
      `${file}: unknown category "${config.category}"`,
    );
    const canonical = config.name.toLowerCase();
    assert.ok(!names.has(canonical), `duplicate command name "${config.name}"`);
    names.add(canonical);
  }

  const aliases = new Map<string, string>();
  for (const { file, module } of commands) {
    const canonical = module.config.name.toLowerCase();
    for (const alias of module.config.aliases || []) {
      const lower = alias.toLowerCase();
      assert.match(alias, /^[a-z0-9_]+$/i, `${file}: bad alias "${alias}"`);
      if (lower === canonical) continue; // self-alias (e.g. aigroup -> aiGroup)
      assert.ok(!names.has(lower), `${file}: alias "${alias}" clashes with a command name`);
      assert.ok(!aliases.has(lower), `${file}: alias "${alias}" is used twice`);
      aliases.set(lower, module.config.name);
    }
  }
});

test('local commands answer with the expected output', async () => {
  const cases: Array<{
    command: string;
    args?: string[];
    expect: string;
  }> = [
    { command: 'ping', expect: 'Pong' },
    { command: 'calc', args: ['2+2*3'], expect: 'Result: 8' },
    { command: 'calc', expect: 'Usage' },
    { command: 'binary', args: ['A'], expect: '01000001' },
    { command: 'reverse', args: ['abc'], expect: 'cba' },
    { command: 'quote', expect: 'Quote' },
    { command: 'joke', expect: 'Joke' },
    { command: 'changelog', expect: 'CHANGELOG' },
    { command: 'status', expect: 'Bot Status' },
    { command: 'statusinfo', expect: 'status settings' },
    { command: 'deleted', expect: 'No deleted messages' },
    { command: 'autovv', args: ['off'], expect: 'Auto view-once is OFF' },
    { command: 'autowatch', args: ['off'], expect: 'Auto watch is OFF' },
    { command: 'autolike', args: ['off'], expect: 'Auto like is OFF' },
    { command: 'antidelete', args: ['off'], expect: 'Anti-delete is OFF' },
    { command: 'vv', expect: 'Reply to a view once message' },
    { command: 'music', expect: 'Music downloader' },
    { command: 'youtube', expect: 'Please provide' },
  ];

  for (const testCase of cases) {
    const entry = byName.get(testCase.command);
    assert.ok(entry, `command "${testCase.command}" is not registered`);
    const { sent, context } = createHarness(`test-${testCase.command}`);
    await entry.module.handler(context, testCase.args || []);

    const text = sent
      .map((message) => String(message.payload?.text ?? message.payload?.caption ?? ''))
      .join('\n');
    assert.ok(
      text.includes(testCase.expect),
      `${testCase.command}: expected "${testCase.expect}" in output, got: ${text.slice(0, 200)}`,
    );
  }
});

test('network/media commands reject empty input without hanging', async () => {
  const names = [
    'facebook', 'instagram', 'tiktok', 'twitter', 'pinterest',
    'pinsticker', 'sticker', 'stickerpack', 'stickerToImage',
    'tgstickerpack', 'define', 'translate', 'weather',
  ];

  for (const name of names) {
    const entry = byName.get(name);
    assert.ok(entry, `command "${name}" is not registered`);
    const { sent, context } = createHarness(`test-empty-${name}`);

    await Promise.race([
      entry.module.handler(context, []),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error(`${name} did not return within 5s`)), 5000),
      ),
    ]);

    assert.ok(sent.length > 0, `${name}: sent no message for empty input`);
  }
});

test('help renders a command detail without the banner', async () => {
  const entry = byName.get('help');
  assert.ok(entry);
  const { sent, context } = createHarness('test-help');
  context.pluginManager = {
    getAllCommands: () => commands.map(({ module }) => ({ config: module.config, plugin: 'test' })),
    getCommand: (name: string) => {
      const found = byName.get(name.toLowerCase());
      return found ? { config: found.module.config, plugin: 'test' } : undefined;
    },
  };

  await entry.module.handler(context, ['ping']);
  const text = sent.map((message) => String(message.payload?.text ?? '')).join('\n');
  assert.ok(text.includes('PING'), `help detail missing: ${text.slice(0, 200)}`);
  assert.ok(text.includes('.ping'));
});

test('the full help menu lists every public command exactly once', async () => {
  const entry = byName.get('help');
  assert.ok(entry);
  const { sent, context } = createHarness('test-help-menu');
  context.pluginManager = {
    getAllCommands: () => commands.map(({ module }) => ({ config: module.config, plugin: 'test' })),
    getCommand: (name: string) => {
      const found = byName.get(name.toLowerCase());
      return found ? { config: found.module.config, plugin: 'test' } : undefined;
    },
  };

  await entry.module.handler(context, []);
  const text = sent
    .map((message) => String(message.payload?.caption ?? message.payload?.text ?? ''))
    .join('\n');
  assert.ok(text.length > 500, `help menu looks empty: ${text.slice(0, 200)}`);

  for (const { file, module } of commands) {
    if (module.config.ownerOnly) continue; // hidden from non-owner menus by design
    // Commands are listed vertically with no backticks now, so count plain
    // occurrences bounded by non-word chars (`.ai` must not match `.aigroup`).
    const escaped = module.config.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const mentions =
      text.match(new RegExp(`(?<![A-Za-z0-9_])\\.${escaped}(?![A-Za-z0-9_])`, 'g'))?.length ?? 0;
    if (module.config.hidden) {
      assert.equal(mentions, 0, `${file}: ${module.config.name} is hidden and must not be listed`);
      continue;
    }
    assert.equal(
      mentions,
      1,
      `${file}: ${module.config.name} should appear once in the menu, found ${mentions}`,
    );
  }

  assert.ok(text.includes('.music'), 'music missing from menu');
  assert.ok(text.includes('.vv'), 'vv missing from menu');
  // Hidden commands stay out (the exactly-once loop also checks this).
  assert.ok(!text.includes('.jenny'), '.jenny must stay out of the menu');

  // One message: the flyer carries the complete list in its caption, and
  // WhatsApp caps media captions at 1,024 characters — never truncated.
  assert.equal(sent.length, 1, 'menu must be sent as a single message');
  const caption = String(sent[0].payload?.caption ?? '');
  assert.ok(caption.length > 0, 'menu must ride the flyer as a caption');
  assert.ok(caption.length <= 1024, `caption too long: ${caption.length}`);
  assert.ok(sent[0].payload?.image, 'the flyer image must be attached');

  // Command explanation text is gone — names only, stacked vertically.
  assert.ok(!text.includes('Show all available commands'), 'descriptions must be removed');
  // No backticks anywhere in the menu.
  assert.ok(!text.includes('`'), 'menu must not use backticks');
  // The owner's watermark signs the menu.
  assert.ok(text.includes('— *Maxmillian*'), 'owner watermark missing from menu');
  // The bot displays as its configured name (Light Yagami), never the
  // assistant persona's name.
  assert.ok(!/\bkay\b/i.test(text), 'menu must not mention the persona name');
});

test('.jenny sends a sweet note with love emojis and stays out of the menu', async () => {
  const entry = byName.get('jenny');
  assert.ok(entry, '.jenny must exist');
  assert.equal(entry.module.config.hidden, true, '.jenny must be hidden from the menu');

  const { sent, context } = createHarness('test-jenny');
  await entry.module.handler(context, []);

  assert.equal(sent.length, 1, 'exactly one message is sent');
  assert.equal(sent[0].jid, context.fromJid);
  const text = String(sent[0].payload?.text || '');
  assert.match(text, /Jenny/);
  assert.match(text, /[💖❤️🌹💕💘🥰😘💞💝💐]/u, 'the note must carry love emojis');
});

test('only Jenny can switch Kay on', async () => {
  // config.json names her number; nobody else matches.
  assert.equal(isJenny('233545786628@s.whatsapp.net'), true, 'Jenny herself');
  assert.equal(isJenny('233545786628:7@s.whatsapp.net'), true, 'device suffix is ignored');
  assert.equal(isJenny('233545786628'), true, 'a bare number counts');
  assert.equal(isJenny('999888777666@s.whatsapp.net'), false, 'anyone else is refused');
  assert.equal(isJenny('18150198332185@lid'), false, 'a privacy id never matches');
  assert.equal(isJenny(undefined), false);

  const entry = byName.get('ai');
  assert.ok(entry, '.ai must exist');

  const { sent, context } = createHarness('test-ai-on');
  context.simplified.user_id = '999888777666@s.whatsapp.net';
  await entry.module.handler(context, ['on']);

  assert.equal(sent.length, 1, 'the refusal is the only message sent');
  assert.match(String(sent[0].payload?.text || ''), /Only Jenny/i);
});

test('the bot owner can also switch Kay on', async () => {
  const entry = byName.get('ai');
  assert.ok(entry, '.ai must exist');

  const owner = getOwnerNumbers()[0]?.split('@')[0];
  assert.ok(owner, 'config.json must name the owner');

  const { sent, context } = createHarness('test-ai-owner');
  // His own host session: `fromMe`, and the peer is the account's own LID, so
  // only the logged-in number identifies him.
  context.fromMe = true;
  context.simplified.fromMe = true;
  context.simplified.user_id = '228956703830109@lid';
  context.fromJid = '228956703830109@lid';
  context.socket.user = { id: `${owner}:8@s.whatsapp.net`, lid: '228956703830109:8@lid' };
  context.pluginManager = {
    getAllCommands: () => commands.map(({ module }) => ({ config: module.config, plugin: 'test' })),
    getCommand: (name: string) => {
      const found = byName.get(name.toLowerCase());
      return found ? { config: found.module.config, plugin: 'test' } : undefined;
    },
  };

  await entry.module.handler(context, ['on']);

  assert.equal(sent.length, 1, 'the unlock card is the only message sent');
  assert.ok(sent[0].payload?.image, 'the owner gets the same unlock card');
  const caption = String(sent[0].payload?.caption || '');
  assert.match(caption, /AI mode ON/i);
  assert.doesNotMatch(caption, /all yours, Jenny/i, 'no Jenny-only wording for the owner');

  await setAIModeEnabled('228956703830109@lid', false);
});

test("Jenny's unlock shows Kay's picture with his commands", async () => {
  const entry = byName.get('ai');
  assert.ok(entry, '.ai must exist');

  const { sent, context } = createHarness('test-ai-unlock');
  context.simplified.user_id = '233545786628@s.whatsapp.net'; // Jenny
  context.pluginManager = {
    getAllCommands: () => commands.map(({ module }) => ({ config: module.config, plugin: 'test' })),
    getCommand: (name: string) => {
      const found = byName.get(name.toLowerCase());
      return found ? { config: found.module.config, plugin: 'test' } : undefined;
    },
  };

  await entry.module.handler(context, ['on']);

  // One image message: Kay's portrait, full command list in the caption.
  assert.equal(sent.length, 1, 'the unlock card is the only message sent');
  const payload = sent[0].payload;
  assert.ok(payload?.image, 'Kay’s picture must be attached');
  const caption = String(payload.caption || '');
  assert.ok(caption.length > 0, 'the card must carry a caption');
  assert.ok(caption.length <= 1024, `caption too long: ${caption.length}`);
  assert.match(caption, /AI mode ON/i, 'the card must confirm AI mode is on');
  assert.ok(caption.includes('.music'), 'his commands must be listed');
  assert.ok(caption.includes('.vv'), 'vv must be listed');
  assert.ok(!caption.includes('`'), 'no backticks in the card');
  assert.ok(!caption.includes('.jenny'), '.jenny stays hidden');
  assert.ok(
    existsSync(path.join(process.cwd(), 'public', 'kay.jpg')),
    'public/kay.jpg must ship with the repo',
  );

  // Restore: this run just switched AI mode on for Jenny's test id.
  await setAIModeEnabled('233545786628@s.whatsapp.net', false);
});

test('a privacy-id sender is recognised as Jenny and unlocks Kay', async () => {
  const entry = byName.get('ai');
  assert.ok(entry, '.ai must exist');

  const { sent, context } = createHarness('test-ai-unlock-lid');
  // Her DM arrives as a LID; WhatsApp maps that id back to her number.
  context.fromMe = false;
  context.simplified.fromMe = false;
  context.simplified.user_id = '193196336382197@lid';
  context.simplified.phoneJid = '193196336382197@lid';
  context.socket.signalRepository = {
    lidMapping: {
      getPNForLID: async (lid: string) =>
        lid === '193196336382197@lid' ? '233545786628@s.whatsapp.net' : undefined,
    },
  };
  context.pluginManager = {
    getAllCommands: () => commands.map(({ module }) => ({ config: module.config, plugin: 'test' })),
    getCommand: (name: string) => {
      const found = byName.get(name.toLowerCase());
      return found ? { config: found.module.config, plugin: 'test' } : undefined;
    },
  };

  await entry.module.handler(context, ['on']);

  assert.equal(sent.length, 1, 'the unlock card is the only message sent');
  assert.ok(sent[0].payload?.image, 'a resolved LID must still get Kay’s picture');
  assert.ok(!/Only Jenny/i.test(String(sent[0].payload?.caption || sent[0].payload?.text || '')));

  await setAIModeEnabled('193196336382197@lid', false);
});

test('on her own linked session Jenny is the sender, not the chat peer', async () => {
  const entry = byName.get('ai');
  assert.ok(entry, '.ai must exist');

  const { sent, context } = createHarness('test-ai-unlock-self');
  // She types `.ai on` herself: `fromMe`, and the peer is someone else
  // entirely — only the logged-in number says who she is.
  context.fromMe = true;
  context.simplified.fromMe = true;
  context.simplified.user_id = '999888777666@lid';
  context.simplified.phoneJid = '999888777666@lid';
  context.socket.user = { id: '233545786628:3@s.whatsapp.net' };
  context.pluginManager = {
    getAllCommands: () => commands.map(({ module }) => ({ config: module.config, plugin: 'test' })),
    getCommand: (name: string) => {
      const found = byName.get(name.toLowerCase());
      return found ? { config: found.module.config, plugin: 'test' } : undefined;
    },
  };

  await entry.module.handler(context, ['on']);

  assert.equal(sent.length, 1, 'the unlock card is the only message sent');
  assert.ok(sent[0].payload?.image, 'her own session must show Kay’s picture');

  await setAIModeEnabled('999888777666@lid', false);
});

test('privacy ids resolve to Jenny, and only she unlocks', async () => {
  const socket: any = {
    signalRepository: {
      lidMapping: {
        getPNForLID: async (lid: string) =>
          lid === '193196336382197@lid' ? '233545786628@s.whatsapp.net' : undefined,
      },
    },
  };

  assert.equal(await isJennyAddress(socket, ['193196336382197@lid']), true, 'her LID resolves');
  assert.equal(await isJennyAddress(socket, ['233545786628@s.whatsapp.net']), true, 'her number matches');
  assert.equal(await isJennyAddress(socket, ['999888777666@lid']), false, 'a stranger’s LID does not');
  assert.equal(await isJennyAddress(undefined, [undefined]), false);

  // Her privacy id is an identity of its own: WhatsApp hands it out instead of
  // her number, and it must work even when no mapping is available at all.
  assert.equal(isJenny('193196336382197@lid'), true, 'her configured LID is her');
  assert.equal(isJenny('193196336382197:8@lid'), true, 'device suffix does not hide the LID');
  assert.equal(await isJennyAddress(undefined, ['193196336382197:8@lid']), true, 'no mapping needed');
  assert.equal(isJenny('218352446402663@lid'), false, 'another person’s LID is not her');

  // Her own session: she is the sender (fromMe), the peer is irrelevant.
  assert.equal(
    await isJennyAddress(undefined, ['999888777666@lid'], {
      fromMe: true,
      selfJid: '233545786628:9@s.whatsapp.net',
    }),
    true,
    'the logged-in number counts when she types herself',
  );
  assert.equal(
    await isJennyAddress(undefined, ['999888777666@lid'], {
      fromMe: true,
      selfJid: '999999999999:2@s.whatsapp.net',
    }),
    false,
    'anyone else’s own session stays outside',
  );

  assert.equal(
    await resolvePhoneJid(socket, '193196336382197@lid'),
    '233545786628@s.whatsapp.net',
    'LIDs are translated',
  );
  assert.equal(
    await resolvePhoneJid(socket, '233545786628@s.whatsapp.net'),
    '233545786628@s.whatsapp.net',
    'phone numbers pass through untouched',
  );
});

test('a privacy id still resolves when WhatsApp withholds the mapping', async () => {
  const sessionManager = (await import('../src/session/sessionManager.js')).default;
  const original = sessionManager.getAllSessions;

  // No mapping from WhatsApp: Jenny's own linked session is the only source.
  sessionManager.getAllSessions = async () =>
    new Map([
      ['guest_jenny', { user: { id: '233545786628:4@s.whatsapp.net', lid: '193196336382197@lid' } }],
      ['guest_friend', { user: { id: '233505746530:2@s.whatsapp.net', lid: '218352446402663@lid' } }],
    ]) as never;

  try {
    assert.equal(
      await isJennyAddress(undefined, ['193196336382197@lid']),
      true,
      'her own session knows her privacy id',
    );
    assert.equal(
      await isJennyAddress(undefined, ['218352446402663@lid']),
      false,
      'a friend linked in the same process is still not her',
    );
  } finally {
    sessionManager.getAllSessions = original;
  }
});

test('exactly one linked session owns a chat', () => {
  const owner = getOwnerNumbers()[0]?.split('@')[0];
  assert.ok(owner, 'config.json must name the owner');

  const host = { sessionId: 'guest_host', id: `${owner}:12@s.whatsapp.net`, lid: '228956703830109@lid' };
  const jenny = { sessionId: 'guest_jenny', id: '233545786628:4@s.whatsapp.net', lid: '193196336382197@lid' };
  const friend = { sessionId: 'guest_friend', id: '233505746530@s.whatsapp.net' };
  const sessions = [host, jenny, friend];

  // A DM with the bot is owned by the host — replies come from the bot.
  assert.equal(hostInChat('228956703830109@lid', false, sessions), true, 'host addressed by LID');
  assert.equal(hostInChat(`${owner}:7@s.whatsapp.net`, false, sessions), true, 'host addressed by number');
  assert.equal(hostInChat('233505746530@s.whatsapp.net', false, sessions), false, 'a friend’s DM is not the bot’s');

  // Groups: whoever the host is a member of.
  const group = '120363412110989065@g.us';
  assert.equal(hostInChat(group, true, sessions, ['228956703830109@lid']), true, 'host is in the group');
  assert.equal(hostInChat(group, true, sessions, ['233505746530@s.whatsapp.net']), false, 'host is not');

  // When the bot isn't there, Jenny's own session answers her.
  assert.equal(jennySessionConnected(sessions), true);
  assert.equal(jennySessionConnected([host, friend]), false, 'no bot, no Jenny session → nobody claims the chat');
});

test('Kay only wakes up when Jenny actually calls his name', () => {
  assert.equal(addressesKay("Kay, what's the time?"), true);
  assert.equal(addressesKay('kay what is the date today'), true);
  assert.equal(addressesKay('Hey KAY! generate an image of a cat'), true);

  assert.equal(addressesKay('okay'), false, '"okay" must never wake Kay');
  assert.equal(addressesKay('kayak trip tomorrow'), false, '"kayak" contains kay but does not call him');
  assert.equal(addressesKay('thanks for the food'), false, 'her ordinary chat stays unanswered');
  assert.equal(addressesKay(''), false);
  assert.equal(addressesKay(null), false);
});

test('the AI can draw pictures, and only Jenny can ask', async () => {
  assert.ok(
    allTools.some((tool) => tool.name === 'generate_image'),
    'generate_image must be registered for the AI',
  );

  const entry = byName.get('ai');
  assert.ok(entry, '.ai must exist');

  const { sent, context } = createHarness('test-ai-ask');
  context.simplified.user_id = '999888777666@s.whatsapp.net';
  await entry.module.handler(context, ['hello']);

  assert.equal(sent.length, 1, 'a stranger gets exactly one refusal');
  assert.match(String(sent[0].payload?.text || ''), /Jenny/i);
});

test('Kay comes with his new toolkit registered', () => {
  const expected = [
    'calculate',
    'get_weather',
    'define_word',
    'translate_text',
    'wikipedia',
    'convert_currency',
    'remember_fact',
    'recall_facts',
  ];
  const names = new Set(allTools.map((tool) => tool.name));
  for (const name of expected) {
    assert.ok(names.has(name), `tool "${name}" must be registered`);
  }
});

test('Kay does maths, and never runs anything else', async () => {
  const entry = allTools.find((tool) => tool.name === 'calculate');
  assert.ok(entry, 'calculate must exist');

  const ok = await entry.execute({ expression: '12 * (4 + 3) - 100/5' }, {} as any);
  assert.equal(ok.success, true);
  assert.equal((ok.data as any).result, 64);

  const nope = await entry.execute({ expression: 'process.exit()' }, {} as any);
  assert.equal(nope.success, false, 'non-maths input must be rejected');
});

test('Kay remembers what Jenny tells him and reads it back', async () => {
  const remember = allTools.find((tool) => tool.name === 'remember_fact');
  const recall = allTools.find((tool) => tool.name === 'recall_facts');
  assert.ok(remember && recall, 'memory tools must exist');

  const fact = `Jenny's test birthday is 4 June ${Date.now()}`;
  const saved = await remember.execute({ fact }, {} as any);
  assert.equal(saved.success, true);

  const back = await recall.execute({}, {} as any);
  assert.equal(back.success, true);
  assert.match(String(back.message), /test birthday/, 'the fact must be readable back');

  const { forgetFact } = await import('../src/utils/kayMemory.js');
  assert.equal(forgetFact(fact), true, 'the test fact must be removable');
});

test('Kay has his Jarvis layer: reminders, news and jokes', () => {
  const expected = ['set_reminder', 'list_reminders', 'cancel_reminder', 'get_news', 'tell_joke'];
  const names = new Set(allTools.map((tool) => tool.name));
  for (const name of expected) {
    assert.ok(names.has(name), `tool "${name}" must be registered`);
  }
});

test('Kay has the open-source fun layer: trivia, lyrics, thesaurus, facts, advice, songs, QR and pets', () => {
  const expected = [
    'get_trivia',
    'get_lyrics',
    'find_synonyms',
    'get_random_fact',
    'get_advice',
    'search_song',
    'generate_qr',
    'random_animal_image',
  ];
  const names = new Set(allTools.map((tool) => tool.name));
  for (const name of expected) {
    assert.ok(names.has(name), `tool "${name}" must be registered`);
  }
});

test('every registered tool has a unique name and a usable definition', () => {
  const names = allTools.map((tool) => tool.name);
  assert.equal(new Set(names).size, names.length, 'tool names must be unique');
  for (const tool of allTools) {
    assert.ok(tool.definition.function.description.length > 10, `${tool.name} needs a description`);
    assert.equal(tool.definition.function.parameters.type, 'object', `${tool.name} needs object params`);
    assert.equal(typeof tool.execute, 'function', `${tool.name} needs an execute function`);
  }
});

test('random fact markdown links are flattened', async () => {
  const { stripMarkdownLinks } = await import('../src/tools/definitions/getRandomFact.js');
  const plain = stripMarkdownLinks('Fact text here ([source](https://example.com/page))');
  assert.equal(plain, 'Fact text here (source)');
});

test('voice notes: mimetype maps to an STT format', async () => {
  const { audioFormatFromMime } = await import('../src/services/speechToText.js');
  assert.equal(audioFormatFromMime('audio/ogg; codecs=opus'), 'ogg');
  assert.equal(audioFormatFromMime('audio/mp4'), 'm4a');
  assert.equal(audioFormatFromMime('audio/mpeg'), 'mp3');
  assert.equal(audioFormatFromMime(undefined), 'ogg');
  assert.equal(audioFormatFromMime('audio/wav'), 'wav');
});

test('voice notes: transcripts parse from both provider shapes', async () => {
  const { parseTranscription } = await import('../src/services/speechToText.js');
  assert.equal(parseTranscription({ text: '  hello kay  ' }), 'hello kay');
  assert.equal(
    parseTranscription({ sentences: [{ text: 'Kay,' }, { text: 'what is the time?' }] }),
    'Kay, what is the time?',
  );
  assert.equal(parseTranscription({}), '');
  assert.equal(parseTranscription(null), '');
  assert.equal(parseTranscription({ text: '   ' }), '');
});

test('reminders are stored, listed and cancelled', async () => {
  const set = allTools.find((tool) => tool.name === 'set_reminder')!;
  const list = allTools.find((tool) => tool.name === 'list_reminders')!;
  const cancel = allTools.find((tool) => tool.name === 'cancel_reminder')!;

  const context = { fromJid: '233545786628@s.whatsapp.net', pushName: 'Jenny' } as any;
  const saved = await set.execute({ text: 'test reminder: check the oven', minutes: 30 }, context);
  assert.equal(saved.success, true);

  const listed = await list.execute({}, context);
  assert.equal(listed.success, true);
  assert.match(String(listed.message), /check the oven/);
  const id = (listed.data as any).reminders.find((r: any) => r.text.includes('check the oven')).id;

  const removed = await cancel.execute({ id }, context);
  assert.equal(removed.success, true);

  const after = await list.execute({}, context);
  assert.ok(!String(after.message).includes('check the oven'), 'cancelled reminder must be gone');
});

test('a due reminder is delivered to its chat', async () => {
  const { addReminder, initReminders, processDueReminders } = await import('../src/utils/reminders.js');

  const sent: Array<{ chatId: string; text: string }> = [];
  await initReminders(async (chatId, text) => {
    sent.push({ chatId, text });
  });

  const added = addReminder({
    chatId: '233545786628@s.whatsapp.net',
    text: 'test due reminder',
    dueAt: Date.now() + 60,
    createdBy: 'Jenny',
  });
  assert.ok(added, 'reminder must be accepted');

  await new Promise((resolve) => setTimeout(resolve, 120));
  await processDueReminders();

  assert.equal(sent.length, 1, 'exactly one delivery');
  assert.equal(sent[0].chatId, '233545786628@s.whatsapp.net');
  assert.match(sent[0].text, /test due reminder/);

  const { listReminders } = await import('../src/utils/reminders.js');
  assert.equal(
    listReminders('233545786628@s.whatsapp.net').filter((r) => r.text === 'test due reminder').length,
    0,
    'fired reminder must be removed',
  );
});

test('news headlines are pulled out of the Google News feed', () => {
  const xml = `<?xml version="1.0"?>
<rss><channel><title>Google News</title>
<item><title><![CDATA[First headline about Ghana]]></title></item>
<item><title>Second headline, plain</title></item>
<item><title><![CDATA[Third headline]]></title></item>
</channel></rss>`;
  const headlines = parseNewsRss(xml, 2);
  assert.equal(headlines.length, 2);
  assert.equal(headlines[0], 'First headline about Ghana');
  assert.ok(!headlines[1].includes('Google News'), 'the feed title is not a story');
});

test('view-once extraction recognises photos, videos and locked voice notes', () => {
  const image = extractViewOnceMedia({
    viewOnceMessageV2: { message: { imageMessage: { viewOnce: true } } },
  });
  assert.equal(image?.mediaType, 'image');

  const video = extractViewOnceMedia({
    viewOnceMessageV2: { message: { videoMessage: { viewOnce: true } } },
  });
  assert.equal(video?.mediaType, 'video');

  const audio = extractViewOnceMedia({
    viewOnceMessageV2: {
      message: { audioMessage: { viewOnce: true, mimetype: 'audio/ogg; codecs=opus', ptt: true } },
    },
  });
  assert.equal(audio?.mediaType, 'audio');
  assert.ok((audio?.message as any)?.audioMessage, 'audio node missing');

  // A plain (non view-once) audio message must not be treated as locked.
  const plainAudio = extractViewOnceMedia({ audioMessage: { mimetype: 'audio/ogg' } });
  assert.equal(plainAudio, null);
});

test('music command is registered with song aliases', () => {
  const music = byName.get('music');
  assert.ok(music);
  assert.deepEqual(music.module.config.aliases, ['song', 'mp3', 'playmusic']);
  assert.equal(music.module.config.category, 'media');
});

test('music searches YouTube first and falls back to SoundCloud', () => {
  const plans = planSearchSources('black sherif Frontline');
  assert.deepEqual(plans.map((plan) => plan.source), ['youtube', 'soundcloud']);
  assert.equal(plans[0].target, 'ytsearch1:black sherif Frontline');
  assert.equal(plans[1].target, 'scsearch5:black sherif Frontline');
});

test('a pasted link is used directly instead of searching', () => {
  const plans = planSearchSources('  https://soundcloud.com/empire/black-sherif-empire-run  ');
  assert.deepEqual(plans, [
    { source: 'url', target: 'https://soundcloud.com/empire/black-sherif-empire-run' },
  ]);
});

test('a command bundled with a sender-key distribution node is still a command', () => {
  // The exact shape WhatsApp delivered for a .vv sent in a group: the sender
  // key node comes first, so "first key wins" reported no command at all.
  const incoming = {
    senderKeyDistributionMessage: { groupId: '120363426848740152@g.us' },
    extendedTextMessage: { text: '.vv' },
  };
  assert.equal(detectMessageType(incoming), 'extendedTextMessage');

  assert.equal(
    detectMessageType({ messageContextInfo: {}, imageMessage: { caption: '' } }),
    'imageMessage',
  );
  assert.equal(detectMessageType({ senderKeyDistributionMessage: {} }), 'senderKeyDistributionMessage');
  assert.equal(detectMessageType({}), null);
  assert.equal(detectMessageType(null), null);
});

test('anti-delete caches group messages that arrive with a sender-key node', () => {
  const chatJid = '120363000000000009@g.us';
  const message = {
    key: {
      remoteJid: chatJid,
      id: 'anti-skdm-1',
      participant: '233500000009@s.whatsapp.net',
      fromMe: false,
    },
    message: {
      senderKeyDistributionMessage: { groupId: chatJid },
      extendedTextMessage: { text: 'this later gets deleted' },
    },
    messageTimestamp: Math.floor(Date.now() / 1000),
    pushName: 'Tester',
  };

  const cached = cacheMessage('anti-skdm-test', message as any);
  assert.ok(cached, 'message with a bundled sender-key node must still be cached');
  assert.equal(cached.type, 'extendedTextMessage');
  assert.equal(cached.text, 'this later gets deleted');
  assert.equal(getCachedMessage('anti-skdm-test', chatJid, 'anti-skdm-1')?.type, 'extendedTextMessage');
});

test('deleted-message details identify people by phone number, never by privacy id', () => {
  const lid = '81501987332185@lid';
  const pn = '233505746530@s.whatsapp.net';

  // WhatsApp puts the phone JID in the alternate field...
  assert.equal(
    senderJidFromKey({ remoteJid: '120363000000000009@g.us', participant: lid, participantAlt: pn }),
    pn,
  );
  assert.equal(senderJidFromKey({ remoteJid: lid, remoteJidAlt: pn }), pn);
  // ...but old records and some clients only have the LID.
  assert.equal(senderJidFromKey({ remoteJid: '120363000000000009@g.us', participant: lid }), lid);

  assert.equal(isLidJid(lid), true);
  assert.equal(isLidJid(pn), false);
  assert.equal(phoneNumberFrom(pn), '233505746530');
  assert.equal(phoneNumberFrom('233505746530:12@s.whatsapp.net'), '233505746530');
  assert.equal(phoneNumberFrom(lid), null, 'a LID must never be shown as a phone number');
  assert.equal(phoneNumberFrom('120363000000000009@g.us'), null);

  const report = formatDeletedReport({
    sessionId: 's',
    chatJid: '120363000000000009@g.us',
    chatName: 'STUDY GROUP',
    messageId: 'm',
    senderJid: pn,
    senderName: 'Maxmilian',
    type: 'extendedTextMessage',
    text: 'hello',
    sentAt: 1_796_784_000,
    deletedAt: 1_796_784_100_000,
  });
  assert.match(report, /📱 \*Number:\* 233505746530/);
  assert.doesNotMatch(report, /81501987332185/);

  // A record that only knows the LID must not invent a phone number.
  const legacy = formatDeletedReport({
    sessionId: 's',
    chatJid: '120363000000000009@g.us',
    chatName: 'STUDY GROUP',
    messageId: 'm2',
    senderJid: lid,
    senderName: 'Maxmilian',
    deletedByJid: lid,
    type: 'conversation',
    text: 'hi',
    sentAt: 1_796_784_000,
    deletedAt: 1_796_784_100_000,
  });
  assert.doesNotMatch(legacy, /81501987332185/);
  assert.doesNotMatch(legacy, /\*Number:\*/);
  assert.doesNotMatch(legacy, /Deleted by/);
});

test('deleted-status reports identify the poster by number, never by privacy id', () => {
  const report = formatStatusReport(
    {
      id: 'st-1',
      posterJid: '233505746530@s.whatsapp.net',
      posterName: 'Ama',
      type: 'image',
      text: 'beach day',
      mediaPath: '/tmp/recovered-status.jpg',
      postedAt: 1_796_784_000,
      savedAt: 1_796_784_100_000,
    },
    1_796_784_300_000,
  );

  assert.match(report, /Deleted status recovered/);
  assert.match(report, /👤 \*Posted by:\* Ama/);
  assert.match(report, /📱 \*Number:\* 233505746530/);
  assert.match(report, /📝 \*Type:\* photo/);
  assert.match(report, /\*Caption:\*/);
  assert.match(report, /> beach day/);
  assert.match(report, /Deleted status.*\n/);
  assert.doesNotMatch(report, /\*Number:\* 81501/);

  // A record that only knows the LID must not invent a phone number.
  const lidOnly = formatStatusReport({
    id: 'st-2',
    posterJid: '81501987332185@lid',
    type: 'text',
    text: 'vanished status',
    postedAt: 1_796_784_000,
    savedAt: 1_796_784_100_000,
  });
  assert.match(lidOnly, /\*Status:\*/);
  assert.doesNotMatch(lidOnly, /81501987332185/);
  assert.doesNotMatch(lidOnly, /\*Number:\*/);
});

test('status descriptions keep media captions and text, and ignore noise', () => {
  assert.deepEqual(describeStatusContent({ imageMessage: { caption: 'hi', mimetype: 'image/jpeg' } }), {
    type: 'image',
    text: 'hi',
    mimetype: 'image/jpeg',
  });
  assert.deepEqual(describeStatusContent({ extendedTextMessage: { text: 'later deleted' } }), {
    type: 'text',
    text: 'later deleted',
  });
  assert.equal(describeStatusContent({ reactionMessage: { text: '❤️' } }), undefined);
  assert.equal(describeStatusContent({ protocolMessage: { type: 0 } }), undefined);
  assert.equal(describeStatusContent(undefined), undefined);
});

test('a text status is kept so its deletion can still be reported', async () => {
  const status = {
    key: {
      id: 'status-text-1',
      remoteJid: 'status@broadcast',
      participant: '81501987332185@lid',
      participantAlt: '233505746530@s.whatsapp.net',
    },
    message: { extendedTextMessage: { text: 'later deleted' } },
    messageTimestamp: Math.floor(Date.now() / 1000),
    pushName: 'Ama',
  };

  try {
    const saved = await cacheStatus({} as any, 'status-test', status as any);
    assert.ok(saved, 'the status is saved');
    assert.equal(saved!.type, 'text');
    assert.equal(saved!.text, 'later deleted');
    assert.equal(saved!.posterJid, '233505746530@s.whatsapp.net', 'the phone JID is preferred');
    assert.equal(getStatusRecord('status-text-1')?.text, 'later deleted');

    // The same status delivered to another linked session is not saved twice.
    const again = await cacheStatus({} as any, 'status-test-2', status as any);
    assert.equal(again?.savedAt, saved!.savedAt);
  } finally {
    forgetStatus('status-text-1');
  }
});

test('anti-delete caches the phone JID from a LID-addressed group message', () => {
  const chatJid = '120363000000000010@g.us';
  const message = {
    key: {
      remoteJid: chatJid,
      id: 'lid-sender-1',
      participant: '81501987332185@lid',
      participantAlt: '233505746530@s.whatsapp.net',
      fromMe: false,
    },
    message: { conversation: 'deleted later' },
    messageTimestamp: Math.floor(Date.now() / 1000),
    pushName: 'Maxmilian',
  };

  const cached = cacheMessage('lid-sender-test', message as any);
  assert.ok(cached);
  assert.equal(cached.senderJid, '233505746530@s.whatsapp.net');
});

test('download failures are explained to the user, not dumped raw', () => {
  const botCheck = new Error(
    "ERROR: [youtube] abc: Sign in to confirm you're not a bot. Use --cookies-from-browser",
  );
  assert.equal(classifyYtDlpFailure(botCheck), 'bot-check');
  assert.match(describeYtDlpFailure(botCheck), /YouTube is blocking downloads/);

  const drm = { stderr: 'ERROR: [soundcloud] 123: This video is DRM protected' };
  assert.equal(classifyYtDlpFailure(drm), 'drm');
  assert.match(describeYtDlpFailure(drm), /DRM-protected/);

  assert.equal(classifyYtDlpFailure({ stderr: 'ERROR: Private video' }), 'private');
  assert.equal(classifyYtDlpFailure(new Error('Unsupported URL: nope')), 'unsupported');
  assert.match(describeYtDlpFailure(new Error('something odd')), /Could not download that track/);
});

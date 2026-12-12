import { readFileSync, existsSync } from 'fs';
import { join } from 'path';
import { fileURLToPath } from 'url';
import { dirname } from 'path';
import dotenv from 'dotenv';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

export interface BotConfig {
  ownerNumbers: string[];
  /** The only number allowed to switch Kay (the AI) on — Jenny */
  jennyNumbers: string[];
  /**
   * Jenny's privacy ids (LIDs). WhatsApp often addresses her by LID instead of
   * her number, and no LID can ever equal a phone number, so the ids are
   * listed here and matched as identities of their own.
   */
  jennyLids: string[];
  prefixes: string[];
  maintenance: boolean;
  maintenanceMessage?: string;
  /** Only respond to commands sent from the bot's own WhatsApp account */
  selfOnly: boolean;
  /** Commands other people may use (canonical names, see .menu) */
  publicCommands: string[];
  /** Whether other people may use those commands in groups too (default: DMs only) */
  publicInGroups: boolean;
}

let config: BotConfig | null = null;

/** "a, b ,c" → ["a","b","c"] (empty entries dropped). */
function listFrom(value?: string | null): string[] {
  return (value || '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export function loadConfig(): BotConfig {
  if (config !== null) {
    return config;
  }

  // Default config
  const defaultConfig: BotConfig = {
    ownerNumbers: [],
    jennyNumbers: [],
    jennyLids: [],
    prefixes: ['.'],
    maintenance: false,
    maintenanceMessage: '🔧 Bot is under maintenance. Please try again later.',
    selfOnly: false,
    publicCommands: [],
    publicInGroups: false,
  };

  // config.json is optional (the production image ships the app without it and
  // configures everything through the platform environment instead).
  const configPath = join(__dirname, '../../config.json');
  let fromFile: BotConfig = defaultConfig;

  if (existsSync(configPath)) {
    try {
      const configData = JSON.parse(readFileSync(configPath, 'utf-8'));
      fromFile = {
        ownerNumbers: configData.ownerNumbers || defaultConfig.ownerNumbers,
        jennyNumbers: configData.jennyNumbers || defaultConfig.jennyNumbers,
        jennyLids: configData.jennyLids || defaultConfig.jennyLids,
        prefixes: configData.prefixes || defaultConfig.prefixes,
        maintenance: configData.maintenance ?? defaultConfig.maintenance,
        maintenanceMessage: configData.maintenanceMessage || defaultConfig.maintenanceMessage,
        selfOnly: configData.selfOnly ?? (process.env.SELF_ONLY === 'true'),
        publicCommands: (configData.publicCommands || []).map((c: string) => c.toLowerCase()),
        publicInGroups: configData.publicInGroups ?? false,
      };
    } catch (error) {
      console.error('❌ [BotConfig] Failed to load config.json:', error);
    }
  }

  // Environment overrides win, and are the only source when config.json is not
  // shipped. Lists are merged (a value present in either place stays valid) so
  // that an environment file can never silently drop Jenny or the owner;
  // switches take the environment value when it is set.
  const env = process.env;
  const mergeList = (fromConfig: string[], fromEnv?: string): string[] =>
    Array.from(new Set([...fromConfig, ...listFrom(fromEnv)]));
  const pickBool = (fromConfig: boolean, fromEnv?: string): boolean =>
    fromEnv !== undefined ? fromEnv === 'true' : fromConfig;

  config = {
    ownerNumbers: mergeList(fromFile.ownerNumbers, env.OWNER_NUMBERS),
    jennyNumbers: mergeList(fromFile.jennyNumbers, env.JENNY_NUMBERS),
    jennyLids: mergeList(fromFile.jennyLids, env.JENNY_LIDS),
    prefixes: mergeList(fromFile.prefixes, env.PREFIXES),
    maintenance: pickBool(fromFile.maintenance, env.MAINTENANCE),
    maintenanceMessage: env.MAINTENANCE_MESSAGE || fromFile.maintenanceMessage,
    selfOnly: pickBool(fromFile.selfOnly, env.SELF_ONLY),
    publicCommands: mergeList(fromFile.publicCommands, env.PUBLIC_COMMANDS).map((c) =>
      c.toLowerCase(),
    ),
    publicInGroups: pickBool(fromFile.publicInGroups, env.PUBLIC_IN_GROUPS),
  };

  console.log(
    `⚙️ [BotConfig] source=${existsSync(configPath) ? 'config.json+env' : 'env only'} ` +
      `owner=${config.ownerNumbers.join(',') || '-'} ` +
      `jenny=${config.jennyNumbers.join(',') || '-'} ` +
      `jennyLids=${config.jennyLids.join(',') || '-'} ` +
      `prefixes=${config.prefixes.join('|') || '-'} selfOnly=${config.selfOnly}`,
  );

  return config;
}

export function getOwnerNumbers(): string[] {
  return loadConfig().ownerNumbers;
}

export function getPrefixes(): string[] {
  return loadConfig().prefixes;
}

export function isOwner(jid: string): boolean {
  const ownerNumbers = getOwnerNumbers();
  return ownerNumbers.some(owner => jid.includes(owner) || owner.includes(jid));
}

/** Digits of the user part of a JID (or of a bare number): "233…:12@lid" → "" for LIDs. */
function digitsOf(value?: string | null): string {
  if (!value) return '';
  const user = value.split('@')[0].split(':')[0];
  return user.replace(/\D/g, '');
}

/**
 * True for Jenny — the only person allowed to switch Kay on.
 * Accepts a phone-number JID (with or without a device suffix), a bare
 * number, or one of her configured privacy ids (LIDs), because WhatsApp
 * often addresses her by LID and a LID is never equal to her number.
 */
export function isJenny(jid?: string | null): boolean {
  if (!jid) return false;
  const cfg = loadConfig();

  const user = jid.split('@')[0].split(':')[0].toLowerCase();
  if (user && cfg.jennyLids.some((lid) => lid.split('@')[0].split(':')[0].toLowerCase() === user)) {
    return true;
  }

  const sender = digitsOf(jid);
  if (!sender) return false;
  return cfg.jennyNumbers
    .map(digitsOf)
    .filter(Boolean)
    .some((n) => sender === n || sender.endsWith(n));
}

/**
 * True when the WhatsApp account a session is logged in as belongs to the
 * bot owner (one of ownerNumbers). Only such "host" sessions get full access;
 * sessions other people link through the web app are "guest" sessions.
 */
export function isOwnerAccount(socketUserId?: string | null): boolean {
  if (!socketUserId) return false;
  const number = socketUserId.split(':')[0].split('@')[0];
  if (!number) return false;
  return getOwnerNumbers().some((o) => o.split('@')[0] === number);
}

/**
 * Commands that control the bot or the computer it runs on. Only the host
 * owner (ownerNumbers) may run these, never accounts linked through the web:
 *  eval/exec run code on this machine; the session commands touch everyone's
 *  sessions; premium/user change or list other people's data.
 */
export const HOST_ONLY_COMMANDS = [
  'eval', 'exec',
  'create_session', 'disconnect_session', 'list_sessions',
  'premium', 'user',
];

export function getPublicCommands(): string[] {
  return loadConfig().publicCommands;
}

export function isPublicInGroups(): boolean {
  return loadConfig().publicInGroups;
}

export function isSelfOnly(): boolean {
  return loadConfig().selfOnly;
}

export function isMaintenance(): boolean {
  return loadConfig().maintenance;
}

export function getMaintenanceMessage(): string {
  return loadConfig().maintenanceMessage || '🔧 Bot is under maintenance. Please try again later.';
}

export default {
  loadConfig,
  getOwnerNumbers,
  getPrefixes,
  isOwner,
  isJenny,
  isMaintenance,
  getMaintenanceMessage,
};

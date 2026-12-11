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

export function loadConfig(): BotConfig {
  if (config !== null) {
    return config;
  }

  // Default config
  const defaultConfig: BotConfig = {
    ownerNumbers: [],
    jennyNumbers: [],
    prefixes: ['.'],
    maintenance: false,
    maintenanceMessage: '🔧 Bot is under maintenance. Please try again later.',
    selfOnly: false,
    publicCommands: [],
    publicInGroups: false,
  };

  // Try to load from config.json
  const configPath = join(__dirname, '../../config.json');

  if (existsSync(configPath)) {
    try {
      const configData = JSON.parse(readFileSync(configPath, 'utf-8'));
      config = {
        ownerNumbers: configData.ownerNumbers || defaultConfig.ownerNumbers,
        jennyNumbers: configData.jennyNumbers || defaultConfig.jennyNumbers,
        prefixes: configData.prefixes || defaultConfig.prefixes,
        maintenance: configData.maintenance ?? defaultConfig.maintenance,
        maintenanceMessage: configData.maintenanceMessage || defaultConfig.maintenanceMessage,
        selfOnly: configData.selfOnly ?? (process.env.SELF_ONLY === 'true'),
        publicCommands: (configData.publicCommands || []).map((c: string) => c.toLowerCase()),
        publicInGroups: configData.publicInGroups ?? false,
      };
      return config;
    } catch (error) {
      console.error('❌ [BotConfig] Failed to load config.json:', error);
    }
  }

  // Fallback to environment variables
  const ownerNumbersEnv = process.env.OWNER_NUMBERS || '';
  const prefixesEnv = process.env.PREFIXES || '.';

  config = {
    ownerNumbers: ownerNumbersEnv.split(',').map(n => n.trim()).filter(n => n.length > 0),
    jennyNumbers: (process.env.JENNY_NUMBERS || '').split(',').map(n => n.trim()).filter(n => n.length > 0),
    prefixes: prefixesEnv.split(',').map(p => p.trim()).filter(p => p.length > 0),
    maintenance: process.env.MAINTENANCE === 'true',
    maintenanceMessage: process.env.MAINTENANCE_MESSAGE || defaultConfig.maintenanceMessage,
    selfOnly: process.env.SELF_ONLY === 'true',
    publicCommands: (process.env.PUBLIC_COMMANDS || '').split(',').map(c => c.trim().toLowerCase()).filter(Boolean),
    publicInGroups: process.env.PUBLIC_IN_GROUPS === 'true',
  };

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
 * Accepts a phone-number JID (with or without a device suffix) or a bare
 * number. Privacy ids (LIDs) never match: pass the alternate phone JID.
 */
export function isJenny(jid?: string | null): boolean {
  const sender = digitsOf(jid);
  if (!sender) return false;
  return loadConfig().jennyNumbers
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

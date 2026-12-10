import type { CommandModule } from '../../types/index.js';
import { writeLoveNote } from '../../services/jennyWriter.js';

/**
 * A private little command for Jenny. It is intentionally hidden from the help
 * menu: it exists for one person, not as a feature of the bot.
 */
const SWEET_NOTES = [
  'Jenny, if I had to pick a favourite part of my day, it would be every moment that has you in it. ❤️',
  'Some people chase the sunshine. I just look for you, Jenny — you are warmer than it anyway. ☀️',
  'Jenny, you are the calm in my noisy world and the best “good morning” I could ever ask for.',
  'Of all the things I have ever been lucky about, Jenny, loving you is the one I am proudest of. 💛',
  'My favourite place is not a place at all, Jenny — it is wherever you are laughing next to me.',
  'Every love song finally makes sense now that it is you, Jenny. 🎶',
  'If forever had a face, Jenny, it would look a lot like yours.',
  'Jenny, you did not just make my day better — you made my whole life better the day you walked into it.',
  'I do not need a special occasion to tell you this, Jenny: you are my favourite hello and my hardest goodbye. 🌙',
  'Jenny, whatever the world throws at us, I am glad I get to face it with you beside me. Always.',
];

const LOVE = ['💖', '❤️', '🌹', '💕', '💘', '🥰', '😘', '💞', '💝', '💐'];

/** Three random love emojis, so no two replies look exactly the same. */
function affection(): string {
  return Array.from({ length: 3 }, () => LOVE[Math.floor(Math.random() * LOVE.length)]).join(' ');
}

/** Swap seams for tests: the AI writer can be replaced with a stub. */
export const jennyInternals = {
  write: writeLoveNote,
};

const jennyCmd: CommandModule = {
  config: {
    name: 'jenny',
    description: 'Say something sweet to Jenny',
    usage: '.jenny',
    category: 'tools',
    // Not part of the public menu; see the note above.
    hidden: true,
  },
  handler: async function (context, _args: string[]): Promise<void> {
    // Prefer a freshly written note; keep the curated list for the days the
    // model is down, rate-limited or not configured yet.
    const written = await jennyInternals.write().catch(() => null);
    const note = written || SWEET_NOTES[Math.floor(Math.random() * SWEET_NOTES.length)];

    await context.socket.sendMessage(context.fromJid, {
      text: `${affection()}\n\n${note}\n\n${affection()}`,
    });
  },
};

export default jennyCmd;

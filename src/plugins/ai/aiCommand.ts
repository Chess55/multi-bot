import type { WASocket } from "@whiskeysockets/baileys";
import type { CommandModule } from "../../types/index.js";
import type { ToolContext } from "../../types/tools.js";
import { join } from "path";
import aiService, { AIService } from "../../services/aiService.js";
import { isOwner, isOwnerAccount, isJenny } from "../../config/botConfig.js";
import { isOwnerAddress } from "../../utils/owner.js";
import { isJennyAddress } from "../../utils/jenny.js";
import { buildMenuCaption, sendImageWithCaption } from "../basic/help.js";
import { getSystemPrompt } from "../../services/systemPrompt.js";
import { stripToolCallArtifacts } from "../../utils/toolCallFilter.js";
import {
  isAIModeEnabledSync,
  setAIModeEnabled,
} from "../../services/aiModePersistence.js";

const AICommand: CommandModule = {
  config: {
    name: "ai",
    aliases: ["ask", "chatai", "aioff", "aion"],
    description: "Enable AI mode for chat",
    usage: ".ai <question>",
    category: "ai",
  },
  onLoad() {
    console.log("✅ AI Command loaded");
  },
  handler: async function (context, args: string[]): Promise<void> {
    const userId = context.simplified?.user_id || context.fromJid;

    // Jenny may be addressed by phone number or by privacy id (LID) — DMs
    // now arrive as a LID — and on her own linked session she is the sender
    // (fromMe), not the chat peer, so her own number counts too.
    const fromJenny = await isJennyAddress(
      context.socket,
      [userId, context.simplified?.phoneJid, context.fromJid],
      { fromMe: context.fromMe, selfJid: context.socket?.user?.id },
    );

    // The bot owner may switch Kay on too, next to Jenny. On the host session
    // the owner is the sender (fromMe), so the logged-in account decides;
    // elsewhere his message may arrive as an incoming DM from his privacy id
    // (LID), so the id is resolved before it is compared.
    const fromOwner = await isOwnerAddress(
      context.socket,
      [context.simplified?.user_id, context.simplified?.phoneJid, context.fromJid],
      { fromMe: context.fromMe, selfJid: context.socket?.user?.id },
    );

    if (args[0]?.toLowerCase() === "on") {
      // Kay is Jenny's — her number and the owner may switch him on.
      if (!fromJenny && !fromOwner) {
        await context.socket.sendMessage(context.fromJid, {
          text: "🔒 Only Jenny or the bot owner can switch Kay on.",
        });
        return;
      }
      await setAIModeEnabled(userId, true);

      // Kay's unlock card: his picture carrying the full command list in the
      // caption (same vertical, backtick-free list as .menu — built by
      // buildMenuCaption so both can never drift apart).
      const prefix = context.simplified?.matchedPrefix || context.simplified?.prefix || '.';
      const pm = context.pluginManager;
      if (pm) {
        const greeting = fromJenny
          ? "✅ *AI mode ON* — I'm all yours, Jenny 💕"
          : "✅ *AI mode ON* — Ready when you are, boss 💪";
        const caption = buildMenuCaption(pm, isOwner(userId) || fromOwner, prefix, (count) =>
          `${greeting}\n${count} commands · prefix ${prefix}\nJust call my name (Kay) and talk to me anytime 🥰`,
        );
        await sendImageWithCaption(
          context.socket,
          context.fromJid,
          join(process.cwd(), 'public', 'kay.jpg'),
          caption,
        );
      } else {
        await context.socket.sendMessage(context.fromJid, {
          text: "✅ AI mode ON! All messages will be handled by Kay.\n\nUse .aioff to disable AI mode.",
        });
      }
      return;
    }

    if (args[0]?.toLowerCase() === "off") {
      aiService.clearConversation(userId);
      await setAIModeEnabled(userId, false);
      await context.socket.sendMessage(context.fromJid, {
        text: "❌ AI mode OFF. Back to normal command mode.",
      });
      return;
    }

    if (args[0]?.toLowerCase() === "model" && args[1]) {
      if (!isOwner(userId) && !fromOwner) {
        await context.socket.sendMessage(context.fromJid, {
          text: "❌ Only the owner can change the AI model.",
        });
        return;
      }
      const model = args.slice(1).join(" ");
      aiService.setModel(model);
      await context.socket.sendMessage(context.fromJid, {
        text: `✅ AI model changed to: ${model}`,
      });
      return;
    }

    if (args[0]?.toLowerCase() === "clear") {
      aiService.clearConversation(userId);
      await context.socket.sendMessage(context.fromJid, {
        text: "🧹 Percakapan AI dibersihkan.",
      });
      return;
    }

    if (args[0]?.toLowerCase() === "models") {
      const provider = aiService.getProvider();
      let models: string[] = [];
      let info = "";

      if (provider === "ollama") {
        models = await AIService.listOllamaModels();
        if (models.length === 0) {
          info =
            "\n\n⚠️ Cannot connect to Ollama. Make sure Ollama is running and `OLLAMA_BASE_URL` is correct.";
        }
        info +=
          "\n\nUse `.ai model <model name>` to change (owner only).";
      } else if (provider === "openai" || provider === "other") {
        // OpenAI-compatible custom API — try to fetch from endpoint /models
        models = await AIService.getAvailableModels(provider);
        if (models.length === 0) {
          info =
            "\n\n⚠️ Cannot fetch model list from API. Set model manually with `.ai model <model name>`.";
        } else {
          info =
            "\n\nUse `.ai model <model name>` to change (owner only).";
        }
      } else {
        // openrouter
        models = await AIService.getAvailableModels("openrouter");
        if (models.length === 0) {
          models = AIService.getAvailableOpenRouterModels();
        }
        info =
          "\n\nGunakan `.ai model <nama model>` untuk mengganti (hanya owner).";
      }

      const modelList = models.map((m: string) => `• ${m}`).join("\n");
      await context.socket.sendMessage(context.fromJid, {
        text: `🤖 *Model ${provider.toUpperCase()} yang Tersedia:*\n\n${modelList}\n\nModel saat ini: ${aiService.getModel()}${info}`,
      });
      return;
    }

    // Kay only ever takes instructions from Jenny and the bot owner.
    if (!fromJenny && !fromOwner) {
      await context.socket.sendMessage(context.fromJid, {
        text: "🔒 Kay only takes instructions from Jenny and the bot owner.",
      });
      return;
    }

    if (!aiService.isConfigured()) {
      await context.socket.sendMessage(context.fromJid, {
        text: "❌ AI service belum dikonfigurasi. Hubungi owner bot.",
      });
      return;
    }

    const question = args.join(" ");

    if (!question) {
      await context.socket.sendMessage(context.fromJid, {
        text: `📖 *Cara Penggunaan AI:*

• ${context.simplified?.prefix || "."}ai on - Aktifkan mode AI (Jenny atau owner)
• ${context.simplified?.prefix || "."}ai off - Nonaktifkan mode AI
• ${context.simplified?.prefix || "."}ai <pertanyaan> - Tanya AI langsung
• ${context.simplified?.prefix || "."}ai clear - Bersihkan percakapan
${isOwner(userId) ? `• ${context.simplified?.prefix || "."}ai model <nama model> - Ganti model AI (hanya owner)` : ""}

🔹 Mode AI aktif: ${isAIModeEnabledSync(userId) ? "Ya" : "Tidak"}`,
      });
      return;
    }

    await context.socket.sendPresenceUpdate("composing", context.fromJid);

    try {
      const toolContext: ToolContext = {
        socket: context.socket,
        fromJid: context.fromJid,
        sessionId: userId,
        pushName: context.simplified?.pushName ?? undefined,
        userMessage: question,
      };

      let responseBuffer = "";
      await aiService.chatWithTools(
        userId,
        question,
        getSystemPrompt(fromJenny ? "jenny" : fromOwner ? "owner" : "guest"),
        (chunk) => {
          if (chunk.done) return;
          if (chunk.phase === "progress") return; // jangan tangkap ack sebagai final
          if (chunk.content) {
            responseBuffer = chunk.content;
          }
        },
        toolContext,
      );

      await context.socket.sendPresenceUpdate("paused", context.fromJid);

      const safeResponse = stripToolCallArtifacts(responseBuffer);
      if (safeResponse) {
        await context.socket.sendMessage(context.fromJid, {
          text: safeResponse,
        });
      }
    } catch (error: any) {
      await context.socket.sendPresenceUpdate("paused", context.fromJid);
      await context.socket.sendMessage(context.fromJid, {
        text: `❌ Error: ${error.message}`,
      });
    }
  },
};

/**
 * Periksa apakah AI mode aktif untuk user tertentu.
  * Uses node-cache (sync) — no DB hit. Cache is populated at startup
 * (via initAIModePersistence) dan di-update write-through saat toggle.
 */
export function isAIModeEnabled(userId: string): boolean {
  return isAIModeEnabledSync(userId);
}

export function getAIMode(userId: string): "single" | "chat" {
  return "chat";
}

export function handleAIMessage(
  userId: string,
  message: string,
): Promise<string> {
  const audience = isJenny(userId) ? "jenny" : isOwner(userId) ? "owner" : "guest";
  return aiService.chat(userId, message, getSystemPrompt(audience));
}

export function clearAISession(userId: string): void {
  aiService.clearConversation(userId);
  setAIModeEnabled(userId, false);
}

export default AICommand;

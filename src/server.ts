import express, { type Express, type Request, type Response, type NextFunction } from 'express';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import QRCode from 'qrcode';
import sessionManager from './session/sessionManager.js';
import { createSession, getAllSessions } from './session/sessionHelper.js';
import { setSessionPlatform } from './services/linkPlatform.js';
import prisma from './database/prisma.js';
import { log } from './utils/logger.js';
import { memorySnapshot } from './utils/memoryGuard.js';
import { sampleLiveAllocations } from './utils/heapProbe.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app: Express = express();
const PORT = Number(process.env.PORT) || 3000;

// Sessions people create from the public page get this prefix + a random id.
const GUEST_PREFIX = 'guest_';
// How many linked guest accounts the bot will run at once.
const MAX_GUEST_SESSIONS = Number(process.env.MAX_GUEST_SESSIONS || 20);
// A guest has this long to finish linking before the attempt is thrown away.
const LINK_TIMEOUT_MS = 3 * 60 * 1000;

// Behind a proxy, trust it so req.ip is the visitor's real address (used for
// rate limiting). On Railway that is its edge proxy (one hop); locally it is
// the tunnel on localhost.
app.set('trust proxy', process.env.RAILWAY_ENVIRONMENT ? 1 : 'loopback');
app.use(express.json({ limit: '10kb' }));
const publicDir = path.join(__dirname, '../public');
app.use(express.static(publicDir));

app.get('/', (_req, res) => {
  res.sendFile(path.join(publicDir, 'index.html'));
});

// ─── Helpers ──────────────────────────────────────────────────────────────

const isGuestId = (id: string) => /^guest_[a-f0-9]{16}$/.test(id);

// Link attempts started from the web page and still within their time limit.
// (While WhatsApp restarts the connection right after linking, the session is
// briefly missing from the session list; this keeps polling from saying
// "expired" during that moment.)
const linkAttempts = new Set<string>();
// Phone number each pairing-code attempt was started for.
const attemptPhone = new Map<string, string>();

/**
 * Remove a link attempt that was never completed. Only removes sessions that
 * are not connected, so a linked account is never touched.
 */
async function dropAttempt(sessionId: string, why: string) {
  linkAttempts.delete(sessionId);
  attemptPhone.delete(sessionId);
  if (sessionManager.isConnected(sessionId)) return;
  log.info(`🧹 [Web] Removing unfinished link attempt ${sessionId} (${why})`);
  await sessionManager.purgeSession(sessionId).catch(() => {});
}

/** Simple in-memory rate limit: `max` hits per `windowMs` per IP and key. */
const hits = new Map<string, number[]>();
function rateLimit(key: string, max: number, windowMs: number) {
  return (req: Request, res: Response, next: NextFunction) => {
    const id = `${key}:${req.ip}`;
    const now = Date.now();
    const recent = (hits.get(id) || []).filter((t) => now - t < windowMs);
    if (recent.length >= max) {
      return res.status(429).json({ error: 'Too many attempts. Please wait a few minutes and try again.' });
    }
    recent.push(now);
    hits.set(id, recent);
    next();
  };
}
setInterval(() => {
  const now = Date.now();
  for (const [id, times] of hits) {
    if (times.every((t) => now - t > 60 * 60 * 1000)) hits.delete(id);
  }
}, 10 * 60 * 1000).unref();

/** Admin routes need the ADMIN_PASSWORD from .env in the x-admin-password header. */
function requireAdmin(req: Request, res: Response, next: NextFunction) {
  const expected = process.env.ADMIN_PASSWORD;
  if (!expected) {
    return res.status(503).json({ error: 'Admin is disabled. Set ADMIN_PASSWORD in .env and restart the bot.' });
  }
  const given = String(req.header('x-admin-password') || '');
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  if (!crypto.timingSafeEqual(a, b)) {
    return res.status(401).json({ error: 'Wrong admin password' });
  }
  next();
}

async function sessionState(sessionId: string) {
  if (sessionManager.isConnected(sessionId)) return { connected: true };
  const pairingCode = sessionManager.getPairingCode(sessionId);
  const qr = sessionManager.getQR(sessionId);
  return {
    connected: false,
    pairingCode: pairingCode || null,
    qr: qr ? await QRCode.toDataURL(qr, { width: 256, margin: 2 }) : null,
  };
}

/** Throw away a guest link attempt that was never completed. */
function scheduleLinkTimeout(sessionId: string) {
  linkAttempts.add(sessionId);
  setTimeout(async () => {
    if (!linkAttempts.has(sessionId)) return; // already replaced or removed
    await dropAttempt(sessionId, 'expired');
  }, LINK_TIMEOUT_MS).unref();
}

// ─── Public routes ────────────────────────────────────────────────────────

app.get('/api/status', (_req, res) => {
  res.json({ status: 'online', bot: process.env.BOT_NAME || 'Bot' });
});

app.get('/api/stats', async (_req, res) => {
  try {
    const sessions = await getAllSessions();
    const connected = Array.from(sessions.keys()).filter((id) => sessionManager.isConnected(id)).length;
    res.json({
      activeSessions: connected,
      totalUsers: 0,
      totalMessages: 0,
      uptime: Math.floor(process.uptime()),
      memory: memorySnapshot(),
    });
  } catch {
    res.status(500).json({ error: 'Failed to get stats' });
  }
});

/**
 * Start linking a WhatsApp account. Body: { phoneNumber?: string }
 * With a phone number we return an 8-character pairing code; without one the
 * page polls /api/link/:id for a QR code to scan.
 */
app.post('/api/link', rateLimit('link', 5, 10 * 60 * 1000), async (req, res) => {
  try {
    const raw = typeof req.body?.phoneNumber === 'string' ? req.body.phoneNumber : '';
    const business = req.body?.business === true || req.body?.business === 'true';
    const phone = raw.replace(/[^0-9]/g, '');
    if (raw && (phone.length < 8 || phone.length > 15)) {
      return res.status(400).json({ error: 'Enter your full number with country code, e.g. 233501234567' });
    }

    // A new attempt replaces any unfinished one from the same person: the
    // previous attempt from this browser, and any pending code for this number.
    // Two pending pairings for one number would fight each other.
    const previous = typeof req.body?.previousSessionId === 'string' ? req.body.previousSessionId : '';
    for (const id of Array.from(linkAttempts)) {
      const samePhone = phone && attemptPhone.get(id) === phone;
      if (id === previous || samePhone) {
        await dropAttempt(id, id === previous ? 'replaced by a new attempt' : `new code requested for ${phone}`);
      }
    }

    const guestCount = sessionManager.getSessionIds().filter((id) => id.startsWith(GUEST_PREFIX)).length;
    if (guestCount >= MAX_GUEST_SESSIONS) {
      return res.status(503).json({ error: 'The bot is full right now. Please try again later.' });
    }

    const sessionId = GUEST_PREFIX + crypto.randomBytes(8).toString('hex');
    setSessionPlatform(sessionId, business ? 'business' : 'android');
    await createSession(sessionId, true);
    scheduleLinkTimeout(sessionId);
    if (phone) attemptPhone.set(sessionId, phone);
    log.info(`🔗 [Web] New link attempt ${sessionId} (${business ? 'Android Business' : 'Android'}${phone ? ', pairing code' : ', QR'})`);

    if (phone) {
      const code = await sessionManager.requestPairingCode(sessionId, phone);
      if (!code) {
        await dropAttempt(sessionId, 'no pairing code');
        return res.status(500).json({ error: 'Could not get a pairing code. Try again, or use the QR code.' });
      }
      return res.json({ sessionId, pairingCode: code });
    }

    res.json({ sessionId });
  } catch (error) {
    log.error('[Web] /api/link failed:', error as object);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

/** Poll the state of your own link attempt (only guest ids, which are unguessable). */
app.get('/api/link/:sessionId', rateLimit('poll', 120, 60 * 1000), async (req, res) => {
  const { sessionId } = req.params;
  if (!isGuestId(sessionId)) return res.status(404).json({ error: 'Not found' });
  const known = linkAttempts.has(sessionId) || sessionManager.getSessionIds().includes(sessionId);
  if (!known) return res.json({ expired: true });
  res.json(await sessionState(sessionId));
});

// ─── Admin routes (need ADMIN_PASSWORD) ───────────────────────────────────

app.post('/api/admin/login', rateLimit('admin', 10, 15 * 60 * 1000), requireAdmin, (_req, res) => {
  res.json({ ok: true });
});

/** Admin: memory diagnostics; ?sampleMs=8000 adds a live-allocation profile. */
app.get('/api/admin/mem', requireAdmin, async (req, res) => {
  try {
    const sampleMs = Math.min(30_000, Math.max(1000, Number(req.query.sampleMs) || 0));
    const payload: any = { memory: memorySnapshot(), uptime: Math.floor(process.uptime()) };
    if (sampleMs > 0) payload.heapSample = await sampleLiveAllocations(sampleMs);
    res.json(payload);
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'memory probe failed' });
  }
});

app.get('/api/sessions', requireAdmin, async (_req, res) => {
  try {
    const live = sessionManager.getSessionIds();
    const dbSessions = await prisma.waSession.findMany().catch(() => []);
    const ids = new Set<string>([...dbSessions.map((s: any) => s.sessionId as string), ...live]);
    const byId = new Map<string, any>(dbSessions.map((s: any) => [s.sessionId, s]));

    const sessionList = Array.from(ids).map((id) => {
      const s = byId.get(id);
      return {
        sessionId: id,
        guest: id.startsWith(GUEST_PREFIX),
        status: sessionManager.isConnected(id) ? 'connected' : s?.status || (id.startsWith(GUEST_PREFIX) ? 'linking' : 'unknown'),
        phoneNumber: s?.phoneNumber || null,
        lastConnectedAt: s?.lastConnectedAt || null,
        isAlive: sessionManager.isConnected(id),
      };
    });

    res.json({ sessions: sessionList });
  } catch {
    res.status(500).json({ error: 'Failed to list sessions' });
  }
});

/** Admin: show a QR for an existing (e.g. your own) session that needs relinking. */
app.get('/api/qr/:sessionId', requireAdmin, async (req, res) => {
  res.json(await sessionState(req.params.sessionId));
});

/** Admin: remove a session completely (unlinks it from that phone too). */
app.delete('/api/sessions/:sessionId', requireAdmin, async (req, res) => {
  try {
    const { sessionId } = req.params;
    await sessionManager.purgeSession(sessionId, true);
    log.info(`🗑️ [Web] Admin removed session ${sessionId}`);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: `Failed to remove session: ${error}` });
  }
});

app.get('/api/*', (_req, res) => {
  res.status(404).json({ error: 'Not found' });
});

app.get('*', (_req, res) => {
  res.sendFile(path.join(publicDir, 'index.html'));
});

try {
  app.listen(PORT, '0.0.0.0', () => {
    log.info(`🌐 Web server running on port ${PORT}`);
  });
} catch (err) {
  log.error(`❌ Failed to start web server:`, err as object);
}

export default app;

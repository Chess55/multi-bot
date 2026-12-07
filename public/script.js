let currentSession = null;
let pollInterval = null;
let musicPlaying = false;
let prevStats = { sessions: 0, users: 0, messages: 0 };

// ── Particles ──────────────────────────────────────────
function createParticles() {
    const container = document.createElement('div');
    container.className = 'particles';
    document.body.appendChild(container);
    for (let i = 0; i < 30; i++) {
        const p = document.createElement('div');
        p.className = 'particle';
        p.style.left = Math.random() * 100 + '%';
        p.style.animationDuration = (8 + Math.random() * 12) + 's';
        p.style.animationDelay = Math.random() * 10 + 's';
        p.style.width = p.style.height = (1 + Math.random() * 3) + 'px';
        p.style.opacity = 0.2 + Math.random() * 0.4;
        container.appendChild(p);
    }
}

// ── Animated Title ─────────────────────────────────────
function animateTitle() {
    const words = [
        { el: document.getElementById('wordLight'), text: 'LIGHT', startDelay: 0 },
        { el: document.getElementById('wordYagami'), text: 'YAGAMI', startDelay: 500 }
    ];
    words.forEach(({ el, text, startDelay }) => {
        if (!el) return;
        el.innerHTML = '';
        text.split('').forEach((ch, i) => {
            const span = document.createElement('span');
            span.className = ch === ' ' ? 'letter space' : 'letter';
            span.textContent = ch;
            span.style.animationDelay = `${startDelay + i * 0.08}s`;
            el.appendChild(span);
        });
    });
    setTimeout(() => {
        document.querySelectorAll('.letter:not(.space)').forEach((el, i) => {
            el.style.animationDelay = `${i * 0.15}s`;
            el.classList.add('bounce');
        });
    }, 2000);
}

function startTitleLoop() {
    animateTitle();
    setInterval(animateTitle, 6000);
}

// ── Counter Animation ──────────────────────────────────
function animateCounter(el, from, to, duration = 600) {
    const start = performance.now();
    const diff = to - from;
    function step(time) {
        const progress = Math.min((time - start) / duration, 1);
        const ease = 1 - Math.pow(1 - progress, 3);
        el.textContent = Math.round(from + diff * ease);
        if (progress < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
}

// ── Ripple Effect ──────────────────────────────────────
function addRipple(e) {
    const btn = e.currentTarget;
    const rect = btn.getBoundingClientRect();
    const ripple = document.createElement('span');
    ripple.className = 'ripple';
    const size = Math.max(rect.width, rect.height);
    ripple.style.width = ripple.style.height = size + 'px';
    ripple.style.left = (e.clientX - rect.left - size / 2) + 'px';
    ripple.style.top = (e.clientY - rect.top - size / 2) + 'px';
    btn.appendChild(ripple);
    ripple.addEventListener('animationend', () => ripple.remove());
}

// ── Music ──────────────────────────────────────────────
const bgm = document.getElementById('bgm');
if (bgm) {
    bgm.volume = 0.3;
    bgm.play().catch(() => {});
    const unmute = () => { bgm.muted = false; document.removeEventListener('click', unmute); };
    document.addEventListener('click', unmute);
}

function toggleMusic() {
    const btn = document.getElementById('musicBtn');
    if (musicPlaying) {
        bgm.pause();
        btn.classList.remove('on');
        btn.textContent = '♪ off';
    } else {
        bgm.muted = false;
        bgm.volume = 0.3;
        bgm.play().catch(() => {});
        btn.classList.add('on');
        btn.textContent = '♪ on';
    }
    musicPlaying = !musicPlaying;
}

// ── Motion helpers ─────────────────────────────────────
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const GLYPHS = 'ABCDEFGHJKLMNPQRSTUVWXYZ0123456789#$%&@';

/** Replay a CSS entrance animation on an element. */
function replay(el, cls = 'enter') {
    if (!el || reduceMotion) return;
    el.classList.remove(cls);
    void el.offsetWidth; // restart the animation
    el.classList.add(cls);
}

/** Type an element's text out character by character, like a terminal. */
const typing = new WeakMap();
function typeText(el, speed = 22) {
    if (!el) return;
    const full = el.dataset.text || el.textContent;
    el.dataset.text = full;
    if (reduceMotion) { el.textContent = full; return; }
    clearInterval(typing.get(el));
    let i = 0;
    el.textContent = '';
    el.classList.add('typing');
    const t = setInterval(() => {
        el.textContent = full.slice(0, ++i);
        if (i >= full.length) { clearInterval(t); el.classList.remove('typing'); }
    }, speed);
    typing.set(el, t);
}

/** Scramble random glyphs that settle, left to right, into the final text. */
function scrambleTo(el, finalText, duration = 900) {
    if (!el) return;
    if (reduceMotion) { el.textContent = finalText; return; }
    const start = performance.now();
    function frame(now) {
        const p = Math.min((now - start) / duration, 1);
        const settled = Math.floor(p * finalText.length);
        let out = '';
        for (let i = 0; i < finalText.length; i++) {
            const ch = finalText[i];
            out += (i < settled || ch === '-') ? ch : GLYPHS[(Math.random() * GLYPHS.length) | 0];
        }
        el.textContent = out;
        if (p < 1) requestAnimationFrame(frame);
        else { el.textContent = finalText; replay(el, 'lock'); }
    }
    requestAnimationFrame(frame);
}

/** One-time start-up sequence: boot log lines appear in order. */
function bootSequence() {
    const lines = document.querySelectorAll('.bootlog p, .tagline');
    if (reduceMotion) return;
    lines.forEach((l, i) => { l.style.animationDelay = `${0.55 + i * 0.18}s`; l.classList.add('boot'); });
}

// ── Ambient layer: matrix rain behind the terminal ─────
function initMatrix() {
    const canvas = document.getElementById('matrix');
    if (!canvas || reduceMotion) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const glyphs = 'アカサタナハマヤラワ0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ<>/\\|=+*#$%';
    const fontSize = 14;
    let columns = 0;
    let drops = [];
    let w = 0, h = 0;

    function resize() {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        w = window.innerWidth;
        h = window.innerHeight;
        canvas.width = Math.floor(w * dpr);
        canvas.height = Math.floor(h * dpr);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        columns = Math.ceil(w / fontSize);
        drops = Array.from({ length: columns }, () => Math.random() * -80);
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, w, h);
    }

    let last = 0;
    function frame(now) {
        requestAnimationFrame(frame);
        if (document.hidden || reduceMotion) return;
        if (now - last < 50) return; // ~20fps is all an ambient layer needs
        last = now;

        ctx.fillStyle = 'rgba(0, 0, 0, 0.09)';
        ctx.fillRect(0, 0, w, h);
        ctx.font = `${fontSize}px 'IBM Plex Mono', monospace`;

        for (let i = 0; i < columns; i++) {
            const y = drops[i] * fontSize;
            if (y > 0) {
                const lead = Math.random() > 0.965;
                ctx.fillStyle = lead ? '#d8ffe4' : '#39ff6a';
                ctx.fillText(glyphs[(Math.random() * glyphs.length) | 0], i * fontSize, y);
            }
            if (y > h && Math.random() > 0.975) drops[i] = Math.random() * -20;
            drops[i] += 1;
        }
    }

    resize();
    window.addEventListener('resize', resize);
    requestAnimationFrame(frame);
}

// ── Fetched tools: Typed.js, Baffle, VanillaTilt ───────
/** Type the quote out on load, like the terminal is speaking. */
function initQuote() {
    const el = document.getElementById('quoteText');
    if (!el) return;
    if (reduceMotion || typeof Typed === 'undefined') {
        el.classList.add('lit');
        return;
    }
    const text = el.dataset.text || el.textContent;
    new Typed(el, {
        strings: [text],
        typeSpeed: 62,
        startDelay: 850,
        cursorChar: '█',
        showCursor: true,
        onComplete: (self) => {
            el.classList.add('lit');
            if (self.cursor) self.cursor.style.animationDuration = '1.1s';
        },
    });
}

/** Scramble tab labels and small labels on hover (baffle). */
function initScramble() {
    if (reduceMotion || typeof baffle === 'undefined') return;
    document.querySelectorAll('.tab, .ch-badge, .quote-by').forEach(el => {
        const b = baffle(el, { characters: '01#$%&/\\<>', speed: 55 });
        el.addEventListener('pointerenter', () => b.reveal(520));
        el.addEventListener('pointerleave', () => b.reveal(0));
    });
}

/** Feed pointer position into cards so their spotlight follows the mouse. */
function initCardSpotlight() {
    if (reduceMotion) return;
    document.addEventListener('pointermove', e => {
        if (e.pointerType === 'touch') return;
        const card = e.target.closest && e.target.closest('.card');
        if (!card) return;
        const r = card.getBoundingClientRect();
        card.style.setProperty('--mx', `${e.clientX - r.left}px`);
        card.style.setProperty('--my', `${e.clientY - r.top}px`);
    }, { passive: true });
}

/** Give the channel card a little physical depth. */
function initTilt() {
    if (reduceMotion || typeof VanillaTilt === 'undefined') return;
    if (!window.matchMedia('(pointer: fine)').matches) return;
    const card = document.querySelector('.channel.card');
    if (!card) return;
    VanillaTilt.init(card, {
        max: 5,
        speed: 450,
        glare: true,
        'max-glare': 0.1,
        scale: 1.01,
        gyroscope: false,
    });
}

// ── Tabs ───────────────────────────────────────────────
function switchTab(name) {
    document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
    document.querySelector(`[data-tab="${name}"]`).classList.add('active');
    document.querySelectorAll('.panel').forEach(p => p.classList.remove('active'));
    const panel = document.getElementById(`tab-${name}`);
    panel.classList.add('active');
    replay(panel);
    const h = panel.querySelector('.card:not(.hidden) h2');
    if (h) typeText(h);
    if (name === 'sessions' && getAdminPassword()) showAdminArea();
}

// ── Status ─────────────────────────────────────────────
async function loadStatus() {
    try {
        const res = await fetch('/api/stats');
        const data = await res.json();
        document.getElementById('botStatus').textContent = 'online';
        document.getElementById('pulseDot').classList.add('green');

        const s = data.activeSessions || 0;
        const u = data.totalUsers || 0;
        const m = data.totalMessages || 0;

        const sEl = document.getElementById('statSessions');
        const uEl = document.getElementById('statUsers');
        const mEl = document.getElementById('statMessages');

        if (s !== prevStats.sessions) { animateCounter(sEl, prevStats.sessions, s); replay(sEl, 'tick'); prevStats.sessions = s; }
        if (u !== prevStats.users) { animateCounter(uEl, prevStats.users, u); prevStats.users = u; }
        if (m !== prevStats.messages) { animateCounter(mEl, prevStats.messages, m); prevStats.messages = m; }

        const mins = Math.floor((data.uptime || 0) / 60);
        const hrs = Math.floor(mins / 60);
        document.getElementById('statUptime').textContent = hrs > 0 ? `${hrs}h ${mins % 60}m` : `${mins}m`;
    } catch {
        document.getElementById('botStatus').textContent = 'offline';
        document.getElementById('pulseDot').classList.remove('green');
    }
}

// ── Helpers ────────────────────────────────────────────
function escapeHtml(v) {
    return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function showError(id, msg) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = msg || '';
    el.classList.toggle('hidden', !msg);
    if (msg) replay(el, 'glitch');
}
function setStep(n) {
    ['step1', 'step2', 'step3'].forEach((id, i) => {
        const el = document.getElementById(id);
        const wasActive = el.classList.contains('active');
        el.classList.toggle('done', i + 1 < n);
        el.classList.toggle('active', i + 1 === n);
        if (i + 1 === n && !wasActive) replay(el, 'blip');
    });
}
function showCard(id) {
    ['createCard', 'pairingCard', 'qrCard', 'successCard'].forEach(c =>
        document.getElementById(c).classList.toggle('hidden', c !== id));
    const card = document.getElementById(id);
    replay(card);
    typeText(card.querySelector('h2'));
}
function setBusy(busy) {
    document.getElementById('btnLoader').classList.toggle('hidden', !busy);
    document.getElementById('btnText').textContent = busy ? 'Starting...' : 'Get pairing code';
    document.getElementById('codeBtn').disabled = busy;
    document.getElementById('qrBtn').disabled = busy;
}

// ── Connect (public) ───────────────────────────────────
let pollTimer = null;
let currentPairingCode = '';

// The last link attempt from this browser, kept across page reloads so a new
// attempt can replace it.
function readLastAttempt() {
    try { return localStorage.getItem('lastLinkAttempt') || ''; } catch { return ''; }
}
function saveLastAttempt(id) {
    try { localStorage.setItem('lastLinkAttempt', id); } catch {}
}

async function startLink(mode) {
    showError('linkError', '');
    const phone = document.getElementById('phoneNumber').value.replace(/[^0-9]/g, '');
    if (mode === 'code' && (phone.length < 8 || phone.length > 15)) {
        showError('linkError', 'Enter your full WhatsApp number with country code, e.g. 233501234567');
        return;
    }

    setBusy(true);
    try {
        const business = document.getElementById('isBusiness')?.checked === true;
        const res = await fetch('/api/link', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            // Send the unfinished attempt (if any) so the server removes it.
            body: JSON.stringify({
                ...(mode === 'code' ? { phoneNumber: phone } : {}),
                business,
                previousSessionId: currentSession || readLastAttempt(),
            }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.sessionId) {
            showError('linkError', data.error || 'Something went wrong. Please try again.');
            return;
        }

        currentSession = data.sessionId;
        saveLastAttempt(data.sessionId);
        setStep(2);

        if (data.pairingCode) {
            const raw = data.pairingCode.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
            currentPairingCode = raw.length >= 8 ? raw.slice(0, 4) + '-' + raw.slice(4, 8) : raw;
            document.getElementById('step2Label').textContent = 'code';
            const st = document.getElementById('pairingStatusText');
            st.textContent = 'Waiting for you to enter the code...';
            st.style.color = '';
            showCard('pairingCard');
            scrambleTo(document.getElementById('pairingCode'), currentPairingCode);
        } else {
            document.getElementById('step2Label').textContent = 'qr';
            document.getElementById('qrContainer').innerHTML = '<div class="spinner"></div>';
            document.getElementById('qrStatusText').textContent = 'Getting QR code...';
            showCard('qrCard');
        }
        pollLink(data.sessionId);
    } catch {
        showError('linkError', 'Network error. Check your connection and try again.');
    } finally {
        setBusy(false);
    }
}

function pollLink(sessionId) {
    if (pollTimer) clearTimeout(pollTimer);
    let lastQr = null;
    const check = async () => {
        if (currentSession !== sessionId) return;
        try {
            const res = await fetch(`/api/link/${sessionId}`);
            const data = await res.json();
            if (data.connected) { showSuccess(); return; }
            if (data.expired) {
                const msg = 'This link attempt expired. Go back and try again.';
                document.getElementById('pairingStatusText').textContent = msg;
                document.getElementById('pairingStatusText').style.color = '#ef4444';
                document.getElementById('qrStatusText').textContent = msg;
                return;
            }
            if (data.qr && data.qr !== lastQr) {
                lastQr = data.qr;
                document.getElementById('qrContainer').innerHTML = `<img src="${data.qr}" alt="QR code">`;
                replay(document.querySelector('#qrContainer img'), 'scan-in');
                document.getElementById('qrStatusText').textContent = 'Scan with your phone (the code refreshes by itself)';
            }
        } catch {}
        pollTimer = setTimeout(check, 2000);
    };
    check();
}

function copyPairingCode() {
    if (!currentPairingCode) return;
    navigator.clipboard.writeText(currentPairingCode.replace('-', '')).then(() => {
        const btn = document.getElementById('copyBtn');
        btn.textContent = 'Copied';
        btn.classList.add('copied');
        setTimeout(() => {
            btn.textContent = 'Copy code';
            btn.classList.remove('copied');
        }, 2000);
    }).catch(() => {});
}

function cancelSession() {
    if (pollTimer) clearTimeout(pollTimer);
    currentSession = null;
    currentPairingCode = '';
    document.getElementById('step2Label').textContent = 'link';
    setStep(1);
    showCard('createCard');
}

function showSuccess() {
    if (pollTimer) clearTimeout(pollTimer);
    setStep(3);
    document.getElementById('step3').classList.add('done');
    showCard('successCard');
    document.querySelectorAll('#successCard .feat').forEach((li, i) => {
        li.style.animationDelay = `${0.35 + i * 0.12}s`;
        replay(li, 'line-in');
    });
    loadStatus();
}

function resetSession() {
    document.getElementById('phoneNumber').value = '';
    cancelSession();
}

// ── Admin ──────────────────────────────────────────────
function getAdminPassword() {
    try { return sessionStorage.getItem('adminPw') || ''; } catch { return ''; }
}
function setAdminPassword(pw) {
    try { pw ? sessionStorage.setItem('adminPw', pw) : sessionStorage.removeItem('adminPw'); } catch {}
}

async function adminFetch(url, opts = {}) {
    const res = await fetch(url, { ...opts, headers: { ...(opts.headers || {}), 'x-admin-password': getAdminPassword() } });
    if (res.status === 401) { adminLogout('Wrong password, or it was changed. Unlock again.'); throw new Error('unauthorized'); }
    return res;
}

async function adminLogin() {
    const pw = document.getElementById('adminPassword').value;
    if (!pw) return showError('adminError', 'Enter the password');
    showError('adminError', '');
    try {
        const res = await fetch('/api/admin/login', { method: 'POST', headers: { 'x-admin-password': pw } });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            replay(document.querySelector('#adminLogin .prompt-input'), 'shake');
            return showError('adminError', data.error || 'Could not unlock');
        }
        setAdminPassword(pw);
        document.getElementById('adminPassword').value = '';
        showAdminArea();
    } catch {
        showError('adminError', 'Network error');
    }
}

function adminLogout(msg) {
    setAdminPassword('');
    document.getElementById('adminArea').classList.add('hidden');
    document.getElementById('adminLogin').classList.remove('hidden');
    showError('adminError', typeof msg === 'string' ? msg : '');
}

function showAdminArea() {
    document.getElementById('adminLogin').classList.add('hidden');
    const area = document.getElementById('adminArea');
    area.classList.remove('hidden');
    replay(area);
    loadSessions();
}

async function loadSessions() {
    const el = document.getElementById('sessionsList');
    try {
        const res = await adminFetch('/api/sessions');
        const data = await res.json();
        const list = (data.sessions || []).sort((a, b) => (b.isAlive - a.isAlive) || (a.guest - b.guest));

        if (list.length === 0) {
            el.innerHTML = `<div class="empty"><p>No linked accounts yet. Share the Connect page to get started.</p></div>`;
            return;
        }

        el.innerHTML = list.map((s, i) => {
            const alive = s.isAlive;
            const id = escapeHtml(s.sessionId);
            const label = s.guest ? (s.phoneNumber ? '+' + escapeHtml(s.phoneNumber) : 'Guest (linking...)') : id;
            const kind = s.guest ? 'guest' : 'owner';
            return `
                <div class="session-card row-in ${alive ? 'connected' : 'disconnected'}" style="animation-delay:${i * 0.06}s">
                    <div class="session-left">
                        <div class="session-avatar">${s.guest ? 'G' : 'O'}</div>
                        <div>
                            <div class="session-name">${label}</div>
                            <div class="session-status ${alive ? 'connected' : 'disconnected'}">
                                ${alive ? 'connected' : escapeHtml(s.status || 'disconnected')}, ${kind}
                            </div>
                        </div>
                    </div>
                    <div class="session-actions">
                        <button class="icon-btn danger" data-id="${id}" onclick="deleteSession(this.dataset.id)">Remove</button>
                    </div>
                </div>`;
        }).join('');
    } catch (e) {
        if (e.message !== 'unauthorized') {
            el.innerHTML = `<div class="empty"><p>Couldn't load linked accounts. Check that the bot is running, then reopen this tab.</p></div>`;
        }
    }
}

async function deleteSession(id) {
    if (!confirm(`Remove "${id}"? This unlinks the bot from that WhatsApp account.`)) return;
    const row = document.querySelector(`.icon-btn[data-id="${CSS.escape(id)}"]`)?.closest('.session-card');
    if (row && !reduceMotion) {
        row.classList.add('removing');
        await new Promise(r => setTimeout(r, 320));
    }
    try {
        await adminFetch(`/api/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });
        loadSessions();
        loadStatus();
    } catch {}
}

// ── Init ───────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
    bootSequence();
    initMatrix();
    initQuote();
    initScramble();
    initCardSpotlight();
    initTilt();
    loadStatus();
    setInterval(loadStatus, 10000);

    document.getElementById('phoneNumber')?.addEventListener('keypress', e => {
        if (e.key === 'Enter') startLink('code');
    });
    document.getElementById('adminPassword')?.addEventListener('keypress', e => {
        if (e.key === 'Enter') adminLogin();
    });

    // Ripple on all buttons
    document.querySelectorAll('.btn, .btn-back, .btn-copy, .btn-whatsapp, .icon-btn, .tab, .music-toggle').forEach(el => {
        el.addEventListener('click', addRipple);
    });

    /* Parallax on mouse move (no background image in this theme) */
    let mouseX = 0, mouseY = 0, currentX = 0, currentY = 0;
    document.addEventListener('mousemove', e => {
        mouseX = (e.clientX / window.innerWidth - 0.5) * 30;
        mouseY = (e.clientY / window.innerHeight - 0.5) * 30;
    });
    function animateParallax() {
        currentX += (mouseX - currentX) * 0.05;
        currentY += (mouseY - currentY) * 0.05;
        const bg = document.querySelector('.bg');
        if (bg) bg.style.transform = `scale(1.15) translate(${currentX}px, ${currentY}px)`;
        requestAnimationFrame(animateParallax);
    }
    animateParallax();
});

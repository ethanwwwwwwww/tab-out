/* Tab Out — ui.js
   UI helpers: sound, confetti, toast, escaping, favicons, render scheduling, greeting. */

'use strict';

/* ----------------------------------------------------------------
   UI HELPERS
   ---------------------------------------------------------------- */

/**
 * playCloseSound()
 *
 * Plays a clean "swoosh" sound when tabs are closed.
 * Built entirely with the Web Audio API — no sound files needed.
 * A filtered noise sweep that descends in pitch, like air moving.
 */
function playCloseSound() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const t = ctx.currentTime;

    // Swoosh: shaped white noise through a sweeping bandpass filter
    const duration = 0.25;
    const buffer = ctx.createBuffer(1, ctx.sampleRate * duration, ctx.sampleRate);
    const data = buffer.getChannelData(0);

    // Generate noise with a natural envelope (quick attack, smooth decay)
    for (let i = 0; i < data.length; i++) {
      const pos = i / data.length;
      // Envelope: ramps up fast in first 10%, then fades out smoothly
      const env = pos < 0.1 ? pos / 0.1 : Math.pow(1 - (pos - 0.1) / 0.9, 1.5);
      data[i] = (Math.random() * 2 - 1) * env;
    }

    const source = ctx.createBufferSource();
    source.buffer = buffer;

    // Bandpass filter sweeps from high to low — creates the "swoosh" character
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 2.0;
    filter.frequency.setValueAtTime(4000, t);
    filter.frequency.exponentialRampToValueAtTime(400, t + duration);

    // Volume
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.15, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + duration);

    source.connect(filter).connect(gain).connect(ctx.destination);
    source.start(t);

    setTimeout(() => ctx.close(), 500);
  } catch {
    // Audio not supported — fail silently
  }
}

function burstConfetti(originEl) {
  // Detached elements (palette commands) burst from the middle of the screen
  const rect = originEl?.isConnected ? originEl.getBoundingClientRect() : null;
  const originX = rect ? rect.left + rect.width / 2 : window.innerWidth / 2;
  const originY = rect ? rect.top + Math.min(rect.height / 2, 24) : window.innerHeight / 2;
  const colors = ['#d97757', '#5a7a62', '#b8892e', '#5a6b7a', '#b35a5a'];

  for (let i = 0; i < 18; i++) {
    const piece = document.createElement('span');
    piece.className = 'confetti-piece';
    piece.style.left = `${originX}px`;
    piece.style.top = `${originY}px`;
    piece.style.background = colors[i % colors.length];
    piece.style.setProperty('--confetti-x', `${(Math.random() - 0.5) * 180}px`);
    piece.style.setProperty('--confetti-y', `${-40 - Math.random() * 90}px`);
    piece.style.setProperty('--confetti-rotate', `${Math.random() * 540 - 270}deg`);
    piece.style.animationDelay = `${Math.random() * 30}ms`;
    document.body.appendChild(piece);
    setTimeout(() => piece.remove(), 900);
  }
}

function celebrateClose(originEl) {
  if (settings.sound) playCloseSound();
  if (settings.confetti) burstConfetti(originEl);
}

/**
 * showToast(message)
 *
 * Brief pop-up notification at the bottom of the screen.
 */
function showToast(message, { undoTabs = null } = {}) {
  const toast = document.getElementById('toast');
  const undoBtn = document.getElementById('toastUndo');
  const canUndo = Array.isArray(undoTabs) && undoTabs.length > 0;

  undoClosedTabs = canUndo ? undoTabs : null;
  document.getElementById('toastText').textContent = message;
  if (undoBtn) undoBtn.hidden = !canUndo;
  toast.classList.toggle('has-action', canUndo);
  toast.classList.add('visible');

  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.classList.remove('visible');
    undoClosedTabs = null;
  }, canUndo ? 8000 : 2500);
}

function escapeHtml(value = '') {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getUrlParts(url) {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

function getDomainInfo(url) {
  if (!url) return { hostname: '', displayDomain: '', label: 'Unknown' };
  if (url.startsWith('file://')) {
    return { hostname: 'local-files', displayDomain: 'local files', label: 'Local Files' };
  }

  const parsed = getUrlParts(url);
  const hostname = parsed?.hostname || '';
  return {
    hostname,
    displayDomain: hostname.replace(/^www\./, ''),
    label: friendlyDomain(hostname),
  };
}

function renderFavicon(url, favIconUrl, label) {
  const faviconUrl = getFaviconUrl(url, favIconUrl);
  const fallbackLabel = (label || getDomainInfo(url).label || '?').trim();
  const initial = escapeHtml((fallbackLabel[0] || '?').toUpperCase());

  if (faviconUrl) {
    return `
      <span class="chip-favicon-shell" aria-hidden="true">
        <img class="chip-favicon" data-favicon-img src="${escapeHtml(faviconUrl)}" alt="" loading="lazy">
        <span class="chip-favicon chip-favicon-fallback is-hidden" data-favicon-fallback>${initial}</span>
      </span>
    `;
  }

  return `<span class="chip-favicon-shell" aria-hidden="true"><span class="chip-favicon chip-favicon-fallback">${initial}</span></span>`;
}

/**
 * timeAgo(dateStr)
 *
 * Converts an ISO date string into a human-friendly relative time.
 * "2026-04-04T10:00:00Z" → "2 hrs ago" or "yesterday"
 */
function timeAgo(dateStr) {
  if (!dateStr) return '';
  const then = new Date(dateStr);
  const now  = new Date();
  const diffMins  = Math.floor((now - then) / 60000);
  const diffHours = Math.floor((now - then) / 3600000);
  const diffDays  = Math.floor((now - then) / 86400000);

  if (diffMins < 1)   return 'just now';
  if (diffMins < 60)  return diffMins + ' min ago';
  if (diffHours < 24) return diffHours + ' hr' + (diffHours !== 1 ? 's' : '') + ' ago';
  if (diffDays === 1) return 'yesterday';
  return diffDays + ' days ago';
}

function scheduleRender(immediate = false) {
  if (!hasLiveExtensionContext()) return;

  if (renderTimer) {
    clearTimeout(renderTimer);
    renderTimer = null;
  }

  if (immediate) {
    void renderDashboard();
    return;
  }

  renderTimer = setTimeout(() => {
    renderTimer = null;
    void renderDashboard();
  }, 120);
}

/**
 * getGreeting() — "Good morning / afternoon / evening"
 */
function getGreeting() {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

/**
 * getDateDisplay() — "Friday, April 4, 2026"
 */
function getDateDisplay() {
  return new Date().toLocaleDateString('en-US', {
    weekday: 'long',
    year:    'numeric',
    month:   'long',
    day:     'numeric',
  });
}

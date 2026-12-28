/**
 * Safe DOM, formatting, date, modal, and toast utilities for MyGym Diary Standalone.
 * Strict XSS safety: always escape any user-supplied string before interpolating into HTML.
 */

import {
  CURRENCY_SYMBOLS,
  THAI_MONTHS_FULL,
  THAI_MONTHS_SHORT,
  WEEKDAYS,
} from './constants.js';

const HTML_ESCAPE_MAP = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value).replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch]);
}

/**
 * Brand app icon path: uses inlined data URI in portable single-file HTML mode,
 * or relative ./icons/icon.svg in standard standalone PWA mode.
 */
export function getBrandIconSrc() {
  if (typeof window !== 'undefined' && window.__MYGYM_BRAND_ICON_URI__) {
    return window.__MYGYM_BRAND_ICON_URI__;
  }
  return './icons/icon.svg';
}

/**
 * Render an SVG icon referencing either the inlined <svg id="mygym-icon-sprite">
 * (portable single-file / file:// mode) or the relative external sprite ./icons/categories.svg.
 */
export function iconSvg(symbolId, className = 'icon') {
  const safeId = escapeHtml(symbolId);
  const safeClass = escapeHtml(className);
  const useInline =
    typeof document !== 'undefined' && Boolean(document.getElementById('mygym-icon-sprite'));
  const href = useInline ? `#${safeId}` : `./icons/categories.svg#${safeId}`;
  return `<svg class="${safeClass}" aria-hidden="true" focusable="false"><use href="${href}"></use></svg>`;
}

export function getCurrencySymbol(currency = 'THB') {
  const code = String(currency || 'THB').toUpperCase();
  return Object.hasOwn(CURRENCY_SYMBOLS, code) ? CURRENCY_SYMBOLS[code] : `${code} `;
}

export function formatCurrency(amount, currency = 'THB', decimals = 0) {
  if (amount === null || amount === undefined || Number.isNaN(Number(amount))) {
    return '—';
  }
  const num = Number(amount);
  const symbol = getCurrencySymbol(currency);
  const formatted = num.toLocaleString('th-TH', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  return `${symbol}${formatted}`;
}

export function formatNumber(value, decimals = 0) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) {
    return '—';
  }
  return Number(value).toLocaleString('th-TH', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

export function formatDurationShort(minutes) {
  const num = Number(minutes);
  if (!Number.isFinite(num) || num <= 0) return '';
  if (num % 60 === 0) {
    return `${num / 60} ชม.`;
  }
  return `${Math.round(num)} นาที`;
}

/**
 * Strict YYYY-MM-DD calendar date validation (rejects e.g. 2026-02-30).
 */
export function isValidISODate(isoStr) {
  if (typeof isoStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(isoStr)) {
    return false;
  }
  const [y, m, d] = isoStr.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const check = new Date(Date.UTC(y, m - 1, d));
  return (
    check.getUTCFullYear() === y &&
    check.getUTCMonth() === m - 1 &&
    check.getUTCDate() === d
  );
}

/**
 * Parse YYYY-MM-DD safely as a local calendar date (avoids UTC midnight shift).
 */
export function parseISODate(isoStr) {
  if (!isoStr || typeof isoStr !== 'string') return null;
  const trimmed = isoStr.slice(0, 10);
  if (!isValidISODate(trimmed)) return null;
  const [y, m, d] = trimmed.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function toISODate(dateObj) {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, '0');
  const d = String(dateObj.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getTodayISO(timezone) {
  if (timezone) {
    try {
      const fmt = new Intl.DateTimeFormat('en-CA', {
        timeZone: timezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      });
      const result = fmt.format(new Date());
      if (/^\d{4}-\d{2}-\d{2}$/.test(result)) {
        return result;
      }
    } catch {
      // Fallback to browser local date
    }
  }
  return toISODate(new Date());
}

export function getCurrentTimeHHMM(timezone) {
  const now = new Date();
  if (timezone) {
    try {
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: timezone,
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).formatToParts(now);
      const hourPart = parts.find((p) => p.type === 'hour')?.value;
      const minPart = parts.find((p) => p.type === 'minute')?.value;
      if (hourPart && minPart) {
        const hh = hourPart === '24' ? '00' : hourPart.padStart(2, '0');
        return `${hh}:${minPart.padStart(2, '0')}`;
      }
    } catch {
      // Fallback to browser local time
    }
  }
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

export function hhmmToMinutes(hhmm) {
  if (typeof hhmm !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(hhmm)) {
    return null;
  }
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

export function addDaysISO(isoDate, deltaDays) {
  const trimmed = typeof isoDate === 'string' ? isoDate.slice(0, 10) : '';
  let y;
  let m;
  let d;
  if (isValidISODate(trimmed)) {
    [y, m, d] = trimmed.split('-').map(Number);
  } else {
    const now = new Date();
    y = now.getFullYear();
    m = now.getMonth() + 1;
    d = now.getDate();
  }
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

/**
 * Exact DST-safe calendar day difference (endIso - startIso).
 */
export function diffDaysISO(startIso, endIso) {
  const [sy, sm, sd] = String(startIso).slice(0, 10).split('-').map(Number);
  const [ey, em, ed] = String(endIso).slice(0, 10).split('-').map(Number);
  const startMs = Date.UTC(sy, sm - 1, sd);
  const endMs = Date.UTC(ey, em - 1, ed);
  return Math.round((endMs - startMs) / 86400000);
}

/**
 * Return weekday index 0=Mon .. 6=Sun matching Python date.weekday()
 */
export function getMondayWeekday(dateObj) {
  return (dateObj.getDay() + 6) % 7;
}

export function getMondayWeekdayISO(isoDate) {
  const [y, m, d] = String(isoDate).slice(0, 10).split('-').map(Number);
  const utcDay = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return (utcDay + 6) % 7;
}

export function getWeekStartMondayISO(isoDate) {
  const wd = getMondayWeekdayISO(isoDate);
  return addDaysISO(isoDate, -wd);
}

export function formatThaiDate(isoStr, { includeWeekday = true } = {}) {
  const d = parseISODate(isoStr);
  if (!d) return '';
  const wd = WEEKDAYS[getMondayWeekday(d)];
  const day = d.getDate();
  const month = THAI_MONTHS_SHORT[d.getMonth()];
  const buddhistYear = d.getFullYear() + 543;
  return includeWeekday
    ? `${wd.shortDot} ${day} ${month} ${buddhistYear}`
    : `${day} ${month} ${buddhistYear}`;
}

export function formatThaiMonthYear(year, monthIndexZeroBased) {
  const monthName = THAI_MONTHS_FULL[monthIndexZeroBased] || '';
  return `${monthName} ${year + 543}`;
}

export function formatMonthShort(yyyyMm) {
  if (!yyyyMm || !yyyyMm.includes('-')) return yyyyMm || '';
  const [y, m] = yyyyMm.split('-').map(Number);
  const shortMonth = THAI_MONTHS_SHORT[(m || 1) - 1] || '';
  const shortYear = String((y + 543) % 100).padStart(2, '0');
  return `${shortMonth} ${shortYear}`;
}

export function parseTagsInput(raw) {
  if (!raw) return [];
  const seen = new Set();
  const result = [];
  for (const part of String(raw).split(',')) {
    const cleaned = part.trim().replace(/^#+/, '').trim();
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      result.push(cleaned.slice(0, 40));
    }
    if (result.length >= 20) break;
  }
  return result;
}

export function generateUUID() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function announce(message) {
  const el = document.getElementById('live-announcer');
  if (!el) return;
  el.textContent = '';
  requestAnimationFrame(() => {
    el.textContent = message;
  });
}

export function showToast(message, type = 'info', durationMs = 3800) {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.setAttribute('role', type === 'error' ? 'alert' : 'status');

  const textSpan = document.createElement('span');
  textSpan.textContent = message;
  toast.appendChild(textSpan);

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'alert-dismiss';
  closeBtn.setAttribute('aria-label', 'ปิดการแจ้งเตือน');
  closeBtn.textContent = '×';
  closeBtn.addEventListener('click', () => toast.remove());
  toast.appendChild(closeBtn);

  container.appendChild(toast);
  announce(message);

  if (durationMs > 0) {
    setTimeout(() => {
      if (toast.isConnected) toast.remove();
    }, durationMs);
  }
}

let activeModalCleanup = null;

export function closeModal() {
  const cleanup = activeModalCleanup;
  activeModalCleanup = null;
  if (typeof cleanup === 'function') {
    try {
      cleanup();
    } catch {
      // Ignore cleanup errors
    }
  }
  const root = document.getElementById('modal-root');
  if (root) root.innerHTML = '';
}

export function openModal({ title, bodyHtml, onMount, onClose }) {
  closeModal();
  const root = document.getElementById('modal-root');
  if (!root) return;

  root.innerHTML = `
    <div class="modal-backdrop" data-modal-backdrop="true">
      <div class="modal-panel" role="dialog" aria-modal="true" aria-labelledby="modal-title-heading">
        <div class="modal-header">
          <h2 id="modal-title-heading" class="modal-title">${escapeHtml(title)}</h2>
          <button type="button" class="btn btn-ghost btn-icon" data-modal-close="true" aria-label="ปิดหน้าต่าง">✕</button>
        </div>
        <div class="modal-body">${bodyHtml}</div>
      </div>
    </div>
  `;

  const backdrop = root.querySelector('[data-modal-backdrop]');
  const closeBtn = root.querySelector('[data-modal-close]');

  const onKeyDown = (e) => {
    if (e.key === 'Escape') closeModal();
  };
  document.addEventListener('keydown', onKeyDown);
  let mountCleanup = null;
  activeModalCleanup = () => {
    document.removeEventListener('keydown', onKeyDown);
    if (typeof mountCleanup === 'function') {
      mountCleanup();
    }
    if (typeof onClose === 'function') {
      onClose();
    }
  };

  closeBtn?.addEventListener('click', closeModal);
  backdrop?.addEventListener('click', (e) => {
    if (e.target === backdrop) closeModal();
  });

  if (typeof onMount === 'function') {
    const maybeCleanup = onMount(root.querySelector('.modal-panel'));
    if (typeof maybeCleanup === 'function') {
      mountCleanup = maybeCleanup;
    }
  }

  const firstFocusable = root.querySelector('input, select, textarea, button[type="submit"]');
  if (firstFocusable instanceof HTMLElement) {
    firstFocusable.focus();
  }
}

export function getInitials(name = '') {
  const cleaned = String(name).trim();
  if (!cleaned) return 'M';
  const parts = cleaned.split(/\s+/);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return cleaned.slice(0, 2).toUpperCase();
}

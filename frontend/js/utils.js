/**
 * Safe DOM, formatting, date, modal, and toast utilities for MyGym Diary.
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
 * Render an SVG icon referencing the external vector sprite /icons/categories.svg
 */
export function iconSvg(symbolId, className = 'icon') {
  const safeId = escapeHtml(symbolId);
  const safeClass = escapeHtml(className);
  return `<svg class="${safeClass}" aria-hidden="true" focusable="false"><use href="/icons/categories.svg#${safeId}"></use></svg>`;
}

export function getCurrencySymbol(currency = 'THB') {
  const code = String(currency || 'THB').toUpperCase();
  return CURRENCY_SYMBOLS[code] || `${code} `;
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
  const m = Number(minutes);
  if (!Number.isFinite(m) || m <= 0) return '';
  if (m % 60 === 0) return `${m / 60} ชม.`;
  return `${m} นาที`;
}

/**
 * Build a complete PUT /api/v1/membership payload preserving v2, v2.1, & v2.2 fields
 * (saved_locations, location_pins, favorites, reminder_night_before_time, reminder_same_day_lead_minutes).
 */
export function buildMembershipUpdatePayload(membership, overrides = {}) {
  return {
    is_gym_member: Boolean(membership?.is_gym_member),
    gym_name: membership?.gym_name || 'My Gym',
    total_cost: membership?.total_cost ?? 0,
    currency: membership?.currency || 'THB',
    start_date: membership?.start_date,
    end_date: membership?.end_date,
    target_cost_per_visit: membership?.target_cost_per_visit ?? null,
    weekly_goal_days: membership?.weekly_goal_days ?? 3,
    planned_sessions: membership?.planned_sessions || [],
    inactivity_alert_days: membership?.inactivity_alert_days ?? 4,
    rest_mode_until: membership?.rest_mode_until ?? null,
    saved_locations: membership?.saved_locations || [],
    location_pins: Array.isArray(membership?.location_pins) ? membership.location_pins : [],
    favorites: membership?.favorites || [],
    reminder_night_before_time: membership?.reminder_night_before_time || '20:00',
    reminder_same_day_lead_minutes:
      membership?.reminder_same_day_lead_minutes !== null &&
      membership?.reminder_same_day_lead_minutes !== undefined
        ? membership.reminder_same_day_lead_minutes
        : 60,
    ...overrides,
  };
}

/**
 * Parse YYYY-MM-DD safely as a local calendar date (avoids UTC midnight shift).
 */
export function parseISODate(isoStr) {
  if (!isoStr || typeof isoStr !== 'string') return null;
  const parts = isoStr.slice(0, 10).split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return null;
  return new Date(parts[0], parts[1] - 1, parts[2]);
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

/**
 * Return current local time as 24-hour "HH:MM" in the given IANA timezone.
 */
export function getCurrentTimeHHMM(timezone) {
  const now = new Date();
  if (timezone) {
    try {
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: timezone,
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
        hourCycle: 'h23',
      }).formatToParts(now);
      let hour = parts.find((p) => p.type === 'hour')?.value;
      const minute = parts.find((p) => p.type === 'minute')?.value;
      if (hour === '24') hour = '00';
      if (hour && minute && /^\d{2}$/.test(hour) && /^\d{2}$/.test(minute)) {
        return `${hour}:${minute}`;
      }
    } catch {
      // Fallback to browser local clock
    }
  }
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

/**
 * Convert "HH:MM" to minutes since midnight (0..1439), or null if invalid.
 */
export function parseHHMMToMinutes(hhmm) {
  if (typeof hhmm !== 'string') return null;
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm.trim());
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

export function addDaysISO(isoDate, deltaDays) {
  const d = parseISODate(isoDate) || new Date();
  d.setDate(d.getDate() + deltaDays);
  return toISODate(d);
}

/**
 * Return weekday index 0=Mon .. 6=Sun matching Python date.weekday()
 */
export function getMondayWeekday(dateObj) {
  return (dateObj.getDay() + 6) % 7;
}

export function getWeekStartMondayISO(isoDate) {
  const d = parseISODate(isoDate) || new Date();
  const diff = getMondayWeekday(d);
  d.setDate(d.getDate() - diff);
  return toISODate(d);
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
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function announce(message) {
  const el = document.getElementById('live-announcer');
  if (!el) return;
  el.textContent = '';
  requestAnimationFrame(() => {
    el.textContent = message;
  });
}

export function showToast(message, type = 'info', durationMs = 3600, options = null) {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.setAttribute('role', type === 'error' ? 'alert' : 'status');

  const textSpan = document.createElement('span');
  textSpan.className = 'toast-text';
  textSpan.textContent = message;
  toast.appendChild(textSpan);

  const actionsWrap = document.createElement('div');
  actionsWrap.className = 'toast-actions';

  if (options && typeof options.actionLabel === 'string' && typeof options.onAction === 'function') {
    const actionBtn = document.createElement('button');
    actionBtn.type = 'button';
    actionBtn.className = 'toast-action-btn';
    actionBtn.textContent = options.actionLabel;
    actionBtn.addEventListener('click', async () => {
      actionBtn.disabled = true;
      try {
        await options.onAction();
      } finally {
        if (toast.isConnected) toast.remove();
      }
    });
    actionsWrap.appendChild(actionBtn);
  }

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'alert-dismiss';
  closeBtn.setAttribute('aria-label', 'ปิดการแจ้งเตือน');
  closeBtn.textContent = '×';
  closeBtn.addEventListener('click', () => toast.remove());
  actionsWrap.appendChild(closeBtn);

  toast.appendChild(actionsWrap);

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
  if (typeof activeModalCleanup === 'function') {
    const cleanup = activeModalCleanup;
    activeModalCleanup = null;
    try {
      cleanup();
    } catch {
      // Ignore cleanup errors on already-detached nodes
    }
  }
  const root = document.getElementById('modal-root');
  if (root) root.innerHTML = '';
}

export function openModal({ title, bodyHtml, onMount, onClose, panelClass = '' }) {
  closeModal();
  const root = document.getElementById('modal-root');
  if (!root) return;

  const extraClass = panelClass ? ` ${escapeHtml(panelClass)}` : '';
  root.innerHTML = `
    <div class="modal-backdrop" data-modal-backdrop="true">
      <div class="modal-panel${extraClass}" role="dialog" aria-modal="true" aria-labelledby="modal-title-heading">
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

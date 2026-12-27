/**
 * Browser Notification API helpers, Smart Scheduled Plan Reminder Evaluator & iOS Safari PWA guidance (Standalone Edition v2.1).
 */

import {
  CATEGORY_MAP,
  NOTIFIED_PLANS_STORAGE_KEY,
  THAI_VENUE_LABELS,
} from './constants.js';
import {
  addDaysISO,
  getBrandIconSrc,
  getCurrentTimeHHMM,
  getTodayISO,
  hhmmToMinutes,
} from './utils.js';

export function isNotificationSupported() {
  return typeof window !== 'undefined' && 'Notification' in window;
}

export function getNotificationPermission() {
  if (!isNotificationSupported()) return 'unsupported';
  return Notification.permission; // 'default' | 'granted' | 'denied'
}

export function isIOSDevice() {
  if (typeof navigator === 'undefined') return false;
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

export function isStandalonePWA() {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia?.('(display-mode: standalone)').matches ||
    window.navigator.standalone === true
  );
}

export async function requestNotificationPermission() {
  if (!isNotificationSupported()) {
    return 'unsupported';
  }
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

export function sendTestNotification() {
  if (!isNotificationSupported() || Notification.permission !== 'granted') {
    return false;
  }
  try {
    const iconUrl = getBrandIconSrc();
    new Notification('MyGym Diary — ทดสอบการแจ้งเตือน', {
      body: 'ระบบแจ้งเตือนพร้อมใช้งานแล้ว! อย่าลืมเช็กอินหลังออกกำลังกายเพื่อลดต้นทุนต่อครั้งนะ',
      icon: iconUrl,
      badge: iconUrl,
      tag: 'mygym-test-notification',
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Evaluate scheduled future workout plans against current date/time in the user's timezone.
 *
 * Returns:
 * - today: YYYY-MM-DD
 * - nowHHMM: HH:MM
 * - dueAndOverduePlans: planned items in [today - 2d, today], tagged with `urgency`: 'due_now' | 'today_upcoming' | 'overdue'
 * - nightBeforePlans: planned items for tomorrow whose reminder_mode includes 'night_before' when nowHHMM >= reminder_night_before_time
 * - sameDayAlertPlans: planned items for today whose reminder_mode includes 'same_day' when nowMinutes >= planMinutes - reminder_same_day_lead_minutes
 */
export function evaluateScheduledPlanReminders(
  plans,
  membership,
  timezone = 'Asia/Bangkok',
  nowOverride = null
) {
  const today = nowOverride?.today || getTodayISO(timezone);
  const nowHHMM = nowOverride?.nowHHMM || getCurrentTimeHHMM(timezone);
  const nowMinutes = hhmmToMinutes(nowHHMM) ?? 0;

  const nightBeforeTime = membership?.reminder_night_before_time || '20:00';
  const nightBeforeMinutes = hhmmToMinutes(nightBeforeTime) ?? 20 * 60;
  const leadMinutes =
    Number.isInteger(membership?.reminder_same_day_lead_minutes) &&
    membership.reminder_same_day_lead_minutes >= 0
      ? membership.reminder_same_day_lead_minutes
      : 60;

  const twoDaysAgo = addDaysISO(today, -2);
  const tomorrow = addDaysISO(today, 1);

  const dueAndOverduePlans = [];
  const nightBeforePlans = [];
  const sameDayAlertPlans = [];

  const activePlans = Array.isArray(plans)
    ? plans.filter((p) => p && p.status === 'planned')
    : [];

  for (const plan of activePlans) {
    const planMinutes = hhmmToMinutes(plan.plan_time) ?? 18 * 60;

    if (plan.plan_date >= twoDaysAgo && plan.plan_date <= today) {
      let urgency;
      if (plan.plan_date < today) {
        urgency = 'overdue';
      } else if (nowMinutes >= planMinutes) {
        urgency = 'due_now';
      } else {
        urgency = 'today_upcoming';
      }
      dueAndOverduePlans.push({ ...plan, urgency });
    }

    if (
      plan.plan_date === tomorrow &&
      (plan.reminder_mode === 'night_before' || plan.reminder_mode === 'both') &&
      nowMinutes >= nightBeforeMinutes
    ) {
      nightBeforePlans.push({ ...plan, trigger_kind: 'night_before' });
    }

    if (
      plan.plan_date === today &&
      (plan.reminder_mode === 'same_day' || plan.reminder_mode === 'both')
    ) {
      const windowStart = Math.max(0, planMinutes - leadMinutes);
      if (nowMinutes >= windowStart) {
        sameDayAlertPlans.push({
          ...plan,
          trigger_kind: 'same_day',
          minutes_until: planMinutes - nowMinutes,
        });
      }
    }
  }

  const urgencyRank = { due_now: 0, today_upcoming: 1, overdue: 2 };
  dueAndOverduePlans.sort((a, b) => {
    const rankDiff = (urgencyRank[a.urgency] ?? 9) - (urgencyRank[b.urgency] ?? 9);
    if (rankDiff !== 0) return rankDiff;
    if (a.plan_date !== b.plan_date) return String(a.plan_date).localeCompare(String(b.plan_date));
    return String(a.plan_time || '').localeCompare(String(b.plan_time || ''));
  });

  return {
    today,
    nowHHMM,
    dueAndOverduePlans,
    nightBeforePlans,
    sameDayAlertPlans,
  };
}

function loadNotifiedPlansMap() {
  try {
    const raw = window.localStorage.getItem(NOTIFIED_PLANS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function saveNotifiedPlansMap(map) {
  try {
    window.localStorage.setItem(NOTIFIED_PLANS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Non-blocking
  }
}

/**
 * Dispatch Browser Notifications for due night-before & same-day reminders,
 * deduplicating each (plan.id, triggerKind) pair in localStorage.
 */
export function dispatchDueBrowserNotifications(reminderState) {
  if (!reminderState || !isNotificationSupported() || Notification.permission !== 'granted') {
    return 0;
  }

  const nowMs = Date.now();
  const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
  const rawMap = loadNotifiedPlansMap();
  const dedupeMap = {};

  for (const [key, ts] of Object.entries(rawMap)) {
    if (typeof ts === 'number' && nowMs - ts < sevenDaysMs) {
      dedupeMap[key] = ts;
    }
  }

  const iconUrl = getBrandIconSrc();
  let dispatched = 0;

  for (const plan of reminderState.nightBeforePlans || []) {
    const key = `${plan.id}::night_before`;
    if (dedupeMap[key]) continue;
    const catLabel = CATEGORY_MAP[plan.category]?.label || plan.category;
    const venueLabel = THAI_VENUE_LABELS[plan.venue_type] || plan.venue_type;
    const locSuffix = plan.location_name ? ` ที่ ${plan.location_name}` : '';
    try {
      new Notification(`เตือนล่วงหน้าพรุ่งนี้: ${catLabel} (${plan.plan_time} น.)`, {
        body: `เตรียมชุดและอุปกรณ์ให้พร้อม! นัดออกกำลังกาย (${venueLabel})${locSuffix}`,
        icon: iconUrl,
        badge: iconUrl,
        tag: `mygym-plan-nb-${plan.id}`,
      });
      dedupeMap[key] = nowMs;
      dispatched += 1;
    } catch {
      // Non-blocking
    }
  }

  for (const plan of reminderState.sameDayAlertPlans || []) {
    const key = `${plan.id}::same_day`;
    if (dedupeMap[key]) continue;
    const catLabel = CATEGORY_MAP[plan.category]?.label || plan.category;
    const venueLabel = THAI_VENUE_LABELS[plan.venue_type] || plan.venue_type;
    const locSuffix = plan.location_name ? ` ที่ ${plan.location_name}` : '';
    const timingLabel =
      typeof plan.minutes_until === 'number' && plan.minutes_until > 0
        ? `อีก ${plan.minutes_until} นาที`
        : 'ถึงเวลาแล้ว';
    try {
      new Notification(`MyGym Diary (${timingLabel}): ${catLabel}`, {
        body: `แผนวันนี้เวลา ${plan.plan_time} น. (${venueLabel})${locSuffix} — ออกเสร็จแล้วอย่าลืมกดเช็กอินนะ!`,
        icon: iconUrl,
        badge: iconUrl,
        tag: `mygym-plan-sd-${plan.id}`,
      });
      dedupeMap[key] = nowMs;
      dispatched += 1;
    } catch {
      // Non-blocking
    }
  }

  if (dispatched > 0 || Object.keys(dedupeMap).length !== Object.keys(rawMap).length) {
    saveNotifiedPlansMap(dedupeMap);
  }

  return dispatched;
}

/**
 * Browser Notification API helpers, iOS Safari PWA guidance,
 * and Scheduled Future Workout Plan Reminder Engine (v2.1).
 */

import { CATEGORY_MAP, NOTIFIED_PLANS_STORAGE_KEY } from './constants.js';
import { addDaysISO, getCurrentTimeHHMM, getTodayISO, parseHHMMToMinutes } from './utils.js';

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
    new Notification('MyGym Diary — ทดสอบการแจ้งเตือน', {
      body: 'ระบบแจ้งเตือนพร้อมใช้งานแล้ว! อย่าลืมเช็กอินหลังออกกำลังกายเพื่อลดต้นทุนต่อครั้งนะ',
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      tag: 'mygym-test-notification',
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Evaluate which scheduled workout plans need in-app banners, due check-in actions,
 * or browser notifications right now in the user's configured timezone.
 */
export function evaluateScheduledPlanReminders(plans, membership, timezone) {
  const todayIso = getTodayISO(timezone);
  const tomorrowIso = addDaysISO(todayIso, 1);
  const twoDaysAgoIso = addDaysISO(todayIso, -2);
  const nowHHMM = getCurrentTimeHHMM(timezone);
  const nowMinutes = parseHHMMToMinutes(nowHHMM);

  const nightBeforeTime =
    typeof membership?.reminder_night_before_time === 'string' &&
    parseHHMMToMinutes(membership.reminder_night_before_time) !== null
      ? membership.reminder_night_before_time
      : '20:00';

  const rawLead = Number(membership?.reminder_same_day_lead_minutes);
  const leadMinutes =
    Number.isFinite(rawLead) && rawLead >= 0 && rawLead <= 720 ? rawLead : 60;

  const dueAndOverduePlans = [];
  const nightBeforePlans = [];
  const sameDayAlertPlans = [];

  const source = Array.isArray(plans) ? plans : [];
  for (const plan of source) {
    if (!plan || plan.status !== 'planned' || !plan.plan_date) continue;

    const planDate = String(plan.plan_date).slice(0, 10);
    const planTime = String(plan.plan_time || '18:00').slice(0, 5);
    const planMinutes = parseHHMMToMinutes(planTime);
    const reminderMode = plan.reminder_mode || 'both';

    // 1. Due & Overdue Plans: today - 2d <= plan_date <= today
    if (planDate >= twoDaysAgoIso && planDate <= todayIso) {
      let state = 'today_upcoming';
      if (planDate < todayIso) {
        state = 'overdue';
      } else if (planMinutes !== null && nowMinutes !== null && nowMinutes >= planMinutes) {
        state = 'due_now';
      }
      dueAndOverduePlans.push({ ...plan, state });
    }

    // 2. Night-Before Reminder: tomorrow + night_before/both + nowHHMM >= nightBeforeTime
    if (
      planDate === tomorrowIso &&
      (reminderMode === 'night_before' || reminderMode === 'both') &&
      nowHHMM >= nightBeforeTime
    ) {
      nightBeforePlans.push(plan);
    }

    // 3. Same-Day Pre-Workout Alert: today + same_day/both + [planMinutes - leadMinutes, planMinutes)
    if (
      planDate === todayIso &&
      (reminderMode === 'same_day' || reminderMode === 'both') &&
      planMinutes !== null &&
      nowMinutes !== null &&
      nowMinutes >= planMinutes - leadMinutes &&
      nowMinutes < planMinutes
    ) {
      sameDayAlertPlans.push(plan);
    }
  }

  const stateOrder = { due_now: 0, today_upcoming: 1, overdue: 2 };
  dueAndOverduePlans.sort((a, b) => {
    const rankDiff = (stateOrder[a.state] ?? 9) - (stateOrder[b.state] ?? 9);
    if (rankDiff !== 0) return rankDiff;
    const dateDiff = String(a.plan_date).localeCompare(String(b.plan_date));
    if (dateDiff !== 0) return dateDiff;
    return String(a.plan_time || '').localeCompare(String(b.plan_time || ''));
  });

  nightBeforePlans.sort((a, b) =>
    String(a.plan_time || '').localeCompare(String(b.plan_time || ''))
  );
  sameDayAlertPlans.sort((a, b) =>
    String(a.plan_time || '').localeCompare(String(b.plan_time || ''))
  );

  return {
    dueAndOverduePlans,
    nightBeforePlans,
    sameDayAlertPlans,
    todayIso,
    tomorrowIso,
    nowHHMM,
  };
}

function loadNotifiedMap() {
  try {
    const raw = localStorage.getItem(NOTIFIED_PLANS_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const cleaned = {};
    for (const [k, ts] of Object.entries(parsed)) {
      if (typeof ts === 'number' && ts >= cutoff) {
        cleaned[k] = ts;
      }
    }
    return cleaned;
  } catch {
    return {};
  }
}

function saveNotifiedMap(map) {
  try {
    localStorage.setItem(NOTIFIED_PLANS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota / private mode failures
  }
}

function formatPlanSummaryText(plan) {
  const catLabel = CATEGORY_MAP[plan.category]?.label || plan.category || 'ออกกำลังกาย';
  const place = plan.location_name || plan.membership_name || '';
  return place ? `${catLabel} · ${place}` : catLabel;
}

/**
 * Dispatch at most ONE browser Notification per (plan.id, triggerKind) when permission === 'granted'.
 * Deduplication is persisted in localStorage under `mygym_notified_plans_v1`.
 */
export function dispatchDueBrowserNotifications(plans, membership, timezone) {
  if (!isNotificationSupported() || Notification.permission !== 'granted') {
    return [];
  }

  const evaluation = evaluateScheduledPlanReminders(plans, membership, timezone);
  const notifiedMap = loadNotifiedMap();
  const dispatched = [];
  let dirty = false;

  const fireOnce = (plan, triggerKind, title, body) => {
    const key = `${plan.id}:${triggerKind}`;
    if (notifiedMap[key]) return;
    try {
      new Notification(title, {
        body,
        icon: '/icons/icon-192.png',
        badge: '/icons/icon-192.png',
        tag: `mygym-plan-${plan.id}-${triggerKind}`,
      });
      notifiedMap[key] = Date.now();
      dirty = true;
      dispatched.push(key);
    } catch {
      // Ignore Notification constructor errors in restricted contexts
    }
  };

  for (const plan of evaluation.nightBeforePlans) {
    const summary = formatPlanSummaryText(plan);
    fireOnce(
      plan,
      'night_before',
      `🌙 แผนออกกำลังกายพรุ่งนี้ ${plan.plan_time}`,
      `${summary} — เตรียมชุดและอุปกรณ์ให้พร้อม`
    );
  }

  for (const plan of evaluation.sameDayAlertPlans) {
    const summary = formatPlanSummaryText(plan);
    fireOnce(
      plan,
      'same_day',
      `⏰ ใกล้ถึงเวลาออกกำลังกาย ${plan.plan_time}`,
      `${summary} — เตรียมตัวออกไปลุยกันเลย`
    );
  }

  for (const plan of evaluation.dueAndOverduePlans) {
    const mode = plan.reminder_mode || 'both';
    if (plan.state === 'due_now' && (mode === 'same_day' || mode === 'both')) {
      const summary = formatPlanSummaryText(plan);
      fireOnce(
        plan,
        'due_now',
        `🔔 ถึงเวลาออกกำลังกายแล้ว (${plan.plan_time})`,
        `${summary} — เมื่อออกกำลังกายเสร็จ อย่าลืมกดเช็คอินตามแผนนะ`
      );
    }
  }

  if (dirty) {
    saveNotifiedMap(notifiedMap);
  }

  return dispatched;
}

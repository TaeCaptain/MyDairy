/**
 * Planner & Alerts View (ตาราง & เตือน) — Standalone Offline-First v2.1 Edition
 * - Scheduled Future Workout Plans (📅 แผนล่วงหน้าตามวันที่): Add / Edit / Reschedule / Check-In / Single-Event .ics / Skip / Delete
 * - Reminder Timing Settings (ตั้งค่าเวลาแจ้งเตือน): Night-Before HH:MM + Same-Day Lead Presets (15m / 30m / 1h / 2h) & Custom Minutes (0..720)
 * - Weekly Planned Sessions Manager (Add / Edit / Delete -> localEngine.updateMembership)
 * - Weekly Goal Days (1-7) & Inactivity Alert Threshold (1-30)
 * - Rest / Vacation Mode (rest_mode_until date picker + quick "พัก 7 วัน" / "ยกเลิกโหมดพัก")
 * - Browser Notification Opt-in + Test Notification + iOS Safari Add-to-Home-Screen notice
 * - Calendar Sync: Direct client-side .ics Blob download (Weekly Recurring + Upcoming Scheduled Plans with real Night-Before & Same-Day VALARMs) + Google Calendar Quick-Add links
 */

import {
  CATEGORIES,
  CATEGORY_MAP,
  REMINDER_MODE_MAP,
  REMINDER_MODES,
  SAME_DAY_LEAD_OPTIONS,
  SAME_DAY_LEAD_PRESETS,
  VENUES,
  WEEKDAYS,
} from '../constants.js';
import { localEngine } from '../local-engine.js';
import {
  getNotificationPermission,
  isIOSDevice,
  isStandalonePWA,
  requestNotificationPermission,
  sendTestNotification,
} from '../notifications.js';
import {
  addDaysISO,
  closeModal,
  escapeHtml,
  formatDurationShort,
  formatNumber,
  formatThaiDate,
  generateUUID,
  getTodayISO,
  iconSvg,
  openModal,
  showToast,
} from '../utils.js';

function buildMembershipPayload(membership, overrides = {}) {
  return {
    is_gym_member: membership.is_gym_member,
    gym_name: membership.gym_name,
    total_cost: membership.total_cost,
    currency: membership.currency,
    start_date: membership.start_date,
    end_date: membership.end_date,
    target_cost_per_visit: membership.target_cost_per_visit,
    weekly_goal_days: membership.weekly_goal_days,
    planned_sessions: membership.planned_sessions || [],
    inactivity_alert_days: membership.inactivity_alert_days,
    rest_mode_until: membership.rest_mode_until,
    saved_locations: membership.saved_locations || [],
    favorites: membership.favorites || [],
    reminder_night_before_time: membership.reminder_night_before_time || '20:00',
    reminder_same_day_lead_minutes: Number.isInteger(membership.reminder_same_day_lead_minutes)
      ? membership.reminder_same_day_lead_minutes
      : 60,
    ...overrides,
  };
}

export function renderPlannerView(container, ctx) {
  const { membership, summary, profile, scheduledPlans = [], onRefresh } = ctx;
  const allMemberships = ctx.memberships || membership?.memberships || [];
  const activeMemberships = allMemberships.filter((m) => m.is_active);
  const savedNonGymLocations = membership?.saved_locations || [];
  const todayIso = getTodayISO(profile?.timezone);
  const tomorrowIso = addDaysISO(todayIso, 1);

  function getSavedLocationsForVenue(venueType) {
    if (venueType === 'gym') {
      const result = [];
      const seen = new Set();
      for (const m of activeMemberships) {
        for (const loc of m.locations || []) {
          const key = loc.toLowerCase();
          if (!seen.has(key)) {
            seen.add(key);
            result.push(loc);
          }
        }
      }
      return result;
    }
    return [...savedNonGymLocations];
  }

  const state = {
    planFilter: 'planned', // 'planned' | 'all'
    savingGoals: false,
    savingRest: false,
    savingTiming: false,
    nightBeforeDraft: membership?.reminder_night_before_time || '20:00',
    leadMinutesDraft: Number.isInteger(membership?.reminder_same_day_lead_minutes)
      ? String(membership.reminder_same_day_lead_minutes)
      : '60',
    notifPermission: getNotificationPermission(),
  };

  function persistMembership(overrides, successMsg) {
    const payload = buildMembershipPayload(membership, overrides);
    localEngine.updateMembership(payload);
    if (successMsg) showToast(successMsg, 'success');
    onRefresh();
  }

  function openScheduledPlanModal(existing = null) {
    const isEdit = Boolean(existing);
    const defaultVenue = activeMemberships.length > 0 ? 'gym' : 'non_gym';
    const initial = existing || {
      plan_date: tomorrowIso,
      plan_time: '18:00',
      venue_type: defaultVenue,
      membership_id: defaultVenue === 'gym' ? activeMemberships[0]?.id || '' : '',
      category: defaultVenue === 'non_gym' ? 'running' : 'weight_training',
      location_name: '',
      duration_minutes: 60,
      note: '',
      reminder_mode: 'both',
    };

    const durVal =
      initial.duration_minutes !== null && initial.duration_minutes !== undefined
        ? String(initial.duration_minutes)
        : '';

    openModal({
      title: isEdit ? 'แก้ไข / เลื่อนวันแผนออกกำลังกาย' : 'วางแผนออกกำลังกายวันใหม่',
      bodyHtml: `
        <form id="planner-scheduled-form" class="form-stack">
          <div class="form-grid-2">
            <div class="field">
              <label class="field-label" for="sp-date">วันที่วางแผน</label>
              <input id="sp-date" name="plan_date" type="date" class="input" required value="${escapeHtml(initial.plan_date || tomorrowIso)}" />
            </div>
            <div class="field">
              <label class="field-label" for="sp-time">เวลา (24 ชม.)</label>
              <input id="sp-time" name="plan_time" type="time" class="input tabular-nums" required value="${escapeHtml(initial.plan_time || '18:00')}" />
            </div>
          </div>

          <div class="form-grid-2">
            <div class="field">
              <label class="field-label" for="sp-venue">สถานที่ (ประเภท)</label>
              <select id="sp-venue" name="venue_type" class="select">
                <option value="gym" ${initial.venue_type === 'gym' ? 'selected' : ''}>สมาชิกยิม</option>
                <option value="non_gym" ${initial.venue_type === 'non_gym' ? 'selected' : ''}>นอกยิม / ทั่วไป</option>
              </select>
            </div>
            <div class="field">
              <label class="field-label" for="sp-category">ประเภทกีฬา</label>
              <select id="sp-category" name="category" class="select">
                ${CATEGORIES.map(
                  (cat) => `
                  <option value="${escapeHtml(cat.key)}" ${initial.category === cat.key ? 'selected' : ''}>
                    ${escapeHtml(cat.label)}
                  </option>
                `
                ).join('')}
              </select>
            </div>
          </div>

          ${
            allMemberships.length > 0
              ? `
            <div class="field" id="sp-membership-row" style="${initial.venue_type === 'gym' ? '' : 'display: none;'}">
              <label class="field-label" for="sp-membership">สมาชิกยิม (Member)</label>
              <select id="sp-membership" name="membership_id" class="select">
                <option value="" ${!initial.membership_id ? 'selected' : ''}>ไม่ระบุสมาชิก</option>
                ${allMemberships
                  .map(
                    (m) => `
                    <option value="${escapeHtml(m.id)}" ${initial.membership_id === m.id ? 'selected' : ''}>
                      ${escapeHtml(m.name)}${m.is_active ? '' : ' (เก็บถาวร)'}
                    </option>
                  `
                  )
                  .join('')}
              </select>
            </div>
          `
              : ''
          }

          <div class="form-grid-2">
            <div class="field">
              <label class="field-label" for="sp-location">สถานที่ / สาขา</label>
              <input
                id="sp-location"
                name="location_name"
                type="text"
                maxlength="120"
                class="input"
                placeholder="เช่น สาขาพระราม 9, สวนลุมพินี"
                value="${escapeHtml(initial.location_name || '')}"
              />
              <div class="location-chips-row" id="sp-location-chips"></div>
            </div>
            <div class="field">
              <label class="field-label" for="sp-duration">ระยะเวลา (นาที)</label>
              <input
                id="sp-duration"
                name="duration_minutes"
                type="number"
                min="1"
                max="1440"
                inputmode="numeric"
                class="input tabular-nums"
                placeholder="เช่น 60"
                value="${escapeHtml(durVal)}"
              />
            </div>
          </div>

          <div class="field">
            <label class="field-label" for="sp-reminder">การแจ้งเตือน</label>
            <select id="sp-reminder" name="reminder_mode" class="select">
              ${REMINDER_MODES.map(
                (m) => `
                <option value="${escapeHtml(m.key)}" ${(initial.reminder_mode || 'both') === m.key ? 'selected' : ''}>
                  ${escapeHtml(m.label)}
                </option>
              `
              ).join('')}
            </select>
          </div>

          <div class="field">
            <label class="field-label" for="sp-note">โน้ตเพิ่มเติม (ไม่บังคับ)</label>
            <input id="sp-note" name="note" type="text" maxlength="1000" class="input" placeholder="เช่น Leg Day / เตรียมรองเท้าวิ่ง" value="${escapeHtml(initial.note || '')}" />
          </div>

          <div class="modal-footer">
            <button type="button" class="btn btn-secondary" data-modal-cancel>ยกเลิก</button>
            <button type="submit" class="btn btn-primary" id="sp-submit-btn">${isEdit ? 'บันทึกการแก้ไข' : 'บันทึกแผนล่วงหน้า'}</button>
          </div>
        </form>
      `,
      onMount(panel) {
        panel.querySelector('[data-modal-cancel]')?.addEventListener('click', closeModal);
        const venueEl = panel.querySelector('#sp-venue');
        const msRow = panel.querySelector('#sp-membership-row');
        const msEl = panel.querySelector('#sp-membership');
        const locEl = panel.querySelector('#sp-location');
        const chipsHost = panel.querySelector('#sp-location-chips');

        const renderPlanLocationChips = () => {
          if (!chipsHost) return;
          const currentVenue = venueEl?.value || 'gym';
          const locs = getSavedLocationsForVenue(currentVenue);
          if (locs.length === 0) {
            chipsHost.innerHTML = '';
            return;
          }
          const cur = String(locEl?.value || '').trim().toLowerCase();
          chipsHost.innerHTML = locs
            .map((loc) => {
              const active = cur === loc.toLowerCase();
              return `
                <button
                  type="button"
                  class="loc-chip ${active ? 'is-active' : ''}"
                  data-venue="${escapeHtml(currentVenue)}"
                  data-sp-pick-loc="${escapeHtml(loc)}"
                >
                  ${iconSvg('icon-pin', 'icon-sm')}
                  <span>${escapeHtml(loc)}</span>
                </button>
              `;
            })
            .join('');
          chipsHost.querySelectorAll('[data-sp-pick-loc]').forEach((btn) => {
            btn.addEventListener('click', () => {
              const picked = btn.getAttribute('data-sp-pick-loc') || '';
              if (locEl) {
                locEl.value =
                  locEl.value.trim().toLowerCase() === picked.toLowerCase() ? '' : picked;
              }
              renderPlanLocationChips();
            });
          });
        };

        venueEl?.addEventListener('change', () => {
          const isGym = venueEl.value === 'gym';
          if (msRow) msRow.style.display = isGym ? '' : 'none';
          if (isGym && msEl && !msEl.value && activeMemberships[0]) {
            msEl.value = activeMemberships[0].id;
          }
          renderPlanLocationChips();
        });
        locEl?.addEventListener('input', renderPlanLocationChips);
        renderPlanLocationChips();

        panel.querySelector('#planner-scheduled-form')?.addEventListener('submit', (e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          const durRaw = String(fd.get('duration_minutes') || '').trim();
          const durNum = durRaw ? Number(durRaw) : null;
          if (durNum !== null && (!Number.isFinite(durNum) || durNum < 1 || durNum > 1440)) {
            showToast('ระยะเวลาต้องอยู่ระหว่าง 1 ถึง 1,440 นาที', 'error');
            return;
          }

          const venueType = String(fd.get('venue_type') || 'gym');
          const rawMsId = String(fd.get('membership_id') || '').trim();
          const payload = {
            plan_date: String(fd.get('plan_date') || tomorrowIso),
            plan_time: String(fd.get('plan_time') || '18:00').slice(0, 5),
            venue_type: venueType,
            membership_id: venueType === 'gym' ? rawMsId || null : null,
            category: String(fd.get('category') || 'weight_training'),
            location_name: String(fd.get('location_name') || '').trim() || null,
            duration_minutes: durNum ? Math.round(durNum) : null,
            reminder_mode: String(fd.get('reminder_mode') || 'both'),
            note: String(fd.get('note') || '').trim() || null,
          };

          try {
            if (isEdit) {
              localEngine.updateScheduledPlan(existing.id, { ...payload, status: 'planned' });
              showToast('แก้ไขแผนออกกำลังกายเรียบร้อย!', 'success');
            } else {
              localEngine.createScheduledPlan(payload);
              showToast('บันทึกแผนออกกำลังกายล่วงหน้าเรียบร้อย!', 'success');
            }
            closeModal();
            onRefresh();
          } catch (err) {
            showToast(err?.message || 'ไม่สามารถบันทึกแผนได้', 'error');
          }
        });
      },
    });
  }

  function openSessionModal(existing = null) {
    const isEdit = Boolean(existing);
    const initial = existing || {
      id: generateUUID(),
      weekday: 0,
      venue_type: membership?.is_gym_member === false ? 'non_gym' : 'gym',
      category: membership?.is_gym_member === false ? 'running' : 'weight_training',
      time: '18:30',
      location: membership?.is_gym_member ? membership.gym_name : '',
      note: '',
    };

    openModal({
      title: isEdit ? 'แก้ไขตารางออกกำลังกาย' : 'เพิ่มตารางออกกำลังกายประจำสัปดาห์',
      bodyHtml: `
        <form id="session-modal-form" class="form-stack">
          <div class="form-grid-2">
            <div class="field">
              <label class="field-label" for="ps-weekday">วันในสัปดาห์</label>
              <select id="ps-weekday" name="weekday" class="select">
                ${WEEKDAYS.map(
                  (wd) => `
                  <option value="${wd.index}" ${Number(initial.weekday) === wd.index ? 'selected' : ''}>
                    ${escapeHtml(wd.label)}
                  </option>
                `
                ).join('')}
              </select>
            </div>
            <div class="field">
              <label class="field-label" for="ps-time">เวลา (24 ชม.)</label>
              <input id="ps-time" name="time" type="time" class="input tabular-nums" required value="${escapeHtml(initial.time || '18:30')}" />
            </div>
          </div>

          <div class="form-grid-2">
            <div class="field">
              <label class="field-label" for="ps-venue">สถานที่ (ประเภท)</label>
              <select id="ps-venue" name="venue_type" class="select">
                <option value="gym" ${initial.venue_type === 'gym' ? 'selected' : ''}>สมาชิกยิม</option>
                <option value="non_gym" ${initial.venue_type === 'non_gym' ? 'selected' : ''}>นอกยิม / ทั่วไป</option>
              </select>
            </div>
            <div class="field">
              <label class="field-label" for="ps-category">ประเภทกีฬา</label>
              <select id="ps-category" name="category" class="select">
                ${CATEGORIES.map(
                  (cat) => `
                  <option value="${escapeHtml(cat.key)}" ${initial.category === cat.key ? 'selected' : ''}>
                    ${escapeHtml(cat.label)}
                  </option>
                `
                ).join('')}
              </select>
            </div>
          </div>

          <div class="field">
            <label class="field-label" for="ps-location">สถานที่ (ไม่บังคับ)</label>
            <input
              id="ps-location"
              name="location"
              type="text"
              maxlength="120"
              list="ps-location-datalist"
              class="input"
              placeholder="เช่น Fitness First, สวนลุมพินี, Urban Playground"
              value="${escapeHtml(initial.location || '')}"
            />
            <datalist id="ps-location-datalist"></datalist>
            <div class="location-chips-row" id="ps-location-chips"></div>
          </div>

          <div class="field">
            <label class="field-label" for="ps-note">โน้ตเพิ่มเติม (ไม่บังคับ)</label>
            <input id="ps-note" name="note" type="text" maxlength="300" class="input" placeholder="เช่น Push Day / เตรียมรองเท้าปีนผา" value="${escapeHtml(initial.note || '')}" />
          </div>

          <div class="modal-footer">
            <button type="button" class="btn btn-secondary" data-modal-cancel>ยกเลิก</button>
            <button type="submit" class="btn btn-primary" id="ps-submit-btn">${isEdit ? 'บันทึกการแก้ไข' : 'เพิ่มลงตาราง'}</button>
          </div>
        </form>
      `,
      onMount(panel) {
        panel.querySelector('[data-modal-cancel]')?.addEventListener('click', closeModal);

        const venueEl = panel.querySelector('#ps-venue');
        const locEl = panel.querySelector('#ps-location');
        const datalistEl = panel.querySelector('#ps-location-datalist');
        const chipsHost = panel.querySelector('#ps-location-chips');

        const renderPlannerLocationChips = () => {
          const currentVenue = venueEl?.value || 'gym';
          const locs = getSavedLocationsForVenue(currentVenue);
          if (datalistEl) {
            datalistEl.innerHTML = locs
              .map((l) => `<option value="${escapeHtml(l)}"></option>`)
              .join('');
          }
          if (!chipsHost) return;
          if (locs.length === 0) {
            chipsHost.innerHTML = '';
            return;
          }
          const currentVal = String(locEl?.value || '').trim().toLowerCase();
          chipsHost.innerHTML = locs
            .map((loc) => {
              const active = currentVal === loc.toLowerCase();
              return `
                <button
                  type="button"
                  class="loc-chip ${active ? 'is-active' : ''}"
                  data-venue="${escapeHtml(currentVenue)}"
                  data-ps-pick-loc="${escapeHtml(loc)}"
                >
                  ${iconSvg('icon-pin', 'icon-sm')}
                  <span>${escapeHtml(loc)}</span>
                </button>
              `;
            })
            .join('');

          chipsHost.querySelectorAll('[data-ps-pick-loc]').forEach((btn) => {
            btn.addEventListener('click', () => {
              const picked = btn.getAttribute('data-ps-pick-loc') || '';
              if (locEl) {
                locEl.value =
                  locEl.value.trim().toLowerCase() === picked.toLowerCase() ? '' : picked;
              }
              renderPlannerLocationChips();
            });
          });
        };

        venueEl?.addEventListener('change', renderPlannerLocationChips);
        locEl?.addEventListener('input', renderPlannerLocationChips);
        renderPlannerLocationChips();

        panel.querySelector('#session-modal-form')?.addEventListener('submit', (e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          const submitBtn = panel.querySelector('#ps-submit-btn');
          const timeVal = String(fd.get('time') || '').slice(0, 5);
          if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(timeVal)) {
            showToast('กรุณาระบุเวลาในรูปแบบ HH:MM (เช่น 18:30)', 'error');
            return;
          }

          const updatedSession = {
            id: initial.id || generateUUID(),
            weekday: Number(fd.get('weekday')),
            venue_type: String(fd.get('venue_type') || 'gym'),
            category: String(fd.get('category') || 'weight_training'),
            time: timeVal,
            location: String(fd.get('location') || '').trim() || null,
            note: String(fd.get('note') || '').trim() || null,
          };

          const existingList = [...(membership.planned_sessions || [])];
          const nextList = isEdit
            ? existingList.map((s) => (s.id === updatedSession.id ? updatedSession : s))
            : [...existingList, updatedSession];

          if (submitBtn) submitBtn.disabled = true;
          try {
            closeModal();
            persistMembership(
              { planned_sessions: nextList },
              isEdit ? 'แก้ไขตารางออกกำลังกายเรียบร้อย!' : 'เพิ่มตารางออกกำลังกายเรียบร้อย!'
            );
          } catch (err) {
            showToast(err?.message || 'ไม่สามารถบันทึกตารางได้', 'error');
          }
        });
      },
    });
  }

  function renderNotificationBadge() {
    if (state.notifPermission === 'granted') {
      return `<span class="token-pill" style="background: var(--status-success-bg); color: var(--status-success-fg); border-color: var(--status-success-border);">เปิดอยู่</span>`;
    }
    if (state.notifPermission === 'denied') {
      return `<span class="token-pill" style="background: var(--status-warning-bg); color: var(--status-warning-fg); border-color: var(--status-warning-border);">ถูกบล็อกในเบราว์เซอร์</span>`;
    }
    if (state.notifPermission === 'unsupported') {
      return `<span class="token-pill">ไม่รองรับในเบราว์เซอร์นี้</span>`;
    }
    return `<span class="token-pill">ยังไม่เปิด</span>`;
  }

  function renderScheduledPlanRow(plan) {
    const cat = CATEGORY_MAP[plan.category] || {
      key: plan.category,
      label: plan.category,
      icon: 'icon-outdoor_sport',
    };
    const venue = VENUES[plan.venue_type] || VENUES.gym;
    const remLabel = REMINDER_MODE_MAP[plan.reminder_mode]?.shortLabel || plan.reminder_mode;
    const isDueOrOverdue = plan.status === 'planned' && plan.plan_date <= todayIso;
    const isOverdue = plan.status === 'planned' && plan.plan_date < todayIso;

    let badgeHtml = '';
    if (plan.status === 'completed') {
      badgeHtml = `<span class="token-pill" style="background: var(--status-success-bg); color: var(--status-success-fg); border-color: var(--status-success-border);">✓ เช็คอินแล้ว</span>`;
    } else if (plan.status === 'skipped') {
      badgeHtml = `<span class="token-pill">ข้ามแล้ว</span>`;
    } else if (isOverdue) {
      badgeHtml = `<span class="plan-urgency-badge is-overdue">⏳ ค้างเช็คอิน</span>`;
    } else if (plan.plan_date === todayIso) {
      badgeHtml = `<span class="plan-urgency-badge is-today-upcoming">🔔 วันนี้</span>`;
    } else {
      badgeHtml = `<span class="token-pill" style="background: var(--status-info-bg); color: var(--status-info-fg); border-color: var(--status-info-border);">📅 กำหนดการ</span>`;
    }

    const metaParts = [
      `${formatThaiDate(plan.plan_date)} • ${plan.plan_time} น.`,
      plan.location_name,
      plan.duration_minutes ? formatDurationShort(plan.duration_minutes) : null,
      `เตือน: ${remLabel}`,
    ].filter(Boolean);

    return `
      <article class="scheduled-plan-card ${plan.status !== 'planned' ? 'is-muted' : ''}">
        <div class="due-plan-badges">
          ${badgeHtml}
          <span class="token-pill" data-category="${escapeHtml(cat.key)}">
            ${iconSvg(cat.icon, 'icon-sm')}
            <span>${escapeHtml(cat.label)}</span>
          </span>
          <span class="token-pill" data-venue="${escapeHtml(venue.key)}">${escapeHtml(venue.shortLabel)}</span>
          ${
            plan.venue_type === 'gym' && plan.membership_name
              ? `<span class="member-badge-sm">${escapeHtml(plan.membership_name)}</span>`
              : ''
          }
        </div>
        <div class="due-plan-meta tabular-nums">${escapeHtml(metaParts.join(' • '))}</div>
        ${plan.note ? `<p class="due-plan-note">${escapeHtml(plan.note)}</p>` : ''}
        <div class="plan-actions-wrap">
          ${
            isDueOrOverdue
              ? `<button type="button" class="btn btn-primary btn-sm" data-sp-checkin="${escapeHtml(plan.id)}">${isOverdue ? '✓ เช็คอินย้อนหลัง' : '✓ เช็คอินเลย'}</button>`
              : ''
          }
          ${
            plan.status === 'planned'
              ? `
            <button type="button" class="btn btn-secondary btn-sm" data-sp-edit="${escapeHtml(plan.id)}">แก้ไข / เลื่อนวัน</button>
            <button type="button" class="btn btn-teal-outline btn-sm" data-sp-ics="${escapeHtml(plan.id)}">📅 .ics</button>
            <button type="button" class="btn btn-ghost btn-sm" data-sp-skip="${escapeHtml(plan.id)}">ข้าม</button>
          `
              : plan.status === 'skipped'
                ? `<button type="button" class="btn btn-secondary btn-sm" data-sp-restore="${escapeHtml(plan.id)}">นำกลับมาวางแผน</button>`
                : ''
          }
          <button type="button" class="btn btn-ghost btn-sm" style="color: var(--status-danger-fg);" data-sp-delete="${escapeHtml(plan.id)}">ลบ</button>
        </div>
      </article>
    `;
  }

  function draw() {
    const sessions = [...(membership?.planned_sessions || [])].sort(
      (a, b) => a.weekday - b.weekday || String(a.time).localeCompare(String(b.time))
    );
    const filteredPlans =
      state.planFilter === 'planned'
        ? (scheduledPlans || []).filter((p) => p.status === 'planned')
        : [...(scheduledPlans || [])];
    const plannedCount = (scheduledPlans || []).filter((p) => p.status === 'planned').length;

    const googleLinks = localEngine.buildGoogleLinks();
    const isRestActive = Boolean(summary?.overall_stats?.is_rest_mode_active);
    const showIosTip = isIOSDevice() && !isStandalonePWA();

    const leadNum = Number(state.leadMinutesDraft);
    const isPresetLead = SAME_DAY_LEAD_PRESETS.includes(leadNum);

    container.innerHTML = `
      <div class="page-header">
        <div>
          <h1 class="page-title">ตารางออกกำลังกาย &amp; การแจ้งเตือน</h1>
          <p class="page-subtitle">วางแผนล่วงหน้าตามวันที่ ตั้งเวลาเตือนคืนก่อนหน้า/วันนั้น และซิงก์ลงปฏิทินมือถือ</p>
        </div>
        <button type="button" class="btn btn-primary btn-sm" id="btn-add-scheduled-plan-top">+ วางแผนวันใหม่</button>
      </div>

      <div class="stack">
        <!-- Top Section: Scheduled Future Workout Plans -->
        <section class="card" aria-labelledby="scheduled-plans-heading">
          <div class="card-header">
            <div>
              <h2 id="scheduled-plans-heading" class="card-title">📅 แผนล่วงหน้าตามวันที่ (Scheduled Plans)</h2>
              <p class="card-subtitle">กำหนดวันเวลาออกกำลังกายล่วงหน้า พร้อมเตือนคืนก่อนหน้าและก่อนถึงเวลา (ไม่นับเข้า ROI จนกว่าจะเช็กอิน)</p>
            </div>
            <button type="button" class="btn btn-teal-outline btn-sm" id="btn-add-scheduled-plan">+ วางแผนวันใหม่</button>
          </div>

          <div class="pill-group" style="margin-bottom: var(--space-3);" role="group" aria-label="กรองสถานะแผนล่วงหน้า">
            <button type="button" class="filter-pill ${state.planFilter === 'planned' ? 'is-active' : ''}" data-plan-filter="planned">
              ที่วางแผนไว้ (${formatNumber(plannedCount)})
            </button>
            <button type="button" class="filter-pill ${state.planFilter === 'all' ? 'is-active' : ''}" data-plan-filter="all">
              ทั้งหมด (${formatNumber(scheduledPlans.length)})
            </button>
          </div>

          ${
            filteredPlans.length === 0
              ? `
            <div class="empty-state">
              <div class="empty-state-icon">${iconSvg('icon-calendar-plus', 'icon-lg')}</div>
              <p class="empty-state-title">ยังไม่มีแผนล่วงหน้าตามวันที่</p>
              <p class="empty-state-desc">กด "+ วางแผนวันใหม่" หรือเลือกวันในอนาคตที่หน้าหลัก เพื่อสร้างนัดออกกำลังกายและดาวน์โหลด .ics ลง Apple Calendar</p>
              <button type="button" class="btn btn-primary btn-sm" id="btn-empty-add-scheduled">+ วางแผนวันแรก</button>
            </div>
          `
              : `
            <div class="stack" style="gap: var(--space-3);">
              ${filteredPlans.map((p) => renderScheduledPlanRow(p)).join('')}
            </div>
          `
          }
        </section>

        <!-- Reminder Timing Settings Panel -->
        <section class="card" aria-labelledby="reminder-timing-heading">
          <div class="card-header">
            <div>
              <h2 id="reminder-timing-heading" class="card-title">⏰ ตั้งค่าเวลาแจ้งเตือน (Reminder Timing)</h2>
              <p class="card-subtitle">ใช้ร่วมกันทั้งการแจ้งเตือนในแอป/เบราว์เซอร์ และ VALARM เมื่อส่งออกไฟล์ .ics เข้า Apple Calendar</p>
            </div>
          </div>

          <form id="reminder-timing-form" class="form-stack">
            <div class="form-grid-2">
              <div class="field">
                <label class="field-label" for="rt-night-before">เวลาเตือนคืนก่อนหน้า (24 ชม.)</label>
                <input
                  id="rt-night-before"
                  name="reminder_night_before_time"
                  type="time"
                  required
                  class="input tabular-nums"
                  value="${escapeHtml(state.nightBeforeDraft)}"
                />
                <span class="field-hint">ค่าเริ่มต้น 20:00 น. เพื่อเตือนเตรียมชุดและอุปกรณ์ก่อนนอน</span>
              </div>

              <div class="field">
                <label class="field-label" for="rt-lead-minutes">เตือนก่อนถึงเวลาในวันนั้น (นาที)</label>
                <div class="duration-preset-grid" role="group" aria-label="เลือกเวลาเตือนก่อนถึงเวลา">
                  ${SAME_DAY_LEAD_OPTIONS.map((opt) => {
                    const pressed = String(state.leadMinutesDraft) === String(opt.minutes);
                    return `
                      <button
                        type="button"
                        class="duration-preset-btn tabular-nums"
                        data-lead-preset="${opt.minutes}"
                        aria-pressed="${pressed}"
                      >
                        ${escapeHtml(opt.label)}
                      </button>
                    `;
                  }).join('')}
                </div>
                <input
                  id="rt-lead-minutes"
                  name="reminder_same_day_lead_minutes"
                  type="number"
                  min="0"
                  max="720"
                  inputmode="numeric"
                  required
                  class="input duration-custom-input tabular-nums"
                  style="margin-top: 6px;"
                  placeholder="กำหนดเอง (0–720 นาที)"
                  value="${escapeHtml(state.leadMinutesDraft)}"
                />
                <span class="field-hint">${
                  isPresetLead
                    ? `เลือกไว้ที่ ${formatNumber(leadNum)} นาทีก่อนถึงเวลาเริ่ม`
                    : 'กรอกได้ตั้งแต่ 0 (เตือนตรงเวลา) ถึง 720 นาที (12 ชม.)'
                }</span>
              </div>
            </div>

            <div>
              <button type="submit" class="btn btn-primary btn-sm" ${state.savingTiming ? 'disabled' : ''}>
                บันทึกเวลาแจ้งเตือน
              </button>
            </div>
          </form>
        </section>

        <div class="bento-2col">
          <!-- Rest / Vacation Mode Card -->
          <section class="card" aria-labelledby="rest-mode-heading">
            <div class="card-header">
              <div>
                <h2 id="rest-mode-heading" class="card-title">โหมดพักผ่อน / หยุดชั่วคราว</h2>
                <p class="card-subtitle">หยุดการแจ้งเตือนและช่วยรักษาสตรีครายสัปดาห์ช่วงลาพักร้อนหรือพักฟื้น</p>
              </div>
              ${
                isRestActive
                  ? `<span class="token-pill" style="background: var(--status-info-bg); color: var(--status-info-fg); border-color: var(--status-info-border);">เปิดใช้งานอยู่</span>`
                  : `<span class="token-pill">ปิดอยู่</span>`
              }
            </div>

            <form id="rest-mode-form" class="form-stack">
              <div class="field">
                <label class="field-label" for="rest-until-input">พักผ่อนจนถึงวันที่</label>
                <input
                  id="rest-until-input"
                  name="rest_mode_until"
                  type="date"
                  class="input"
                  min="${escapeHtml(todayIso)}"
                  value="${escapeHtml(membership?.rest_mode_until || '')}"
                />
              </div>

              <div class="row-inline">
                <button type="button" class="btn btn-secondary btn-sm" id="btn-rest-7d" ${state.savingRest ? 'disabled' : ''}>พัก 7 วัน</button>
                <button type="button" class="btn btn-secondary btn-sm" id="btn-rest-14d" ${state.savingRest ? 'disabled' : ''}>พัก 14 วัน</button>
                ${
                  membership?.rest_mode_until
                    ? `<button type="button" class="btn btn-danger-outline btn-sm" id="btn-rest-clear" ${state.savingRest ? 'disabled' : ''}>ยกเลิกโหมดพัก</button>`
                    : ''
                }
              </div>

              <button type="submit" class="btn btn-primary btn-sm" ${state.savingRest ? 'disabled' : ''}>
                บันทึกวันโหมดพัก
              </button>
            </form>
          </section>

          <!-- Weekly Goal & Inactivity Alert Settings -->
          <section class="card" aria-labelledby="goal-alert-heading">
            <div class="card-header">
              <div>
                <h2 id="goal-alert-heading" class="card-title">เป้าหมายสัปดาห์ &amp; เตือนเมื่อห่างหาย</h2>
                <p class="card-subtitle">ปรับจำนวนวันที่ตั้งเป้าต่อสัปดาห์และเกณฑ์เตือนอัจฉริยะ</p>
              </div>
            </div>

            <form id="goals-form" class="form-stack">
              <div class="form-grid-2">
                <div class="field">
                  <label class="field-label" for="weekly-goal-input">เป้าหมายต่อสัปดาห์ (1–7 วัน)</label>
                  <input
                    id="weekly-goal-input"
                    name="weekly_goal_days"
                    type="number"
                    min="1"
                    max="7"
                    required
                    class="input tabular-nums"
                    value="${escapeHtml(membership?.weekly_goal_days ?? 3)}"
                  />
                  <span class="field-hint">นับรวมทั้งในยิมและนอกยิม</span>
                </div>

                <div class="field">
                  <label class="field-label" for="inactivity-days-input">เตือนเมื่อเว้นช่วง (1–30 วัน)</label>
                  <input
                    id="inactivity-days-input"
                    name="inactivity_alert_days"
                    type="number"
                    min="1"
                    max="30"
                    required
                    class="input tabular-nums"
                    value="${escapeHtml(membership?.inactivity_alert_days ?? 4)}"
                  />
                  <span class="field-hint">แจ้งเตือนบนหน้าหลักเมื่อเว้นเกินกำหนด</span>
                </div>
              </div>

              <button type="submit" class="btn btn-primary btn-sm" ${state.savingGoals ? 'disabled' : ''}>
                <span>บันทึกเป้าหมาย</span>
              </button>
            </form>
          </section>
        </div>

        <!-- Weekly Planned Sessions Manager -->
        <section class="card" aria-labelledby="weekly-plan-heading">
          <div class="card-header">
            <div>
              <h2 id="weekly-plan-heading" class="card-title">ตารางออกกำลังกายประจำสัปดาห์</h2>
              <p class="card-subtitle">กำหนดวัน เวลา และประเภทกีฬาเพื่อรับการแจ้งเตือนซ้ำทุกสัปดาห์</p>
            </div>
            <button type="button" class="btn btn-teal-outline btn-sm" id="btn-add-session-2">+ เพิ่มตารางประจำ</button>
          </div>

          ${
            sessions.length === 0
              ? `
            <div class="empty-state">
              <div class="empty-state-icon">${iconSvg('icon-calendar-plus', 'icon-lg')}</div>
              <p class="empty-state-title">ยังไม่มีตารางออกกำลังกายประจำสัปดาห์</p>
              <p class="empty-state-desc">เพิ่มตารางเช่น จันทร์ 18:30 เวทเทรนนิ่ง หรือ เสาร์ 10:00 ปีนผา เพื่อซิงก์เข้าปฏิทินได้ทันที</p>
              <button type="button" class="btn btn-primary btn-sm" id="btn-empty-add-session">+ สร้างตารางแรก</button>
            </div>
          `
              : `
            <div class="stack">
              ${sessions
                .map((s) => {
                  const wd = WEEKDAYS[s.weekday] || WEEKDAYS[0];
                  const cat = CATEGORY_MAP[s.category] || { label: s.category, icon: 'icon-outdoor_sport' };
                  const venue = VENUES[s.venue_type] || VENUES.gym;
                  return `
                    <div class="session-item">
                      <div class="session-left">
                        <span class="weekday-pill">${escapeHtml(wd.shortDot)}</span>
                        <div>
                          <div class="row-inline">
                            <strong class="tabular-nums">${escapeHtml(s.time)}</strong>
                            <span class="token-pill" data-category="${escapeHtml(s.category)}">
                              ${iconSvg(cat.icon, 'icon-sm')}
                              <span>${escapeHtml(cat.label)}</span>
                            </span>
                            <span class="token-pill" data-venue="${escapeHtml(venue.key)}">${escapeHtml(venue.shortLabel)}</span>
                          </div>
                          ${
                            s.location || s.note
                              ? `<div class="text-xs text-muted" style="margin-top: 4px;">${escapeHtml(
                                  [s.location, s.note].filter(Boolean).join(' • ')
                                )}</div>`
                              : ''
                          }
                        </div>
                      </div>
                      <div class="row-inline">
                        <button type="button" class="btn btn-ghost btn-sm" data-edit-session="${escapeHtml(s.id)}">แก้ไข</button>
                        <button type="button" class="btn btn-ghost btn-sm" style="color: var(--status-danger-fg);" data-delete-session="${escapeHtml(s.id)}">ลบ</button>
                      </div>
                    </div>
                  `;
                })
                .join('')}
            </div>
          `
          }
        </section>

        <!-- Notifications & Calendar Sync Card -->
        <section class="card" aria-labelledby="sync-card-heading">
          <div class="card-header">
            <div>
              <h2 id="sync-card-heading" class="card-title">การแจ้งเตือน &amp; ซิงก์ปฏิทิน</h2>
              <p class="card-subtitle">เชื่อมต่อทั้งตารางประจำสัปดาห์และแผนล่วงหน้าเข้ากับ Apple Calendar (iPhone/iPad/Mac), Google Calendar หรือ Outlook</p>
            </div>
            ${renderNotificationBadge()}
          </div>

          <div class="stack">
            <div class="row-inline">
              <button type="button" class="btn btn-secondary btn-sm" id="btn-enable-notif" ${
                state.notifPermission === 'unsupported' ? 'disabled' : ''
              }>
                ${iconSvg('icon-nav-plan', 'icon-sm')}
                <span>${state.notifPermission === 'granted' ? 'เปิดการแจ้งเตือนแล้ว' : 'เปิดการแจ้งเตือนผ่านเบราว์เซอร์'}</span>
              </button>
              <button type="button" class="btn btn-ghost btn-sm" id="btn-test-notif" ${
                state.notifPermission !== 'granted' ? 'disabled' : ''
              }>
                ทดสอบส่งแจ้งเตือน
              </button>
            </div>

            ${
              showIosTip
                ? `
              <div class="alert-banner severity-info">
                <div class="alert-body">
                  <p class="alert-title">เคล็ดลับสำหรับ iPhone / iPad (iOS Safari)</p>
                  <p class="alert-message">กดปุ่มแชร์ (Share) แล้วเลือก "เพิ่มไปยังหน้าจอโฮม (Add to Home Screen)" เพื่อใช้งานแบบแอปเต็มหน้าจอ และดาวน์โหลดไฟล์ .ics เพื่อรับเสียงเตือนบน iOS แม้ไม่ได้เปิดแอป</p>
                </div>
              </div>
            `
                : ''
            }

            <div class="divider"></div>

            <div class="row-between">
              <div>
                <div style="font-weight: var(--weight-semibold); font-size: var(--text-sm);">ดาวน์โหลดไฟล์ปฏิทินรวม (.ics)</div>
                <div class="text-xs text-muted">ส่งออกทั้งตารางประจำสัปดาห์และแผนล่วงหน้าตามวันที่ พร้อม VALARM เตือนคืนก่อนหน้า (${escapeHtml(membership?.reminder_night_before_time || '20:00')} น.) และก่อนเริ่ม (${formatNumber(membership?.reminder_same_day_lead_minutes ?? 60)} นาที)</div>
              </div>
              <button type="button" class="btn btn-teal-outline btn-sm" id="btn-download-ics">
                ${iconSvg('icon-calendar-plus', 'icon-sm')}
                <span>ดาวน์โหลด .ics</span>
              </button>
            </div>

            <div>
              <div style="font-weight: var(--weight-semibold); font-size: var(--text-sm); margin-bottom: 4px;">เพิ่มลง Google Calendar แบบด่วน (ตารางประจำสัปดาห์)</div>
              ${
                googleLinks.length === 0
                  ? `<p class="text-xs text-muted">เพิ่มตารางออกกำลังกายประจำสัปดาห์ด้านบนก่อนเพื่อสร้างลิงก์เพิ่มลง Google Calendar</p>`
                  : `
                <div class="gcal-list">
                  ${googleLinks
                    .map((link) => {
                      const wd = WEEKDAYS[link.weekday] || WEEKDAYS[0];
                      return `
                        <div class="gcal-link-row">
                          <div>
                            <strong>${escapeHtml(link.title)}</strong>
                            <div class="text-muted tabular-nums">
                              ทุก${escapeHtml(wd.label)} เวลา ${escapeHtml(link.time)}${link.location ? ` • ${escapeHtml(link.location)}` : ''}
                            </div>
                          </div>
                          <a
                            href="${escapeHtml(link.google_calendar_url)}"
                            target="_blank"
                            rel="noopener noreferrer"
                            class="btn btn-secondary btn-sm"
                          >
                            เพิ่มลง Google
                          </a>
                        </div>
                      `;
                    })
                    .join('')}
                </div>
              `
              }
            </div>
          </div>
        </section>
      </div>
    `;

    bindEvents(sessions);
  }

  function bindEvents(sessions) {
    // Scheduled Plans Events
    const openNewPlan = () => openScheduledPlanModal(null);
    container.querySelector('#btn-add-scheduled-plan-top')?.addEventListener('click', openNewPlan);
    container.querySelector('#btn-add-scheduled-plan')?.addEventListener('click', openNewPlan);
    container.querySelector('#btn-empty-add-scheduled')?.addEventListener('click', openNewPlan);

    container.querySelectorAll('[data-plan-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.planFilter = btn.getAttribute('data-plan-filter') || 'planned';
        draw();
      });
    });

    container.querySelectorAll('[data-sp-checkin]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const planId = btn.getAttribute('data-sp-checkin');
        try {
          localEngine.checkinScheduledPlan(planId);
          showToast('✓ เช็กอินตามแผนเรียบร้อย!', 'success');
          onRefresh();
        } catch (err) {
          showToast(err?.message || 'ไม่สามารถเช็กอินตามแผนได้', 'error');
        }
      });
    });

    container.querySelectorAll('[data-sp-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = scheduledPlans.find((p) => p.id === btn.getAttribute('data-sp-edit'));
        if (target) openScheduledPlanModal(target);
      });
    });

    container.querySelectorAll('[data-sp-ics]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const planId = btn.getAttribute('data-sp-ics');
        try {
          localEngine.downloadScheduledPlanIcs(planId);
          showToast('ดาวน์โหลดไฟล์ .ics สำหรับ Apple Calendar เรียบร้อย!', 'success');
        } catch (err) {
          showToast(err?.message || 'ไม่สามารถดาวน์โหลดไฟล์ .ics ได้', 'error');
        }
      });
    });

    container.querySelectorAll('[data-sp-skip]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const planId = btn.getAttribute('data-sp-skip');
        try {
          localEngine.updateScheduledPlan(planId, { status: 'skipped' });
          showToast('ข้ามแผนนี้เรียบร้อยแล้ว', 'info');
          onRefresh();
        } catch (err) {
          showToast(err?.message || 'ไม่สามารถข้ามแผนได้', 'error');
        }
      });
    });

    container.querySelectorAll('[data-sp-restore]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const planId = btn.getAttribute('data-sp-restore');
        try {
          localEngine.updateScheduledPlan(planId, { status: 'planned' });
          showToast('นำแผนกลับมาวางแผนแล้ว', 'success');
          onRefresh();
        } catch (err) {
          showToast(err?.message || 'ไม่สามารถกู้คืนแผนได้', 'error');
        }
      });
    });

    container.querySelectorAll('[data-sp-delete]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const planId = btn.getAttribute('data-sp-delete');
        try {
          localEngine.deleteScheduledPlan(planId);
          showToast('ลบแผนออกกำลังกายเรียบร้อยแล้ว', 'success');
          onRefresh();
        } catch (err) {
          showToast(err?.message || 'ไม่สามารถลบแผนได้', 'error');
        }
      });
    });

    // Reminder Timing Settings Events
    container.querySelector('#rt-night-before')?.addEventListener('change', (e) => {
      state.nightBeforeDraft = String(e.target.value || '20:00').slice(0, 5);
    });

    container.querySelectorAll('[data-lead-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.leadMinutesDraft = btn.getAttribute('data-lead-preset') || '60';
        const leadInput = container.querySelector('#rt-lead-minutes');
        if (leadInput) leadInput.value = state.leadMinutesDraft;
        container.querySelectorAll('[data-lead-preset]').forEach((b) => {
          b.setAttribute(
            'aria-pressed',
            String(b.getAttribute('data-lead-preset') === state.leadMinutesDraft)
          );
        });
      });
    });

    container.querySelector('#rt-lead-minutes')?.addEventListener('input', (e) => {
      state.leadMinutesDraft = e.target.value;
      container.querySelectorAll('[data-lead-preset]').forEach((b) => {
        b.setAttribute(
          'aria-pressed',
          String(b.getAttribute('data-lead-preset') === state.leadMinutesDraft)
        );
      });
    });

    container.querySelector('#reminder-timing-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const nbVal = String(container.querySelector('#rt-night-before')?.value || '').slice(0, 5);
      const leadVal = Number(container.querySelector('#rt-lead-minutes')?.value);
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(nbVal)) {
        showToast('กรุณาระบุเวลาเตือนคืนก่อนหน้าในรูปแบบ HH:MM', 'error');
        return;
      }
      if (!Number.isInteger(leadVal) || leadVal < 0 || leadVal > 720) {
        showToast('เวลาเตือนล่วงหน้าในวันนั้นต้องเป็นจำนวนเต็มระหว่าง 0 ถึง 720 นาที', 'error');
        return;
      }
      state.savingTiming = true;
      draw();
      try {
        persistMembership(
          {
            reminder_night_before_time: nbVal,
            reminder_same_day_lead_minutes: leadVal,
          },
          `บันทึกเวลาแจ้งเตือนเรียบร้อย (คืนก่อน ${nbVal} น. • วันนั้นก่อน ${leadVal} นาที)`
        );
      } catch (err) {
        showToast(err?.message || 'ไม่สามารถบันทึกเวลาแจ้งเตือนได้', 'error');
        state.savingTiming = false;
        draw();
      }
    });

    // Weekly Recurring Session Events
    const openNew = () => openSessionModal(null);
    container.querySelector('#btn-add-session-2')?.addEventListener('click', openNew);
    container.querySelector('#btn-empty-add-session')?.addEventListener('click', openNew);

    container.querySelectorAll('[data-edit-session]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = sessions.find((s) => s.id === btn.getAttribute('data-edit-session'));
        if (target) openSessionModal(target);
      });
    });

    container.querySelectorAll('[data-delete-session]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-delete-session');
        const nextList = sessions.filter((s) => s.id !== id);
        try {
          persistMembership({ planned_sessions: nextList }, 'ลบตารางออกกำลังกายเรียบร้อย');
        } catch (err) {
          showToast(err?.message || 'ไม่สามารถลบตารางได้', 'error');
        }
      });
    });

    container.querySelector('#rest-mode-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const val = container.querySelector('#rest-until-input')?.value || null;
      state.savingRest = true;
      draw();
      try {
        persistMembership(
          { rest_mode_until: val },
          val
            ? `เปิดโหมดพักผ่อนถึง ${formatThaiDate(val, { includeWeekday: false })}`
            : 'ปิดโหมดพักผ่อนแล้ว'
        );
      } catch (err) {
        showToast(err?.message || 'ไม่สามารถอัปเดตโหมดพักผ่อนได้', 'error');
        state.savingRest = false;
        draw();
      }
    });

    container.querySelector('#btn-rest-7d')?.addEventListener('click', () => {
      const target = addDaysISO(todayIso, 7);
      state.savingRest = true;
      draw();
      try {
        persistMembership(
          { rest_mode_until: target },
          `เปิดโหมดพักผ่อน 7 วัน (ถึง ${formatThaiDate(target, { includeWeekday: false })})`
        );
      } catch (err) {
        showToast(err?.message || 'ไม่สามารถเปิดโหมดพักผ่อนได้', 'error');
        state.savingRest = false;
        draw();
      }
    });

    container.querySelector('#btn-rest-14d')?.addEventListener('click', () => {
      const target = addDaysISO(todayIso, 14);
      state.savingRest = true;
      draw();
      try {
        persistMembership(
          { rest_mode_until: target },
          `เปิดโหมดพักผ่อน 14 วัน (ถึง ${formatThaiDate(target, { includeWeekday: false })})`
        );
      } catch (err) {
        showToast(err?.message || 'ไม่สามารถเปิดโหมดพักผ่อนได้', 'error');
        state.savingRest = false;
        draw();
      }
    });

    container.querySelector('#btn-rest-clear')?.addEventListener('click', () => {
      state.savingRest = true;
      draw();
      try {
        persistMembership({ rest_mode_until: null }, 'ยกเลิกโหมดพักผ่อนเรียบร้อยแล้ว');
      } catch (err) {
        showToast(err?.message || 'ไม่สามารถยกเลิกโหมดพักผ่อนได้', 'error');
        state.savingRest = false;
        draw();
      }
    });

    container.querySelector('#goals-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const weeklyGoal = Number(container.querySelector('#weekly-goal-input')?.value);
      const inactivityDays = Number(container.querySelector('#inactivity-days-input')?.value);
      if (!Number.isInteger(weeklyGoal) || weeklyGoal < 1 || weeklyGoal > 7) {
        showToast('เป้าหมายต่อสัปดาห์ต้องอยู่ระหว่าง 1–7 วัน', 'error');
        return;
      }
      if (!Number.isInteger(inactivityDays) || inactivityDays < 1 || inactivityDays > 30) {
        showToast('เกณฑ์เตือนเมื่อเว้นช่วงต้องอยู่ระหว่าง 1–30 วัน', 'error');
        return;
      }

      state.savingGoals = true;
      draw();
      try {
        persistMembership(
          {
            weekly_goal_days: weeklyGoal,
            inactivity_alert_days: inactivityDays,
          },
          'บันทึกเป้าหมายและการแจ้งเตือนเรียบร้อย!'
        );
      } catch (err) {
        showToast(err?.message || 'ไม่สามารถบันทึกเป้าหมายได้', 'error');
        state.savingGoals = false;
        draw();
      }
    });

    container.querySelector('#btn-enable-notif')?.addEventListener('click', async () => {
      const perm = await requestNotificationPermission();
      state.notifPermission = perm;
      if (perm === 'granted') {
        showToast('เปิดใช้งานการแจ้งเตือนผ่านเบราว์เซอร์เรียบร้อย!', 'success');
      } else if (perm === 'denied') {
        showToast('การแจ้งเตือนถูกปิดกั้น กรุณาเปิดอนุญาตในการตั้งค่าเบราว์เซอร์', 'error');
      }
      if (container.isConnected) draw();
    });

    container.querySelector('#btn-test-notif')?.addEventListener('click', () => {
      const ok = sendTestNotification();
      if (ok) {
        showToast('ส่งการแจ้งเตือนทดสอบแล้ว!', 'success');
      } else {
        showToast('กรุณาเปิดอนุญาตการแจ้งเตือนก่อนทดสอบ', 'error');
      }
    });

    container.querySelector('#btn-download-ics')?.addEventListener('click', () => {
      try {
        localEngine.downloadPlanIcs();
        showToast('ดาวน์โหลดไฟล์ mygym-diary-plan.ics เรียบร้อย!', 'success');
      } catch (err) {
        showToast(err?.message || 'ไม่สามารถดาวน์โหลดไฟล์ .ics ได้', 'error');
      }
    });
  }

  draw();
}

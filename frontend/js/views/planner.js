/**
 * Planner & Alerts View (ตาราง & เตือน) — v2.1
 * - Scheduled Future Workout Plans section (Add / Quick Check-in / Edit & Reschedule / .ics / Skip / Delete)
 * - Reminder Timing Settings (night-before HH:MM + same-day lead minutes presets 15/30/60/120 + custom 0..720)
 * - Weekly Planned Sessions Manager (Add / Edit / Delete -> PUT /api/v1/membership)
 * - Weekly Goal Days (1-7) & Inactivity Alert Threshold (1-30)
 * - Rest / Vacation Mode (rest_mode_until date picker + quick "พัก 7 วัน" / "ยกเลิกโหมดพัก")
 * - Browser Notification Opt-in + Test Notification + iOS Safari Add-to-Home-Screen notice
 * - Calendar Sync: Authenticated .ics Blob download (recurring + scheduled plans with VALARM) + Google Calendar Quick-Add links
 */

import { api } from '../api.js';
import {
  CATEGORIES,
  CATEGORY_MAP,
  DURATION_PRESETS,
  REMINDER_MODE_MAP,
  REMINDER_MODES,
  SAME_DAY_LEAD_PRESETS,
  VENUES,
  WEEKDAYS,
} from '../constants.js';
import {
  getNotificationPermission,
  isIOSDevice,
  isStandalonePWA,
  requestNotificationPermission,
  sendTestNotification,
} from '../notifications.js';
import {
  addDaysISO,
  buildMembershipUpdatePayload,
  closeModal,
  escapeHtml,
  formatDurationShort,
  formatNumber,
  formatThaiDate,
  generateUUID,
  getCurrentTimeHHMM,
  getTodayISO,
  iconSvg,
  openModal,
  parseTagsInput,
  showToast,
} from '../utils.js';

export function renderPlannerView(container, ctx) {
  const {
    membership,
    memberships = [],
    scheduledPlans = [],
    summary,
    user,
    onRefresh,
  } = ctx;
  const todayIso = getTodayISO(user?.timezone);
  const tomorrowIso = addDaysISO(todayIso, 1);
  const allMemberships =
    memberships.length > 0 ? memberships : membership?.memberships || [];
  const activeMemberships = allMemberships.filter((m) => m.is_active);
  const memberNameMap = new Map(allMemberships.map((m) => [m.id, m.name]));

  const state = {
    planFilter: 'pending', // 'pending' | 'all'
    busyPlanId: null,
    savingGoals: false,
    savingRest: false,
    savingReminderTiming: false,
    nightBeforeTime: membership?.reminder_night_before_time || '20:00',
    sameDayLeadMinutes:
      membership?.reminder_same_day_lead_minutes !== null &&
      membership?.reminder_same_day_lead_minutes !== undefined
        ? String(membership.reminder_same_day_lead_minutes)
        : '60',
    downloadingIcs: false,
    googleLinks: null,
    loadingGoogleLinks: true,
    notifPermission: getNotificationPermission(),
  };

  function getSavedLocationsForVenue(venueType, specificMembershipId = null) {
    if (venueType === 'gym') {
      if (specificMembershipId) {
        const specific = allMemberships.find((m) => m.id === specificMembershipId);
        return Array.isArray(specific?.locations) ? specific.locations : [];
      }
      const source = activeMemberships.length > 0 ? activeMemberships : allMemberships;
      const seen = new Set();
      const result = [];
      for (const m of source) {
        for (const loc of m.locations || []) {
          const clean = String(loc || '').trim();
          if (!clean) continue;
          const key = clean.toLowerCase();
          if (!seen.has(key)) {
            seen.add(key);
            result.push(clean);
          }
        }
      }
      return result;
    }
    return Array.isArray(membership?.saved_locations) ? membership.saved_locations : [];
  }

  async function persistMembership(overrides, successMsg) {
    const payload = buildMembershipUpdatePayload(membership, overrides);
    await api.membership.update(payload);
    if (successMsg) showToast(successMsg, 'success');
    await onRefresh();
  }

  function openScheduledPlanModal(existing = null) {
    const isEdit = Boolean(existing);
    const defaultGym = activeMemberships.length > 0;
    const initial = existing || {
      plan_date: tomorrowIso,
      plan_time: '18:00',
      venue_type: defaultGym ? 'gym' : 'non_gym',
      membership_id: defaultGym ? activeMemberships[0]?.id || '' : '',
      category: defaultGym ? 'weight_training' : 'running',
      location_name: '',
      duration_minutes: '',
      workout_tags: [],
      note: '',
      reminder_mode: 'both',
    };

    const venue = initial.venue_type || 'gym';
    const selectedMemberId = initial.membership_id || '';
    const durStr =
      initial.duration_minutes !== null && initial.duration_minutes !== undefined
        ? String(initial.duration_minutes)
        : '';
    const reminderMode = initial.reminder_mode || 'both';

    openModal({
      title: isEdit ? 'แก้ไข / เลื่อนแผนออกกำลังกาย' : 'วางแผนออกกำลังกายวันใหม่',
      bodyHtml: `
        <form id="planner-scheduled-form" class="form-stack">
          <div class="form-grid-2">
            <div class="field">
              <label class="field-label" for="sp-date">วันที่วางแผน</label>
              <input id="sp-date" name="plan_date" type="date" class="input" required value="${escapeHtml(initial.plan_date || tomorrowIso)}" />
            </div>
            <div class="field">
              <label class="field-label" for="sp-time">เวลาที่ตั้งใจไป (24 ชม.)</label>
              <input id="sp-time" name="plan_time" type="time" class="input tabular-nums" required value="${escapeHtml(initial.plan_time || '18:00')}" />
            </div>
          </div>

          <div>
            <div class="field-label" style="margin-bottom: 6px;">การแจ้งเตือน</div>
            <input type="hidden" id="sp-reminder-mode" name="reminder_mode" value="${escapeHtml(reminderMode)}" />
            <div class="reminder-pills-grid" role="radiogroup" aria-label="เลือกรูปแบบการแจ้งเตือน">
              ${REMINDER_MODES.map((mode) => {
                const checked = reminderMode === mode.key;
                return `
                  <button
                    type="button"
                    role="radio"
                    aria-checked="${checked}"
                    class="reminder-mode-pill"
                    data-sp-reminder="${escapeHtml(mode.key)}"
                  >
                    ${escapeHtml(mode.shortLabel)}
                  </button>
                `;
              }).join('')}
            </div>
          </div>

          <div class="form-grid-2">
            <div class="field">
              <label class="field-label" for="sp-venue">สถานที่ (ประเภท)</label>
              <select id="sp-venue" name="venue_type" class="select">
                <option value="gym" ${venue === 'gym' ? 'selected' : ''}>สมาชิกยิม</option>
                <option value="non_gym" ${venue === 'non_gym' ? 'selected' : ''}>นอกยิม / ทั่วไป</option>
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
            <div class="field" id="sp-membership-row" ${venue === 'gym' ? '' : 'hidden'}>
              <label class="field-label" for="sp-membership">สมาชิกยิม (Member)</label>
              <select id="sp-membership" name="membership_id" class="select">
                <option value="" ${!selectedMemberId ? 'selected' : ''}>ไม่ระบุสมาชิก</option>
                ${allMemberships
                  .map(
                    (m) => `
                    <option value="${escapeHtml(m.id)}" ${selectedMemberId === m.id ? 'selected' : ''}>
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

          <div class="field">
            <label class="field-label" for="sp-duration">ระยะเวลาที่ตั้งใจ (ไม่บังคับ)</label>
            <div class="duration-preset-grid" id="sp-duration-presets" role="group" aria-label="เลือกระยะเวลาด่วน" data-venue="${escapeHtml(venue)}">
              ${DURATION_PRESETS.map((preset) => {
                const pressed = durStr === String(preset.minutes);
                return `
                  <button
                    type="button"
                    class="duration-preset-btn tabular-nums"
                    data-venue="${escapeHtml(venue)}"
                    data-sp-duration="${preset.minutes}"
                    aria-pressed="${pressed}"
                  >
                    ${escapeHtml(preset.label)}
                  </button>
                `;
              }).join('')}
            </div>
            <div class="duration-custom-row">
              <input
                id="sp-duration"
                name="duration_minutes"
                type="number"
                min="1"
                max="1440"
                inputmode="numeric"
                class="input tabular-nums"
                placeholder="หรือกรอกเวลาเอง (นาที) เช่น 45, 90..."
                value="${escapeHtml(durStr)}"
              />
            </div>
          </div>

          <div class="field">
            <label class="field-label" for="sp-location">สถานที่ / สาขา (ไม่บังคับ)</label>
            <input id="sp-location" name="location_name" type="text" maxlength="120" class="input" placeholder="เช่น สาขาพระราม 9, สวนลุมพินี" value="${escapeHtml(initial.location_name || '')}" />
            <div class="location-chips-row" id="sp-location-chips"></div>
          </div>

          <div class="field">
            <label class="field-label" for="sp-tags">แท็ก (คั่นด้วยจุลภาค)</label>
            <input id="sp-tags" name="workout_tags" type="text" class="input" placeholder="เช่น PushDay, Zone2" value="${escapeHtml((initial.workout_tags || []).join(', '))}" />
          </div>

          <div class="field">
            <label class="field-label" for="sp-note">โน้ตเพิ่มเติม (ไม่บังคับ)</label>
            <textarea id="sp-note" name="note" maxlength="1000" class="textarea" placeholder="เช่น เตรียมชุดวิ่ง / ฝึก Leg Day...">${escapeHtml(initial.note || '')}</textarea>
          </div>

          <p class="future-plan-helper" style="margin: 0; text-align: left;">ยังไม่นับเข้าจำนวนครั้งหรือหารค่าสมาชิกจนกว่าจะกดเช็คอินจริง</p>

          <div class="modal-footer">
            <button type="button" class="btn btn-secondary" data-modal-cancel>ยกเลิก</button>
            <button type="submit" class="btn btn-primary" id="sp-submit-btn">${isEdit ? 'บันทึกการแก้ไข' : '📅 บันทึกแผนล่วงหน้า'}</button>
          </div>
        </form>
      `,
      onMount(panel) {
        panel.querySelector('[data-modal-cancel]')?.addEventListener('click', closeModal);

        const venueSelect = panel.querySelector('#sp-venue');
        const memberRow = panel.querySelector('#sp-membership-row');
        const memberSelect = panel.querySelector('#sp-membership');
        const durInput = panel.querySelector('#sp-duration');
        const durGrid = panel.querySelector('#sp-duration-presets');
        const locInput = panel.querySelector('#sp-location');
        const chipsRow = panel.querySelector('#sp-location-chips');
        const reminderHidden = panel.querySelector('#sp-reminder-mode');

        panel.querySelectorAll('[data-sp-reminder]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const val = btn.getAttribute('data-sp-reminder') || 'both';
            if (reminderHidden) reminderHidden.value = val;
            panel.querySelectorAll('[data-sp-reminder]').forEach((b) => {
              b.setAttribute('aria-checked', String(b.getAttribute('data-sp-reminder') === val));
            });
          });
        });

        const syncDur = () => {
          const val = String(durInput?.value || '').trim();
          const v = venueSelect?.value || 'gym';
          if (durGrid) durGrid.setAttribute('data-venue', v);
          panel.querySelectorAll('[data-sp-duration]').forEach((btn) => {
            btn.setAttribute('data-venue', v);
            btn.setAttribute('aria-pressed', String(val === btn.getAttribute('data-sp-duration')));
          });
        };

        const renderLocChips = () => {
          if (!chipsRow) return;
          const v = venueSelect?.value || 'gym';
          const chosenMemberId = v === 'gym' ? memberSelect?.value || null : null;
          const savedList = getSavedLocationsForVenue(v, chosenMemberId);
          if (savedList.length === 0) {
            chipsRow.innerHTML = '';
            return;
          }
          const current = String(locInput?.value || '').trim().toLowerCase();
          chipsRow.innerHTML = savedList
            .map((loc) => {
              const isActive = current && current === loc.toLowerCase();
              return `
                <button
                  type="button"
                  class="loc-chip ${isActive ? 'is-active' : ''}"
                  data-venue="${escapeHtml(v)}"
                  data-sp-loc-chip="${escapeHtml(loc)}"
                >
                  ${iconSvg('icon-pin', 'icon-sm')}
                  <span>${escapeHtml(loc)}</span>
                </button>
              `;
            })
            .join('');

          chipsRow.querySelectorAll('[data-sp-loc-chip]').forEach((btn) => {
            btn.addEventListener('click', () => {
              const loc = btn.getAttribute('data-sp-loc-chip') || '';
              if (locInput) {
                locInput.value =
                  locInput.value.trim().toLowerCase() === loc.toLowerCase() ? '' : loc;
              }
              renderLocChips();
            });
          });
        };

        venueSelect?.addEventListener('change', () => {
          if (memberRow) memberRow.hidden = venueSelect.value !== 'gym';
          syncDur();
          renderLocChips();
        });
        memberSelect?.addEventListener('change', renderLocChips);
        locInput?.addEventListener('input', renderLocChips);

        panel.querySelectorAll('[data-sp-duration]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const mins = btn.getAttribute('data-sp-duration') || '';
            if (durInput) {
              durInput.value = String(durInput.value).trim() === mins ? '' : mins;
            }
            syncDur();
          });
        });
        durInput?.addEventListener('input', syncDur);

        syncDur();
        renderLocChips();

        panel.querySelector('#planner-scheduled-form')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          const submitBtn = panel.querySelector('#sp-submit-btn');

          const planTime = String(fd.get('plan_time') || '18:00').slice(0, 5);
          if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(planTime)) {
            showToast('กรุณาระบุเวลาในรูปแบบ HH:MM (เช่น 18:00)', 'error');
            return;
          }

          const durationRaw = String(fd.get('duration_minutes') || '').trim();
          const durationNum = durationRaw ? Number(durationRaw) : null;
          if (
            durationNum !== null &&
            (!Number.isFinite(durationNum) || durationNum <= 0 || durationNum > 1440)
          ) {
            showToast('ระยะเวลาต้องอยู่ระหว่าง 1 ถึง 1,440 นาที', 'error');
            return;
          }

          const venueVal = String(fd.get('venue_type') || 'gym');
          const memberVal = String(fd.get('membership_id') || '').trim() || null;

          const payload = {
            plan_date: String(fd.get('plan_date') || tomorrowIso),
            plan_time: planTime,
            venue_type: venueVal,
            membership_id: venueVal === 'gym' ? memberVal : null,
            category: String(fd.get('category') || 'weight_training'),
            location_name: String(fd.get('location_name') || '').trim() || null,
            duration_minutes: durationNum ? Math.round(durationNum) : null,
            workout_tags: parseTagsInput(String(fd.get('workout_tags') || '')),
            note: String(fd.get('note') || '').trim() || null,
            reminder_mode: String(fd.get('reminder_mode') || 'both'),
          };

          if (submitBtn) submitBtn.disabled = true;
          try {
            if (isEdit) {
              await api.plans.update(existing.id, payload);
              closeModal();
              showToast('อัปเดตแผนออกกำลังกายเรียบร้อย!', 'success');
            } else {
              const created = await api.plans.create(payload);
              closeModal();
              showToast(
                '📅 เพิ่มแผนออกกำลังกายล่วงหน้าเรียบร้อย!',
                'success',
                6000,
                created?.id
                  ? {
                      actionLabel: '📅 .ics',
                      onAction: async () => {
                        try {
                          await api.calendar.downloadScheduledPlanIcs(
                            created.id,
                            `mygym-plan-${created.plan_date}.ics`
                          );
                        } catch (err) {
                          showToast(err?.message || 'ไม่สามารถดาวน์โหลดไฟล์ .ics ได้', 'error');
                        }
                      },
                    }
                  : null
              );
            }
            await onRefresh();
          } catch (err) {
            showToast(err?.message || 'ไม่สามารถบันทึกแผนออกกำลังกายได้', 'error');
            if (submitBtn) submitBtn.disabled = false;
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
            <label class="field-label" for="ps-location">สถานที่ / สาขา (ไม่บังคับ)</label>
            <input id="ps-location" name="location" type="text" maxlength="120" list="ps-location-datalist" class="input" placeholder="เช่น Fitness First พระราม 9, สวนลุมพินี, Urban Playground" value="${escapeHtml(initial.location || '')}" />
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

        const venueSelect = panel.querySelector('#ps-venue');
        const locInput = panel.querySelector('#ps-location');
        const datalistEl = panel.querySelector('#ps-location-datalist');
        const chipsRow = panel.querySelector('#ps-location-chips');

        const renderPlannerLocationChips = () => {
          const venue = venueSelect?.value || 'gym';
          const savedList = getSavedLocationsForVenue(venue);
          if (datalistEl) {
            datalistEl.innerHTML = savedList
              .map((loc) => `<option value="${escapeHtml(loc)}"></option>`)
              .join('');
          }
          if (!chipsRow) return;
          if (savedList.length === 0) {
            chipsRow.innerHTML = '';
            return;
          }
          const current = String(locInput?.value || '').trim().toLowerCase();
          chipsRow.innerHTML = savedList
            .map((loc) => {
              const isActive = current && current === loc.toLowerCase();
              return `
                <button
                  type="button"
                  class="loc-chip ${isActive ? 'is-active' : ''}"
                  data-venue="${escapeHtml(venue)}"
                  data-ps-loc-chip="${escapeHtml(loc)}"
                >
                  ${iconSvg('icon-pin', 'icon-sm')}
                  <span>${escapeHtml(loc)}</span>
                </button>
              `;
            })
            .join('');

          chipsRow.querySelectorAll('[data-ps-loc-chip]').forEach((btn) => {
            btn.addEventListener('click', () => {
              const loc = btn.getAttribute('data-ps-loc-chip') || '';
              if (locInput) {
                locInput.value =
                  locInput.value.trim().toLowerCase() === loc.toLowerCase() ? '' : loc;
              }
              renderPlannerLocationChips();
            });
          });
        };

        venueSelect?.addEventListener('change', renderPlannerLocationChips);
        locInput?.addEventListener('input', renderPlannerLocationChips);
        renderPlannerLocationChips();

        panel.querySelector('#session-modal-form')?.addEventListener('submit', async (e) => {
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
            await persistMembership(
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

  function isPlannerMounted() {
    if (!container.isConnected) return false;
    if (typeof ctx.getActiveTab === 'function') {
      return ctx.getActiveTab() === 'planner';
    }
    const hash = (window.location.hash || '').replace(/^#\/?/, '').trim();
    return hash === 'planner';
  }

  async function loadGoogleLinks() {
    state.loadingGoogleLinks = true;
    try {
      const links = await api.calendar.googleLinks();
      if (!isPlannerMounted()) return;
      state.googleLinks = links;
    } catch {
      if (!isPlannerMounted()) return;
      state.googleLinks = [];
    } finally {
      state.loadingGoogleLinks = false;
      if (isPlannerMounted()) {
        draw();
      }
    }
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

  function renderScheduledPlansSection() {
    const nowHHMM = getCurrentTimeHHMM(user?.timezone);
    const allSorted = [...(scheduledPlans || [])].sort(
      (a, b) =>
        String(a.plan_date).localeCompare(String(b.plan_date)) ||
        String(a.plan_time || '').localeCompare(String(b.plan_time || ''))
    );
    const pendingPlans = allSorted.filter((p) => p.status === 'planned');
    const visiblePlans = state.planFilter === 'pending' ? pendingPlans : allSorted;

    return `
      <section class="card" aria-labelledby="scheduled-plans-heading">
        <div class="card-header">
          <div>
            <h2 id="scheduled-plans-heading" class="card-title">📅 แผนล่วงหน้าตามวันที่ (Scheduled Plans)</h2>
            <p class="card-subtitle">วางแผนเฉพาะวันพร้อมเตือนคืนก่อนหน้าและในวันนั้น — เช็คอินจริงเพื่อคำนวณ ROI</p>
          </div>
          <div class="row-inline">
            ${
              allSorted.length > pendingPlans.length
                ? `
              <div class="pill-group" role="group" aria-label="กรองสถานะแผนล่วงหน้า">
                <button type="button" class="filter-pill ${state.planFilter === 'pending' ? 'is-active' : ''}" data-plan-filter="pending">
                  ที่รออยู่ (${formatNumber(pendingPlans.length)})
                </button>
                <button type="button" class="filter-pill ${state.planFilter === 'all' ? 'is-active' : ''}" data-plan-filter="all">
                  ทั้งหมด (${formatNumber(allSorted.length)})
                </button>
              </div>
            `
                : ''
            }
            <button type="button" class="btn btn-primary btn-sm" id="btn-add-scheduled-plan">+ วางแผนวันใหม่</button>
          </div>
        </div>

        ${
          visiblePlans.length === 0
            ? `
          <div class="empty-state">
            <div class="empty-state-icon">${iconSvg('icon-calendar-plus', 'icon-lg')}</div>
            <p class="empty-state-title">ยังไม่มีแผนล่วงหน้าที่รออยู่</p>
            <p class="empty-state-desc">ลองลงแผนสำหรับวันพรุ่งนี้หรือปลายสัปดาห์ ระบบจะแจ้งเตือนคืนก่อนหน้าและก่อนถึงเวลาออกกำลังกาย</p>
            <button type="button" class="btn btn-primary btn-sm" id="btn-empty-add-scheduled-plan">+ วางแผนวันใหม่</button>
          </div>
        `
            : `
          <div class="stack">
            ${visiblePlans
              .map((plan) => {
                const cat = CATEGORY_MAP[plan.category] || {
                  key: plan.category,
                  label: plan.category,
                  icon: 'icon-outdoor_sport',
                };
                const venue = VENUES[plan.venue_type] || VENUES.gym;
                const resolvedMemberName =
                  plan.venue_type === 'gym'
                    ? plan.membership_name ||
                      (plan.membership_id ? memberNameMap.get(plan.membership_id) : null)
                    : null;
                const reminderLabel =
                  REMINDER_MODE_MAP[plan.reminder_mode]?.shortLabel || 'แจ้งเตือน';
                const isBusy = state.busyPlanId === plan.id;

                let statusBadge = `<span class="plan-state-badge is-upcoming">📅 นัดล่วงหน้า</span>`;
                if (plan.status === 'completed') {
                  statusBadge = `<span class="plan-state-badge is-completed">✓ เช็คอินแล้ว</span>`;
                } else if (plan.status === 'skipped') {
                  statusBadge = `<span class="plan-state-badge is-skipped">ข้ามแล้ว</span>`;
                } else if (plan.plan_date < todayIso) {
                  statusBadge = `<span class="plan-state-badge is-overdue">⏳ ค้างเช็คอิน</span>`;
                } else if (plan.plan_date === todayIso) {
                  statusBadge =
                    nowHHMM >= (plan.plan_time || '18:00')
                      ? `<span class="plan-state-badge is-due-now">🔔 ถึงเวลาแล้ว</span>`
                      : `<span class="plan-state-badge is-today">📅 วันนี้</span>`;
                }

                const canQuickCheckin = plan.status === 'planned' && plan.plan_date <= todayIso;
                const metaParts = [];
                if (plan.location_name) metaParts.push(plan.location_name);
                if (plan.duration_minutes) metaParts.push(formatDurationShort(plan.duration_minutes));
                metaParts.push(`เตือน: ${reminderLabel}`);
                if (plan.note) metaParts.push(plan.note);

                return `
                  <article class="plan-list-item ${plan.status !== 'planned' ? 'is-muted' : ''}">
                    <div class="plan-list-main">
                      <div class="plan-date-pill tabular-nums">
                        <strong>${escapeHtml(formatThaiDate(plan.plan_date, { includeWeekday: true }))}</strong>
                        <span>${escapeHtml(plan.plan_time || '18:00')}</span>
                      </div>
                      <div class="plan-list-body">
                        <div class="row-inline">
                          ${statusBadge}
                          <span class="token-pill" data-category="${escapeHtml(cat.key)}">
                            ${iconSvg(cat.icon, 'icon-sm')}
                            <span>${escapeHtml(cat.label)}</span>
                          </span>
                          <span class="token-pill" data-venue="${escapeHtml(venue.key)}">${escapeHtml(venue.shortLabel)}</span>
                          ${
                            resolvedMemberName
                              ? `<span class="member-badge-sm" title="${escapeHtml(resolvedMemberName)}">${escapeHtml(resolvedMemberName)}</span>`
                              : ''
                          }
                        </div>
                        <div class="text-xs text-muted tabular-nums" style="margin-top: 5px;">
                          ${escapeHtml(metaParts.join(' • '))}
                        </div>
                      </div>
                    </div>

                    <div class="plan-list-actions">
                      ${
                        canQuickCheckin
                          ? `
                        <button
                          type="button"
                          class="btn ${plan.venue_type === 'gym' ? 'btn-primary' : 'btn-accent'} btn-sm"
                          data-sp-checkin="${escapeHtml(plan.id)}"
                          ${isBusy ? 'disabled' : ''}
                        >
                          ${isBusy ? '<span class="spinner" aria-hidden="true"></span>' : ''}
                          <span>${plan.plan_date < todayIso ? '✓ เช็คอินย้อนหลัง' : '✓ เช็คอินตามแผน'}</span>
                        </button>
                      `
                          : ''
                      }
                      ${
                        plan.status !== 'completed'
                          ? `<button type="button" class="btn btn-secondary btn-sm" data-sp-edit="${escapeHtml(plan.id)}" ${isBusy ? 'disabled' : ''}>แก้ไข / เลื่อนวัน</button>`
                          : ''
                      }
                      ${
                        plan.status === 'planned'
                          ? `
                        <button type="button" class="btn btn-ghost btn-sm" data-sp-ics="${escapeHtml(plan.id)}" ${isBusy ? 'disabled' : ''}>📅 .ics</button>
                        <button type="button" class="btn btn-ghost btn-sm" data-sp-skip="${escapeHtml(plan.id)}" ${isBusy ? 'disabled' : ''}>ข้าม</button>
                      `
                          : ''
                      }
                      ${
                        plan.status === 'skipped'
                          ? `<button type="button" class="btn btn-ghost btn-sm" data-sp-restore="${escapeHtml(plan.id)}" ${isBusy ? 'disabled' : ''}>กู้คืนแผน</button>`
                          : ''
                      }
                      <button type="button" class="btn btn-ghost btn-sm" style="color: var(--status-danger-fg);" data-sp-delete="${escapeHtml(plan.id)}" ${isBusy ? 'disabled' : ''}>ลบ</button>
                    </div>
                  </article>
                `;
              })
              .join('')}
          </div>
        `
        }
      </section>
    `;
  }

  function draw() {
    const sessions = [...(membership?.planned_sessions || [])].sort(
      (a, b) => a.weekday - b.weekday || String(a.time).localeCompare(String(b.time))
    );
    const isRestActive = Boolean(summary?.overall_stats?.is_rest_mode_active);
    const showIosTip = isIOSDevice() && !isStandalonePWA();

    container.innerHTML = `
      <div class="page-header">
        <div>
          <h1 class="page-title">ตารางออกกำลังกาย &amp; การแจ้งเตือน</h1>
          <p class="page-subtitle">วางแผนล่วงหน้าตามวันที่ จัดการตารางประจำสัปดาห์ และตั้งค่าการแจ้งเตือน</p>
        </div>
        <button type="button" class="btn btn-primary btn-sm" id="btn-header-add-plan">+ วางแผนวันใหม่</button>
      </div>

      <div class="stack">
        <!-- Scheduled Future Workout Plans Section (v2.1) -->
        ${renderScheduledPlansSection()}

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
                ${state.savingGoals ? '<span class="spinner" aria-hidden="true"></span>' : ''}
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
              <p class="card-subtitle">กำหนดวัน เวลา และประเภทกีฬาเพื่อรับการแจ้งเตือนและซิงก์เข้าปฏิทิน</p>
            </div>
            <button type="button" class="btn btn-teal-outline btn-sm" id="btn-add-session-2">+ เพิ่มรายการ</button>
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

        <!-- Notifications, Reminder Timing & Calendar Sync Card -->
        <section class="card" aria-labelledby="sync-card-heading">
          <div class="card-header">
            <div>
              <h2 id="sync-card-heading" class="card-title">การแจ้งเตือน &amp; ซิงก์ปฏิทิน</h2>
              <p class="card-subtitle">ตั้งเวลาเตือนล่วงหน้าและเชื่อมต่อเข้ากับ Apple Calendar, Google Calendar หรือ Outlook</p>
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

            <!-- Reminder Timing Controls (v2.1) -->
            <form id="reminder-timing-form" class="reminder-timing-box form-stack">
              <div>
                <div style="font-weight: var(--weight-bold); font-size: var(--text-sm); color: var(--ink-primary);">
                  ตั้งค่าเวลาแจ้งเตือน (Reminder Timing)
                </div>
                <div class="text-xs text-muted">ใช้กับทั้งแบนเนอร์ในแอป การแจ้งเตือนเบราว์เซอร์ และ VALARM ในไฟล์ปฏิทิน .ics</div>
              </div>

              <div class="form-grid-2">
                <div class="field">
                  <label class="field-label" for="reminder-night-time">เวลาเตือนคืนก่อนหน้า</label>
                  <input
                    id="reminder-night-time"
                    name="reminder_night_before_time"
                    type="time"
                    required
                    class="input tabular-nums"
                    value="${escapeHtml(state.nightBeforeTime)}"
                  />
                  <span class="field-hint">ค่าเริ่มต้น 20:00 น. ของวันก่อนถึงวันนัด</span>
                </div>

                <div class="field">
                  <label class="field-label" for="reminder-lead-minutes">เตือนก่อนถึงเวลาในวันนั้น (นาที)</label>
                  <div class="duration-preset-grid" role="group" aria-label="เลือกเวลาเตือนล่วงหน้าในวันนั้น">
                    ${SAME_DAY_LEAD_PRESETS.map((mins) => {
                      const pressed = String(state.sameDayLeadMinutes) === String(mins);
                      return `
                        <button
                          type="button"
                          class="duration-preset-btn tabular-nums"
                          data-lead-preset="${mins}"
                          aria-pressed="${pressed}"
                        >
                          ${escapeHtml(formatDurationShort(mins))}
                        </button>
                      `;
                    }).join('')}
                  </div>
                  <div class="duration-custom-row">
                    <input
                      id="reminder-lead-minutes"
                      name="reminder_same_day_lead_minutes"
                      type="number"
                      min="0"
                      max="720"
                      inputmode="numeric"
                      required
                      class="input tabular-nums"
                      placeholder="กำหนดเอง 0–720 นาที"
                      value="${escapeHtml(state.sameDayLeadMinutes)}"
                    />
                  </div>
                </div>
              </div>

              <div>
                <button type="submit" class="btn btn-primary btn-sm" id="btn-save-reminder-timing" ${state.savingReminderTiming ? 'disabled' : ''}>
                  ${state.savingReminderTiming ? '<span class="spinner" aria-hidden="true"></span>' : ''}
                  <span>บันทึกเวลาแจ้งเตือน</span>
                </button>
              </div>
            </form>

            ${
              showIosTip
                ? `
              <div class="alert-banner severity-info">
                <div class="alert-body">
                  <p class="alert-title">เคล็ดลับสำหรับ iPhone / iPad (iOS Safari)</p>
                  <p class="alert-message">กดปุ่มแชร์ (Share) แล้วเลือก "เพิ่มไปยังหน้าจอโฮม (Add to Home Screen)" เพื่อใช้งานแบบ PWA เต็มหน้าจอและรองรับการแจ้งเตือนได้ดีขึ้น</p>
                </div>
              </div>
            `
                : ''
            }

            <div class="divider"></div>

            <div class="row-between">
              <div>
                <div style="font-weight: var(--weight-semibold); font-size: var(--text-sm);">ดาวน์โหลดไฟล์ปฏิทิน (.ics)</div>
                <div class="text-xs text-muted">รองรับ Apple Calendar, Google Calendar และ Outlook — ส่งออกทั้งตารางประจำสัปดาห์และแผนล่วงหน้าตามวันที่พร้อมการแจ้งเตือน (VALARM)</div>
              </div>
              <button type="button" class="btn btn-teal-outline btn-sm" id="btn-download-ics" ${state.downloadingIcs ? 'disabled' : ''}>
                ${
                  state.downloadingIcs
                    ? '<span class="spinner" aria-hidden="true"></span>'
                    : iconSvg('icon-calendar-plus', 'icon-sm')
                }
                <span>ดาวน์โหลด .ics</span>
              </button>
            </div>

            <div>
              <div style="font-weight: var(--weight-semibold); font-size: var(--text-sm); margin-bottom: 4px;">เพิ่มลง Google Calendar แบบด่วน</div>
              ${
                state.loadingGoogleLinks
                  ? `<p class="text-xs text-muted">กำลังโหลดลิงก์ Google Calendar...</p>`
                  : !state.googleLinks || state.googleLinks.length === 0
                    ? `<p class="text-xs text-muted">เพิ่มตารางออกกำลังกายด้านบนก่อนเพื่อสร้างลิงก์เพิ่มลง Google Calendar</p>`
                    : `
                  <div class="gcal-list">
                    ${state.googleLinks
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
    // Scheduled Plans handlers
    const openNewPlan = () => openScheduledPlanModal(null);
    container.querySelector('#btn-header-add-plan')?.addEventListener('click', openNewPlan);
    container.querySelector('#btn-add-scheduled-plan')?.addEventListener('click', openNewPlan);
    container.querySelector('#btn-empty-add-scheduled-plan')?.addEventListener('click', openNewPlan);

    container.querySelectorAll('[data-plan-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.planFilter = btn.getAttribute('data-plan-filter') || 'pending';
        draw();
      });
    });

    container.querySelectorAll('[data-sp-checkin]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-sp-checkin');
        if (!id || state.busyPlanId) return;
        state.busyPlanId = id;
        draw();
        try {
          await api.plans.checkin(id);
          showToast('เช็คอินตามแผนเรียบร้อย!', 'success');
          await onRefresh();
        } catch (err) {
          showToast(err?.message || 'ไม่สามารถเช็คอินตามแผนได้', 'error');
          state.busyPlanId = null;
          if (isPlannerMounted()) draw();
        }
      });
    });

    container.querySelectorAll('[data-sp-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-sp-edit');
        const target = (scheduledPlans || []).find((p) => p.id === id);
        if (target) openScheduledPlanModal(target);
      });
    });

    container.querySelectorAll('[data-sp-ics]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-sp-ics');
        const target = (scheduledPlans || []).find((p) => p.id === id);
        if (!target || state.busyPlanId) return;
        state.busyPlanId = id;
        draw();
        try {
          await api.calendar.downloadScheduledPlanIcs(
            target.id,
            `mygym-plan-${target.plan_date}.ics`
          );
          showToast(`ดาวน์โหลด mygym-plan-${target.plan_date}.ics เรียบร้อย!`, 'success');
        } catch (err) {
          showToast(err?.message || 'ไม่สามารถดาวน์โหลดไฟล์ .ics ได้', 'error');
        } finally {
          state.busyPlanId = null;
          if (isPlannerMounted()) draw();
        }
      });
    });

    container.querySelectorAll('[data-sp-skip]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-sp-skip');
        if (!id || state.busyPlanId) return;
        state.busyPlanId = id;
        draw();
        try {
          await api.plans.update(id, { status: 'skipped' });
          showToast('ข้ามแผนออกกำลังกายเรียบร้อยแล้ว', 'info');
          await onRefresh();
        } catch (err) {
          showToast(err?.message || 'ไม่สามารถข้ามแผนได้', 'error');
          state.busyPlanId = null;
          if (isPlannerMounted()) draw();
        }
      });
    });

    container.querySelectorAll('[data-sp-restore]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-sp-restore');
        if (!id || state.busyPlanId) return;
        state.busyPlanId = id;
        draw();
        try {
          await api.plans.update(id, { status: 'planned' });
          showToast('กู้คืนแผนออกกำลังกายเรียบร้อย!', 'success');
          await onRefresh();
        } catch (err) {
          showToast(err?.message || 'ไม่สามารถกู้คืนแผนได้', 'error');
          state.busyPlanId = null;
          if (isPlannerMounted()) draw();
        }
      });
    });

    container.querySelectorAll('[data-sp-delete]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-sp-delete');
        if (!id || state.busyPlanId) return;
        state.busyPlanId = id;
        draw();
        try {
          await api.plans.remove(id);
          showToast('ลบแผนออกกำลังกายเรียบร้อยแล้ว', 'success');
          await onRefresh();
        } catch (err) {
          showToast(err?.message || 'ไม่สามารถลบแผนได้', 'error');
          state.busyPlanId = null;
          if (isPlannerMounted()) draw();
        }
      });
    });

    // Weekly recurring sessions handlers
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
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-delete-session');
        const nextList = sessions.filter((s) => s.id !== id);
        try {
          await persistMembership({ planned_sessions: nextList }, 'ลบตารางออกกำลังกายเรียบร้อย');
        } catch (err) {
          showToast(err?.message || 'ไม่สามารถลบตารางได้', 'error');
        }
      });
    });

    container.querySelector('#rest-mode-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const val = container.querySelector('#rest-until-input')?.value || null;
      state.savingRest = true;
      draw();
      try {
        await persistMembership(
          { rest_mode_until: val },
          val ? `เปิดโหมดพักผ่อนถึง ${formatThaiDate(val, { includeWeekday: false })}` : 'ปิดโหมดพักผ่อนแล้ว'
        );
      } catch (err) {
        showToast(err?.message || 'ไม่สามารถอัปเดตโหมดพักผ่อนได้', 'error');
        state.savingRest = false;
        if (isPlannerMounted()) draw();
      }
    });

    container.querySelector('#btn-rest-7d')?.addEventListener('click', async () => {
      const target = addDaysISO(todayIso, 7);
      state.savingRest = true;
      draw();
      try {
        await persistMembership(
          { rest_mode_until: target },
          `เปิดโหมดพักผ่อน 7 วัน (ถึง ${formatThaiDate(target, { includeWeekday: false })})`
        );
      } catch (err) {
        showToast(err?.message || 'ไม่สามารถเปิดโหมดพักผ่อนได้', 'error');
        state.savingRest = false;
        if (isPlannerMounted()) draw();
      }
    });

    container.querySelector('#btn-rest-14d')?.addEventListener('click', async () => {
      const target = addDaysISO(todayIso, 14);
      state.savingRest = true;
      draw();
      try {
        await persistMembership(
          { rest_mode_until: target },
          `เปิดโหมดพักผ่อน 14 วัน (ถึง ${formatThaiDate(target, { includeWeekday: false })})`
        );
      } catch (err) {
        showToast(err?.message || 'ไม่สามารถเปิดโหมดพักผ่อนได้', 'error');
        state.savingRest = false;
        if (isPlannerMounted()) draw();
      }
    });

    container.querySelector('#btn-rest-clear')?.addEventListener('click', async () => {
      state.savingRest = true;
      draw();
      try {
        await persistMembership({ rest_mode_until: null }, 'ยกเลิกโหมดพักผ่อนเรียบร้อยแล้ว');
      } catch (err) {
        showToast(err?.message || 'ไม่สามารถยกเลิกโหมดพักผ่อนได้', 'error');
        state.savingRest = false;
        if (isPlannerMounted()) draw();
      }
    });

    container.querySelector('#goals-form')?.addEventListener('submit', async (e) => {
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
        await persistMembership(
          {
            weekly_goal_days: weeklyGoal,
            inactivity_alert_days: inactivityDays,
          },
          'บันทึกเป้าหมายและการแจ้งเตือนเรียบร้อย!'
        );
      } catch (err) {
        showToast(err?.message || 'ไม่สามารถบันทึกเป้าหมายได้', 'error');
        state.savingGoals = false;
        if (isPlannerMounted()) draw();
      }
    });

    // Reminder Timing handlers
    const nightTimeInput = container.querySelector('#reminder-night-time');
    const leadInput = container.querySelector('#reminder-lead-minutes');

    const syncLeadPresetButtons = () => {
      const val = String(leadInput?.value ?? '').trim();
      container.querySelectorAll('[data-lead-preset]').forEach((btn) => {
        btn.setAttribute('aria-pressed', String(val === btn.getAttribute('data-lead-preset')));
      });
    };

    nightTimeInput?.addEventListener('input', (e) => {
      if (e.target.value) state.nightBeforeTime = e.target.value.slice(0, 5);
    });

    container.querySelectorAll('[data-lead-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mins = btn.getAttribute('data-lead-preset') || '60';
        state.sameDayLeadMinutes = mins;
        if (leadInput) leadInput.value = mins;
        syncLeadPresetButtons();
      });
    });

    leadInput?.addEventListener('input', (e) => {
      state.sameDayLeadMinutes = e.target.value;
      syncLeadPresetButtons();
    });

    container.querySelector('#reminder-timing-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const nightTime = String(nightTimeInput?.value || '20:00').slice(0, 5);
      const leadRaw = String(leadInput?.value ?? '').trim();
      const leadMins = Number(leadRaw);

      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(nightTime)) {
        showToast('กรุณาระบุเวลาเตือนคืนก่อนหน้าในรูปแบบ HH:MM (เช่น 20:00)', 'error');
        return;
      }
      if (leadRaw === '' || !Number.isInteger(leadMins) || leadMins < 0 || leadMins > 720) {
        showToast('เวลาเตือนก่อนในวันนั้นต้องเป็นจำนวนเต็มระหว่าง 0–720 นาที', 'error');
        return;
      }

      state.nightBeforeTime = nightTime;
      state.sameDayLeadMinutes = String(leadMins);
      state.savingReminderTiming = true;
      draw();
      try {
        await persistMembership(
          {
            reminder_night_before_time: nightTime,
            reminder_same_day_lead_minutes: leadMins,
          },
          'บันทึกเวลาแจ้งเตือนเรียบร้อย!'
        );
      } catch (err) {
        showToast(err?.message || 'ไม่สามารถบันทึกเวลาแจ้งเตือนได้', 'error');
        state.savingReminderTiming = false;
        if (isPlannerMounted()) draw();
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
      if (isPlannerMounted()) draw();
    });

    container.querySelector('#btn-test-notif')?.addEventListener('click', () => {
      const ok = sendTestNotification();
      if (ok) {
        showToast('ส่งการแจ้งเตือนทดสอบแล้ว!', 'success');
      } else {
        showToast('กรุณาเปิดอนุญาตการแจ้งเตือนก่อนทดสอบ', 'error');
      }
    });

    container.querySelector('#btn-download-ics')?.addEventListener('click', async () => {
      state.downloadingIcs = true;
      draw();
      try {
        await api.calendar.downloadIcs();
        showToast('ดาวน์โหลดไฟล์ mygym-diary-plan.ics เรียบร้อย!', 'success');
      } catch (err) {
        showToast(err?.message || 'ไม่สามารถดาวน์โหลดไฟล์ .ics ได้', 'error');
      } finally {
        state.downloadingIcs = false;
        if (isPlannerMounted()) draw();
      }
    });
  }

  draw();
  loadGoogleLinks();
}

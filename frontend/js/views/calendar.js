/**
 * Calendar & Log View (ปฏิทิน & บันทึก) — v2
 * - Venue + Member (#cal-member-filter -> GET /api/v1/checkins?membership_id=...) + 7-Category Filter Bar
 * - Interactive Monthly Calendar Grid (click date for Day Detail + Quick Backfill Check-in)
 * - 52-Week Annual Activity Heatmap with tooltips
 * - Full Check-in History List with emerald Member badge, Edit Modal (PATCH) & Delete Confirmation (DELETE)
 * - Edit & Backfill Modals with Membership selector, 4 Duration Presets + Custom Minutes Input & Location Quick Chips
 */

import { api } from '../api.js';
import { renderHeatmapHtml } from '../charts.js';
import {
  CATEGORIES,
  CATEGORY_MAP,
  DURATION_PRESETS,
  REMINDER_MODE_MAP,
  REMINDER_MODES,
  VENUES,
  WEEKDAYS,
} from '../constants.js';
import {
  closeModal,
  escapeHtml,
  formatDurationShort,
  formatNumber,
  formatThaiDate,
  formatThaiMonthYear,
  generateUUID,
  getMondayWeekday,
  getTodayISO,
  iconSvg,
  openModal,
  parseISODate,
  parseTagsInput,
  showToast,
  toISODate,
} from '../utils.js';

function renderCheckinFormModalBody(initial, submitLabel, allMemberships) {
  const venue = initial.venue_type || 'gym';
  const category = initial.category || 'weight_training';
  const activeMembers = allMemberships.filter((m) => m.is_active);
  const selectedMemberId =
    initial.membership_id !== undefined
      ? initial.membership_id || ''
      : activeMembers[0]?.id || '';
  const durStr =
    initial.duration_minutes !== null && initial.duration_minutes !== undefined
      ? String(initial.duration_minutes)
      : '';

  return `
    <form id="modal-checkin-form" class="form-stack">
      <div class="form-grid-2">
        <div class="field">
          <label class="field-label" for="mc-date">วันที่</label>
          <input id="mc-date" name="checkin_date" type="date" class="input" required value="${escapeHtml(initial.checkin_date || '')}" />
        </div>
        <div class="field">
          <label class="field-label" for="mc-venue">สถานที่ (ประเภท)</label>
          <select id="mc-venue" name="venue_type" class="select">
            <option value="gym" ${venue === 'gym' ? 'selected' : ''}>สมาชิกยิม (นับ ROI ยิม)</option>
            <option value="non_gym" ${venue === 'non_gym' ? 'selected' : ''}>นอกยิม / ทั่วไป</option>
          </select>
        </div>
      </div>

      ${
        allMemberships.length > 0
          ? `
        <div class="field" id="mc-membership-row" ${venue === 'gym' ? '' : 'hidden'}>
          <label class="field-label" for="mc-membership">สมาชิกยิม (Member)</label>
          <select id="mc-membership" name="membership_id" class="select">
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
        <label class="field-label" for="mc-category">ประเภทกีฬา</label>
        <select id="mc-category" name="category" class="select">
          ${CATEGORIES.map(
            (cat) => `
            <option value="${escapeHtml(cat.key)}" ${category === cat.key ? 'selected' : ''}>
              ${escapeHtml(cat.label)}
            </option>
          `
          ).join('')}
        </select>
      </div>

      <div class="field">
        <label class="field-label" for="mc-duration">ระยะเวลา (ไม่บังคับ)</label>
        <div class="duration-preset-grid" id="mc-duration-presets" role="group" aria-label="เลือกระยะเวลาด่วน" data-venue="${escapeHtml(venue)}">
          ${DURATION_PRESETS.map((preset) => {
            const pressed = durStr === String(preset.minutes);
            return `
              <button
                type="button"
                class="duration-preset-btn tabular-nums"
                data-venue="${escapeHtml(venue)}"
                data-mc-duration-preset="${preset.minutes}"
                aria-pressed="${pressed}"
              >
                ${escapeHtml(preset.label)}
              </button>
            `;
          }).join('')}
        </div>
        <div class="duration-custom-row">
          <input
            id="mc-duration"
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
        <label class="field-label" for="mc-location">ชื่อสถานที่ / สาขา</label>
        <input id="mc-location" name="location_name" type="text" maxlength="120" class="input" placeholder="เช่น สาขาพระราม 9, สวนลุมพินี" value="${escapeHtml(initial.location_name || '')}" />
        <div class="location-chips-row" id="mc-location-chips"></div>
      </div>

      <div class="field">
        <label class="field-label" for="mc-tags">แท็ก (คั่นด้วยจุลภาค)</label>
        <input id="mc-tags" name="workout_tags" type="text" class="input" placeholder="เช่น LegDay, Zone2" value="${escapeHtml((initial.workout_tags || []).join(', '))}" />
      </div>

      <div class="field">
        <label class="field-label" for="mc-note">บันทึกเพิ่มเติม</label>
        <textarea id="mc-note" name="note" maxlength="1000" class="textarea" placeholder="รายละเอียดเพิ่มเติม...">${escapeHtml(initial.note || '')}</textarea>
      </div>

      <div class="modal-footer">
        <button type="button" class="btn btn-secondary" data-modal-cancel>ยกเลิก</button>
        <button type="submit" class="btn btn-primary" id="mc-submit-btn">${escapeHtml(submitLabel)}</button>
      </div>
    </form>
  `;
}

function renderPlanFormModalBody(initial, submitLabel, allMemberships) {
  const venue = initial.venue_type || 'gym';
  const category = initial.category || 'weight_training';
  const reminderMode = initial.reminder_mode || 'both';
  const activeMembers = allMemberships.filter((m) => m.is_active);
  const selectedMemberId =
    initial.membership_id !== undefined
      ? initial.membership_id || ''
      : activeMembers[0]?.id || '';
  const durStr =
    initial.duration_minutes !== null && initial.duration_minutes !== undefined
      ? String(initial.duration_minutes)
      : '';

  return `
    <form id="modal-plan-form" class="form-stack">
      <div class="form-grid-2">
        <div class="field">
          <label class="field-label" for="mp-date">วันที่วางแผน</label>
          <input id="mp-date" name="plan_date" type="date" class="input" required value="${escapeHtml(initial.plan_date || '')}" />
        </div>
        <div class="field">
          <label class="field-label" for="mp-time">เวลาที่ตั้งใจไป (24 ชม.)</label>
          <input id="mp-time" name="plan_time" type="time" class="input tabular-nums" required value="${escapeHtml(initial.plan_time || '18:00')}" />
        </div>
      </div>

      <div>
        <div class="field-label" style="margin-bottom: 6px;">การแจ้งเตือน</div>
        <input type="hidden" id="mp-reminder-mode" name="reminder_mode" value="${escapeHtml(reminderMode)}" />
        <div class="reminder-pills-grid" role="radiogroup" aria-label="เลือกรูปแบบการแจ้งเตือน">
          ${REMINDER_MODES.map((mode) => {
            const checked = reminderMode === mode.key;
            return `
              <button
                type="button"
                role="radio"
                aria-checked="${checked}"
                class="reminder-mode-pill"
                data-mp-reminder="${escapeHtml(mode.key)}"
              >
                ${escapeHtml(mode.shortLabel)}
              </button>
            `;
          }).join('')}
        </div>
      </div>

      <div class="form-grid-2">
        <div class="field">
          <label class="field-label" for="mp-venue">สถานที่ (ประเภท)</label>
          <select id="mp-venue" name="venue_type" class="select">
            <option value="gym" ${venue === 'gym' ? 'selected' : ''}>สมาชิกยิม (นับ ROI เมื่อเช็คอินจริง)</option>
            <option value="non_gym" ${venue === 'non_gym' ? 'selected' : ''}>นอกยิม / ทั่วไป</option>
          </select>
        </div>
        <div class="field">
          <label class="field-label" for="mp-category">ประเภทกีฬา</label>
          <select id="mp-category" name="category" class="select">
            ${CATEGORIES.map(
              (cat) => `
              <option value="${escapeHtml(cat.key)}" ${category === cat.key ? 'selected' : ''}>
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
        <div class="field" id="mp-membership-row" ${venue === 'gym' ? '' : 'hidden'}>
          <label class="field-label" for="mp-membership">สมาชิกยิม (Member)</label>
          <select id="mp-membership" name="membership_id" class="select">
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
        <label class="field-label" for="mp-duration">ระยะเวลาที่ตั้งใจ (ไม่บังคับ)</label>
        <div class="duration-preset-grid" id="mp-duration-presets" role="group" aria-label="เลือกระยะเวลาด่วน" data-venue="${escapeHtml(venue)}">
          ${DURATION_PRESETS.map((preset) => {
            const pressed = durStr === String(preset.minutes);
            return `
              <button
                type="button"
                class="duration-preset-btn tabular-nums"
                data-venue="${escapeHtml(venue)}"
                data-mp-duration-preset="${preset.minutes}"
                aria-pressed="${pressed}"
              >
                ${escapeHtml(preset.label)}
              </button>
            `;
          }).join('')}
        </div>
        <div class="duration-custom-row">
          <input
            id="mp-duration"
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
        <label class="field-label" for="mp-location">ชื่อสถานที่ / สาขา</label>
        <input id="mp-location" name="location_name" type="text" maxlength="120" class="input" placeholder="เช่น สาขาพระราม 9, สวนลุมพินี" value="${escapeHtml(initial.location_name || '')}" />
        <div class="location-chips-row" id="mp-location-chips"></div>
      </div>

      <div class="field">
        <label class="field-label" for="mp-tags">แท็ก (คั่นด้วยจุลภาค)</label>
        <input id="mp-tags" name="workout_tags" type="text" class="input" placeholder="เช่น PushDay, Zone2" value="${escapeHtml((initial.workout_tags || []).join(', '))}" />
      </div>

      <div class="field">
        <label class="field-label" for="mp-note">บันทึกเพิ่มเติม</label>
        <textarea id="mp-note" name="note" maxlength="1000" class="textarea" placeholder="เช่น เตรียมชุดวิ่ง / ฝึก Upper Body...">${escapeHtml(initial.note || '')}</textarea>
      </div>

      <p class="future-plan-helper" style="margin: 0; text-align: left;">ยังไม่นับเข้าจำนวนครั้งหรือหารค่าสมาชิกจนกว่าจะกดเช็คอินจริง</p>

      <div class="modal-footer">
        <button type="button" class="btn btn-secondary" data-modal-cancel>ยกเลิก</button>
        <button type="submit" class="btn btn-primary" id="mp-submit-btn">${escapeHtml(submitLabel)}</button>
      </div>
    </form>
  `;
}

export function renderCalendarView(container, ctx) {
  const {
    summary,
    membership,
    memberships = [],
    scheduledPlans = [],
    user,
    checkins,
    onRefresh,
  } = ctx;
  const todayIso = getTodayISO(user?.timezone);
  const todayDate = parseISODate(todayIso) || new Date();

  const allMemberships =
    memberships.length > 0 ? memberships : membership?.memberships || [];
  const activeMemberships = allMemberships.filter((m) => m.is_active);
  const memberNameMap = new Map(allMemberships.map((m) => [m.id, m.name]));

  const state = {
    viewYear: todayDate.getFullYear(),
    viewMonth: todayDate.getMonth(), // 0-11
    filterVenue: 'all', // 'all' | 'gym' | 'non_gym'
    filterMember: 'all', // 'all' | membership_id
    filterCategory: 'all', // 'all' | WorkoutCategory
    memberCheckins: null, // result of GET /api/v1/checkins?membership_id=...
    loadingMemberFilter: false,
    filterSeq: 0,
  };

  function isCalendarMounted() {
    if (!container.isConnected) return false;
    if (typeof ctx.getActiveTab === 'function') {
      return ctx.getActiveTab() === 'calendar';
    }
    return true;
  }

  async function loadMemberFilteredCheckins(memberId) {
    state.filterSeq += 1;
    const seq = state.filterSeq;
    if (memberId === 'all') {
      state.memberCheckins = null;
      state.loadingMemberFilter = false;
      draw();
      return;
    }

    state.loadingMemberFilter = true;
    draw();
    try {
      const items = await api.checkins.list({ membership_id: memberId });
      if (seq !== state.filterSeq || !isCalendarMounted()) return;
      state.memberCheckins = Array.isArray(items) ? items : [];
    } catch (err) {
      if (seq !== state.filterSeq || !isCalendarMounted()) return;
      showToast(err?.message || 'ไม่สามารถกรองข้อมูลตามสมาชิกได้', 'error');
      state.memberCheckins = (checkins || []).filter((c) => c.membership_id === memberId);
    } finally {
      if (seq === state.filterSeq && isCalendarMounted()) {
        state.loadingMemberFilter = false;
        draw();
      }
    }
  }

  function getFilteredCheckins() {
    const source =
      state.filterMember !== 'all' && Array.isArray(state.memberCheckins)
        ? state.memberCheckins
        : checkins || [];

    return source.filter((item) => {
      if (state.filterVenue !== 'all' && item.venue_type !== state.filterVenue) return false;
      if (state.filterMember !== 'all' && item.membership_id !== state.filterMember) return false;
      if (state.filterCategory !== 'all' && item.category !== state.filterCategory) return false;
      return true;
    });
  }

  function getFilteredScheduledPlans() {
    return (scheduledPlans || []).filter((item) => {
      if (!item) return false;
      if (state.filterVenue !== 'all' && item.venue_type !== state.filterVenue) return false;
      if (state.filterMember !== 'all' && item.membership_id !== state.filterMember) return false;
      if (state.filterCategory !== 'all' && item.category !== state.filterCategory) return false;
      return true;
    });
  }

  function wirePlanModalControls(panel) {
    const venueSelect = panel.querySelector('#mp-venue');
    const memberRow = panel.querySelector('#mp-membership-row');
    const memberSelect = panel.querySelector('#mp-membership');
    const durInput = panel.querySelector('#mp-duration');
    const durGrid = panel.querySelector('#mp-duration-presets');
    const locInput = panel.querySelector('#mp-location');
    const locChipsRow = panel.querySelector('#mp-location-chips');
    const reminderHidden = panel.querySelector('#mp-reminder-mode');

    panel.querySelectorAll('[data-mp-reminder]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = btn.getAttribute('data-mp-reminder') || 'both';
        if (reminderHidden) reminderHidden.value = val;
        panel.querySelectorAll('[data-mp-reminder]').forEach((b) => {
          b.setAttribute('aria-checked', String(b.getAttribute('data-mp-reminder') === val));
        });
      });
    });

    const syncDurationButtons = () => {
      const val = String(durInput?.value || '').trim();
      const venue = venueSelect?.value || 'gym';
      if (durGrid) durGrid.setAttribute('data-venue', venue);
      panel.querySelectorAll('[data-mp-duration-preset]').forEach((btn) => {
        btn.setAttribute('data-venue', venue);
        btn.setAttribute('aria-pressed', String(val === btn.getAttribute('data-mp-duration-preset')));
      });
    };

    const renderModalLocationChips = () => {
      if (!locChipsRow) return;
      const venue = venueSelect?.value || 'gym';
      let locations = [];
      if (venue === 'gym') {
        const chosenId = memberSelect?.value || '';
        const chosenMember = allMemberships.find((m) => m.id === chosenId);
        locations = Array.isArray(chosenMember?.locations) ? chosenMember.locations : [];
      } else {
        locations = Array.isArray(membership?.saved_locations) ? membership.saved_locations : [];
      }

      if (locations.length === 0) {
        locChipsRow.innerHTML = '';
        return;
      }

      const currentLoc = String(locInput?.value || '').trim().toLowerCase();
      locChipsRow.innerHTML = locations
        .map((loc) => {
          const isActive = currentLoc && currentLoc === loc.toLowerCase();
          return `
            <button
              type="button"
              class="loc-chip ${isActive ? 'is-active' : ''}"
              data-venue="${escapeHtml(venue)}"
              data-mp-loc-chip="${escapeHtml(loc)}"
            >
              ${iconSvg('icon-pin', 'icon-sm')}
              <span>${escapeHtml(loc)}</span>
            </button>
          `;
        })
        .join('');

      locChipsRow.querySelectorAll('[data-mp-loc-chip]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const loc = btn.getAttribute('data-mp-loc-chip') || '';
          if (locInput) {
            locInput.value =
              locInput.value.trim().toLowerCase() === loc.toLowerCase() ? '' : loc;
          }
          renderModalLocationChips();
        });
      });
    };

    venueSelect?.addEventListener('change', () => {
      const isGym = venueSelect.value === 'gym';
      if (memberRow) memberRow.hidden = !isGym;
      syncDurationButtons();
      renderModalLocationChips();
    });

    memberSelect?.addEventListener('change', renderModalLocationChips);

    panel.querySelectorAll('[data-mp-duration-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mins = btn.getAttribute('data-mp-duration-preset') || '';
        if (durInput) {
          durInput.value = String(durInput.value).trim() === mins ? '' : mins;
        }
        syncDurationButtons();
      });
    });

    durInput?.addEventListener('input', syncDurationButtons);
    locInput?.addEventListener('input', renderModalLocationChips);

    syncDurationButtons();
    renderModalLocationChips();
  }

  function openPlanFormModal({ existing = null, dateIso = todayIso } = {}) {
    const isEdit = Boolean(existing);
    const defaultGym = activeMemberships.length > 0;
    const defaultMemberId =
      state.filterMember !== 'all'
        ? state.filterMember
        : activeMemberships[0]?.id || null;

    const initial = existing || {
      plan_date: dateIso,
      plan_time: '18:00',
      reminder_mode: 'both',
      venue_type: defaultGym ? 'gym' : 'non_gym',
      membership_id: defaultGym ? defaultMemberId : null,
      category: defaultGym ? 'weight_training' : 'running',
      location_name: '',
      duration_minutes: '',
      workout_tags: [],
      note: '',
    };

    openModal({
      title: isEdit
        ? `แก้ไข / เลื่อนแผน — ${formatThaiDate(existing.plan_date, { includeWeekday: false })}`
        : `วางแผนออกกำลังกาย — ${formatThaiDate(dateIso)}`,
      bodyHtml: renderPlanFormModalBody(
        initial,
        isEdit ? 'บันทึกการแก้ไขแผน' : '📅 บันทึกแผนล่วงหน้า',
        allMemberships
      ),
      onMount(panel) {
        panel.querySelector('[data-modal-cancel]')?.addEventListener('click', closeModal);
        wirePlanModalControls(panel);
        panel.querySelector('#modal-plan-form')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          const submitBtn = panel.querySelector('#mp-submit-btn');
          const durationRaw = String(fd.get('duration_minutes') || '').trim();
          const durationNum = durationRaw ? Number(durationRaw) : null;
          if (
            durationNum !== null &&
            (!Number.isFinite(durationNum) || durationNum <= 0 || durationNum > 1440)
          ) {
            showToast('ระยะเวลาต้องอยู่ระหว่าง 1 ถึง 1,440 นาที', 'error');
            return;
          }

          const planTime = String(fd.get('plan_time') || '18:00').slice(0, 5);
          if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(planTime)) {
            showToast('กรุณาระบุเวลาในรูปแบบ HH:MM (เช่น 18:00)', 'error');
            return;
          }

          const venueVal = String(fd.get('venue_type') || 'gym');
          const memberVal = String(fd.get('membership_id') || '').trim() || null;
          const payload = {
            plan_date: String(fd.get('plan_date') || dateIso),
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
                '📅 บันทึกแผนล่วงหน้าเรียบร้อย!',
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
            showToast(err?.message || 'ไม่สามารถบันทึกแผนได้', 'error');
            if (submitBtn) submitBtn.disabled = false;
          }
        });
      },
    });
  }

  function wireCheckinModalControls(panel) {
    const venueSelect = panel.querySelector('#mc-venue');
    const memberRow = panel.querySelector('#mc-membership-row');
    const memberSelect = panel.querySelector('#mc-membership');
    const durInput = panel.querySelector('#mc-duration');
    const durGrid = panel.querySelector('#mc-duration-presets');
    const locInput = panel.querySelector('#mc-location');
    const locChipsRow = panel.querySelector('#mc-location-chips');

    const syncDurationButtons = () => {
      const val = String(durInput?.value || '').trim();
      const venue = venueSelect?.value || 'gym';
      if (durGrid) durGrid.setAttribute('data-venue', venue);
      panel.querySelectorAll('[data-mc-duration-preset]').forEach((btn) => {
        btn.setAttribute('data-venue', venue);
        btn.setAttribute('aria-pressed', String(val === btn.getAttribute('data-mc-duration-preset')));
      });
    };

    const renderModalLocationChips = () => {
      if (!locChipsRow) return;
      const venue = venueSelect?.value || 'gym';
      let locations = [];
      if (venue === 'gym') {
        const chosenId = memberSelect?.value || '';
        const chosenMember = allMemberships.find((m) => m.id === chosenId);
        locations = Array.isArray(chosenMember?.locations) ? chosenMember.locations : [];
      } else {
        locations = Array.isArray(membership?.saved_locations) ? membership.saved_locations : [];
      }

      if (locations.length === 0) {
        locChipsRow.innerHTML = '';
        return;
      }

      const currentLoc = String(locInput?.value || '').trim().toLowerCase();
      locChipsRow.innerHTML = locations
        .map((loc) => {
          const isActive = currentLoc && currentLoc === loc.toLowerCase();
          return `
            <button
              type="button"
              class="loc-chip ${isActive ? 'is-active' : ''}"
              data-venue="${escapeHtml(venue)}"
              data-mc-loc-chip="${escapeHtml(loc)}"
            >
              ${iconSvg('icon-pin', 'icon-sm')}
              <span>${escapeHtml(loc)}</span>
            </button>
          `;
        })
        .join('');

      locChipsRow.querySelectorAll('[data-mc-loc-chip]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const loc = btn.getAttribute('data-mc-loc-chip') || '';
          if (locInput) {
            locInput.value =
              locInput.value.trim().toLowerCase() === loc.toLowerCase() ? '' : loc;
          }
          renderModalLocationChips();
        });
      });
    };

    venueSelect?.addEventListener('change', () => {
      const isGym = venueSelect.value === 'gym';
      if (memberRow) memberRow.hidden = !isGym;
      syncDurationButtons();
      renderModalLocationChips();
    });

    memberSelect?.addEventListener('change', () => {
      renderModalLocationChips();
    });

    panel.querySelectorAll('[data-mc-duration-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mins = btn.getAttribute('data-mc-duration-preset') || '';
        if (durInput) {
          durInput.value = String(durInput.value).trim() === mins ? '' : mins;
        }
        syncDurationButtons();
      });
    });

    durInput?.addEventListener('input', syncDurationButtons);
    locInput?.addEventListener('input', renderModalLocationChips);

    syncDurationButtons();
    renderModalLocationChips();
  }

  function openCreateForDateModal(dateIso) {
    const defaultGym = activeMemberships.length > 0;
    const defaultMemberId =
      state.filterMember !== 'all'
        ? state.filterMember
        : activeMemberships[0]?.id || null;

    openModal({
      title: `เพิ่มบันทึก — ${formatThaiDate(dateIso)}`,
      bodyHtml: renderCheckinFormModalBody(
        {
          checkin_date: dateIso,
          venue_type: defaultGym ? 'gym' : 'non_gym',
          membership_id: defaultGym ? defaultMemberId : null,
          category: defaultGym ? 'weight_training' : 'running',
          location_name: '',
          duration_minutes: '',
          workout_tags: [],
          note: '',
        },
        'บันทึกการออกกำลังกาย',
        allMemberships
      ),
      onMount(panel) {
        panel.querySelector('[data-modal-cancel]')?.addEventListener('click', closeModal);
        wireCheckinModalControls(panel);
        panel.querySelector('#modal-checkin-form')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          const submitBtn = panel.querySelector('#mc-submit-btn');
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

          if (submitBtn) submitBtn.disabled = true;
          try {
            await api.checkins.create({
              client_uuid: generateUUID(),
              checkin_date: String(fd.get('checkin_date') || dateIso),
              venue_type: venueVal,
              membership_id: venueVal === 'gym' ? memberVal : null,
              category: String(fd.get('category') || 'weight_training'),
              location_name: String(fd.get('location_name') || '').trim() || null,
              duration_minutes: durationNum ? Math.round(durationNum) : null,
              workout_tags: parseTagsInput(String(fd.get('workout_tags') || '')),
              note: String(fd.get('note') || '').trim() || null,
            });
            closeModal();
            showToast('เพิ่มบันทึกการออกกำลังกายเรียบร้อย!', 'success');
            await onRefresh();
          } catch (err) {
            showToast(err?.message || 'ไม่สามารถเพิ่มบันทึกได้', 'error');
            if (submitBtn) submitBtn.disabled = false;
          }
        });
      },
    });
  }

  function openEditModal(item) {
    openModal({
      title: 'แก้ไขบันทึกการออกกำลังกาย',
      bodyHtml: renderCheckinFormModalBody(item, 'บันทึกการแก้ไข', allMemberships),
      onMount(panel) {
        panel.querySelector('[data-modal-cancel]')?.addEventListener('click', closeModal);
        wireCheckinModalControls(panel);
        panel.querySelector('#modal-checkin-form')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          const submitBtn = panel.querySelector('#mc-submit-btn');
          const durationRaw = String(fd.get('duration_minutes') || '').trim();
          const durationNum = durationRaw ? Number(durationRaw) : null;
          if (
            durationNum !== null &&
            (!Number.isFinite(durationNum) || durationNum <= 0 || durationNum > 1440)
          ) {
            showToast('ระยะเวลาต้องอยู่ระหว่าง 1 ถึง 1,440 นาที', 'error');
            return;
          }

          const venueVal = String(fd.get('venue_type') || item.venue_type);
          const memberVal = String(fd.get('membership_id') || '').trim() || null;

          if (submitBtn) submitBtn.disabled = true;
          try {
            await api.checkins.update(item.id, {
              checkin_date: String(fd.get('checkin_date') || item.checkin_date),
              venue_type: venueVal,
              membership_id: venueVal === 'gym' ? memberVal : null,
              category: String(fd.get('category') || item.category),
              location_name: String(fd.get('location_name') || '').trim() || null,
              duration_minutes: durationNum ? Math.round(durationNum) : null,
              workout_tags: parseTagsInput(String(fd.get('workout_tags') || '')),
              note: String(fd.get('note') || '').trim() || null,
            });
            closeModal();
            showToast('แก้ไขบันทึกเรียบร้อย!', 'success');
            await onRefresh();
          } catch (err) {
            showToast(err?.message || 'ไม่สามารถแก้ไขบันทึกได้', 'error');
            if (submitBtn) submitBtn.disabled = false;
          }
        });
      },
    });
  }

  function openDeleteConfirmModal(item) {
    const catLabel = CATEGORY_MAP[item.category]?.label || item.category;
    openModal({
      title: 'ยืนยันการลบบันทึก',
      bodyHtml: `
        <p class="text-sm text-secondary" style="margin: 0;">
          คุณต้องการลบบันทึก <strong>${escapeHtml(catLabel)}</strong> วันที่
          <strong>${escapeHtml(formatThaiDate(item.checkin_date))}</strong> ใช่หรือไม่?
          การลบนี้ไม่สามารถย้อนกลับได้
        </p>
        <div class="modal-footer">
          <button type="button" class="btn btn-secondary" data-modal-cancel>ยกเลิก</button>
          <button type="button" class="btn btn-danger-outline" id="btn-confirm-delete">ลบบันทึกนี้</button>
        </div>
      `,
      onMount(panel) {
        panel.querySelector('[data-modal-cancel]')?.addEventListener('click', closeModal);
        panel.querySelector('#btn-confirm-delete')?.addEventListener('click', async (e) => {
          const btn = e.currentTarget;
          btn.disabled = true;
          try {
            await api.checkins.remove(item.id);
            closeModal();
            showToast('ลบบันทึกเรียบร้อยแล้ว', 'success');
            await onRefresh();
          } catch (err) {
            showToast(err?.message || 'ไม่สามารถลบบันทึกได้', 'error');
            btn.disabled = false;
          }
        });
      },
    });
  }

  function renderDayPlanItemHtml(plan, dateIso) {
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
    const reminderLabel = REMINDER_MODE_MAP[plan.reminder_mode]?.shortLabel || 'แจ้งเตือน';

    const metaParts = [`เวลา ${plan.plan_time || '18:00'}`];
    if (plan.location_name) metaParts.push(plan.location_name);
    if (plan.duration_minutes) metaParts.push(formatDurationShort(plan.duration_minutes));
    metaParts.push(`เตือน: ${reminderLabel}`);

    let statusPill = `<span class="plan-state-badge is-today">📅 แผนที่นัดไว้</span>`;
    if (plan.status === 'completed') {
      statusPill = `<span class="plan-state-badge is-completed">✓ เช็คอินแล้ว</span>`;
    } else if (plan.status === 'skipped') {
      statusPill = `<span class="plan-state-badge is-skipped">ข้ามแล้ว</span>`;
    } else if (dateIso < todayIso) {
      statusPill = `<span class="plan-state-badge is-overdue">⏳ ค้างเช็คอิน</span>`;
    }

    const canCheckinNow = plan.status === 'planned' && dateIso <= todayIso;

    return `
      <article class="day-plan-item ${plan.status !== 'planned' ? 'is-muted' : ''}">
        <div class="log-top-line">
          ${statusPill}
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
        <div class="log-meta tabular-nums">${escapeHtml(metaParts.join(' • '))}</div>
        ${plan.note ? `<p class="log-note">${escapeHtml(plan.note)}</p>` : ''}
        <div class="day-plan-actions">
          ${
            canCheckinNow
              ? `<button type="button" class="btn btn-primary btn-sm" data-day-plan-checkin="${escapeHtml(plan.id)}">✓ เช็คอินเลย</button>`
              : ''
          }
          ${
            plan.status !== 'completed'
              ? `<button type="button" class="btn btn-secondary btn-sm" data-day-plan-edit="${escapeHtml(plan.id)}">แก้ไข / เลื่อนวัน</button>`
              : ''
          }
          ${
            plan.status === 'planned'
              ? `
            <button type="button" class="btn btn-ghost btn-sm" data-day-plan-ics="${escapeHtml(plan.id)}">📅 .ics</button>
            <button type="button" class="btn btn-ghost btn-sm" data-day-plan-skip="${escapeHtml(plan.id)}">ข้าม</button>
          `
              : ''
          }
          ${
            plan.status === 'skipped'
              ? `<button type="button" class="btn btn-ghost btn-sm" data-day-plan-restore="${escapeHtml(plan.id)}">กู้คืนแผน</button>`
              : ''
          }
          <button type="button" class="btn btn-ghost btn-sm" style="color: var(--status-danger-fg);" data-day-plan-delete="${escapeHtml(plan.id)}">ลบ</button>
        </div>
      </article>
    `;
  }

  function openDayDetailModal(dateIso) {
    const dayItems = getFilteredCheckins().filter((c) => c.checkin_date === dateIso);
    const dayPlans = getFilteredScheduledPlans().filter((p) => p.plan_date === dateIso);
    const isFutureDay = dateIso > todayIso;
    const isToday = dateIso === todayIso;

    openModal({
      title: formatThaiDate(dateIso),
      bodyHtml: `
        <div class="stack">
          ${
            dayPlans.length > 0
              ? `
            <div>
              <div class="field-label" style="margin-bottom: 8px;">📅 แผนออกกำลังกาย (${formatNumber(dayPlans.length)})</div>
              <div class="log-list">
                ${dayPlans.map((plan) => renderDayPlanItemHtml(plan, dateIso)).join('')}
              </div>
            </div>
          `
              : ''
          }

          ${
            dayItems.length > 0
              ? `
            <div>
              <div class="field-label" style="margin-bottom: 8px;">✓ บันทึกการออกกำลังกาย (${formatNumber(dayItems.length)})</div>
              <div class="log-list">
                ${dayItems.map((item) => renderLogItemHtml(item)).join('')}
              </div>
            </div>
          `
              : ''
          }

          ${
            dayItems.length === 0 && dayPlans.length === 0
              ? `
            <div class="empty-state" style="padding: var(--space-5) var(--space-3);">
              <p class="empty-state-title">${isFutureDay ? 'ยังไม่มีแผนออกกำลังกายในวันนี้' : 'ยังไม่มีบันทึกในวันนี้'}</p>
              <p class="empty-state-desc">${
                isFutureDay
                  ? 'วางแผนล่วงหน้าพร้อมตั้งเตือนคืนก่อนหน้าและในวันนั้นได้เลย'
                  : 'สามารถบันทึกย้อนหลังหรือเพิ่มกิจกรรมของวันนี้ได้ทันที'
              }</p>
            </div>
          `
              : ''
          }

          <div class="modal-footer" style="margin-top: var(--space-2);">
            <button type="button" class="btn btn-secondary" data-modal-cancel>ปิด</button>
            ${
              isFutureDay
                ? `
              <button type="button" class="btn btn-primary" id="btn-plan-for-day">
                + วางแผนวันนี้
              </button>
            `
                : `
              ${
                isToday
                  ? `<button type="button" class="btn btn-teal-outline" id="btn-plan-for-day">+ วางแผนวันนี้</button>`
                  : ''
              }
              <button type="button" class="btn btn-primary" id="btn-add-for-day">
                + เพิ่มบันทึกวันที่นี้
              </button>
            `
            }
          </div>
        </div>
      `,
      onMount(panel) {
        panel.querySelector('[data-modal-cancel]')?.addEventListener('click', closeModal);
        panel.querySelector('#btn-add-for-day')?.addEventListener('click', () => {
          openCreateForDateModal(dateIso);
        });
        panel.querySelector('#btn-plan-for-day')?.addEventListener('click', () => {
          openPlanFormModal({ dateIso });
        });
        panel.querySelectorAll('[data-edit-checkin]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const target = dayItems.find((x) => x.id === btn.getAttribute('data-edit-checkin'));
            if (target) openEditModal(target);
          });
        });
        panel.querySelectorAll('[data-delete-checkin]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const target = dayItems.find((x) => x.id === btn.getAttribute('data-delete-checkin'));
            if (target) openDeleteConfirmModal(target);
          });
        });

        panel.querySelectorAll('[data-day-plan-checkin]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const id = btn.getAttribute('data-day-plan-checkin');
            btn.disabled = true;
            try {
              await api.plans.checkin(id);
              closeModal();
              showToast('เช็คอินตามแผนเรียบร้อย!', 'success');
              await onRefresh();
            } catch (err) {
              showToast(err?.message || 'ไม่สามารถเช็คอินตามแผนได้', 'error');
              btn.disabled = false;
            }
          });
        });

        panel.querySelectorAll('[data-day-plan-edit]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const target = dayPlans.find((x) => x.id === btn.getAttribute('data-day-plan-edit'));
            if (target) openPlanFormModal({ existing: target, dateIso: target.plan_date });
          });
        });

        panel.querySelectorAll('[data-day-plan-ics]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const target = dayPlans.find((x) => x.id === btn.getAttribute('data-day-plan-ics'));
            if (!target) return;
            btn.disabled = true;
            try {
              await api.calendar.downloadScheduledPlanIcs(
                target.id,
                `mygym-plan-${target.plan_date}.ics`
              );
              showToast('ดาวน์โหลดไฟล์ .ics สำหรับแผนนี้แล้ว', 'success');
            } catch (err) {
              showToast(err?.message || 'ไม่สามารถดาวน์โหลดไฟล์ .ics ได้', 'error');
            } finally {
              btn.disabled = false;
            }
          });
        });

        panel.querySelectorAll('[data-day-plan-skip]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const id = btn.getAttribute('data-day-plan-skip');
            btn.disabled = true;
            try {
              await api.plans.update(id, { status: 'skipped' });
              closeModal();
              showToast('ข้ามแผนนี้เรียบร้อยแล้ว', 'info');
              await onRefresh();
            } catch (err) {
              showToast(err?.message || 'ไม่สามารถอัปเดตแผนได้', 'error');
              btn.disabled = false;
            }
          });
        });

        panel.querySelectorAll('[data-day-plan-restore]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const id = btn.getAttribute('data-day-plan-restore');
            btn.disabled = true;
            try {
              await api.plans.update(id, { status: 'planned' });
              closeModal();
              showToast('กู้คืนแผนเรียบร้อยแล้ว', 'success');
              await onRefresh();
            } catch (err) {
              showToast(err?.message || 'ไม่สามารถกู้คืนแผนได้', 'error');
              btn.disabled = false;
            }
          });
        });

        panel.querySelectorAll('[data-day-plan-delete]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            const id = btn.getAttribute('data-day-plan-delete');
            btn.disabled = true;
            try {
              await api.plans.remove(id);
              closeModal();
              showToast('ลบแผนออกกำลังกายเรียบร้อยแล้ว', 'success');
              await onRefresh();
            } catch (err) {
              showToast(err?.message || 'ไม่สามารถลบแผนได้', 'error');
              btn.disabled = false;
            }
          });
        });
      },
    });
  }

  function renderLogItemHtml(item) {
    const cat = CATEGORY_MAP[item.category] || {
      key: item.category,
      label: item.category,
      icon: 'icon-outdoor_sport',
    };
    const venue = VENUES[item.venue_type] || VENUES.gym;
    const resolvedMemberName =
      item.venue_type === 'gym'
        ? item.membership_name ||
          (item.membership_id ? memberNameMap.get(item.membership_id) : null)
        : null;

    const metaParts = [formatThaiDate(item.checkin_date)];
    if (item.location_name) metaParts.push(item.location_name);
    if (item.duration_minutes) metaParts.push(formatDurationShort(item.duration_minutes));

    return `
      <article class="log-item">
        <div class="log-cat-badge" data-category="${escapeHtml(cat.key)}" aria-hidden="true">
          ${iconSvg(cat.icon, 'icon')}
        </div>
        <div class="log-content">
          <div class="log-top-line">
            <span class="log-cat-title">${escapeHtml(cat.label)}</span>
            <span class="token-pill" data-venue="${escapeHtml(venue.key)}">${escapeHtml(venue.shortLabel)}</span>
            ${
              resolvedMemberName
                ? `<span class="member-badge-sm" title="${escapeHtml(resolvedMemberName)}">${escapeHtml(resolvedMemberName)}</span>`
                : ''
            }
          </div>
          <div class="log-meta tabular-nums">${escapeHtml(metaParts.join(' • '))}</div>
          ${
            item.workout_tags && item.workout_tags.length > 0
              ? `
            <div class="log-tags">
              ${item.workout_tags
                .map((tag) => `<span class="tag-chip">#${escapeHtml(tag)}</span>`)
                .join('')}
            </div>
          `
              : ''
          }
          ${item.note ? `<p class="log-note">${escapeHtml(item.note)}</p>` : ''}
        </div>
        <div class="log-actions">
          <button type="button" class="btn btn-ghost btn-sm" data-edit-checkin="${escapeHtml(item.id)}" aria-label="แก้ไขบันทึกนี้">แก้ไข</button>
          <button type="button" class="btn btn-ghost btn-sm" style="color: var(--status-danger-fg);" data-delete-checkin="${escapeHtml(item.id)}" aria-label="ลบบันทึกนี้">ลบ</button>
        </div>
      </article>
    `;
  }

  function renderMonthlyGridHtml(filtered, filteredPlans) {
    const firstOfMonth = new Date(state.viewYear, state.viewMonth, 1);
    const startOffset = getMondayWeekday(firstOfMonth);
    const gridStart = new Date(state.viewYear, state.viewMonth, 1 - startOffset);

    const byDate = new Map();
    for (const item of filtered) {
      if (!byDate.has(item.checkin_date)) {
        byDate.set(item.checkin_date, { gym: 0, non_gym: 0 });
      }
      const bucket = byDate.get(item.checkin_date);
      if (item.venue_type === 'gym') bucket.gym += 1;
      else bucket.non_gym += 1;
    }

    const plannedByDate = new Map();
    for (const plan of filteredPlans || []) {
      if (!plan || plan.status !== 'planned') continue;
      plannedByDate.set(plan.plan_date, (plannedByDate.get(plan.plan_date) || 0) + 1);
    }

    const plannedWeekdays = new Set((membership?.planned_sessions || []).map((s) => s.weekday));

    const cells = [];
    for (let i = 0; i < 42; i += 1) {
      const d = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i);
      const iso = toISODate(d);
      const isCurrentMonth = d.getMonth() === state.viewMonth;
      const isToday = iso === todayIso;
      const isFuture = iso > todayIso;
      const counts = byDate.get(iso);
      const hasGym = (counts?.gym || 0) > 0;
      const hasNonGym = (counts?.non_gym || 0) > 0;
      const scheduledCount = plannedByDate.get(iso) || 0;
      const hasScheduledPlan = scheduledCount > 0;
      const isPlannedFuture =
        isFuture && isCurrentMonth && plannedWeekdays.has(getMondayWeekday(d));

      const classes = ['calendar-cell'];
      if (!isCurrentMonth) classes.push('is-outside');
      if (isToday) classes.push('is-today');
      if (hasGym && hasNonGym) classes.push('has-both');
      else if (hasGym) classes.push('has-gym');
      else if (hasNonGym) classes.push('has-non-gym');
      else if (hasScheduledPlan) classes.push('has-scheduled-plan');
      else if (isPlannedFuture) classes.push('is-planned-future');

      const totalCount = (counts?.gym || 0) + (counts?.non_gym || 0);
      const ariaParts = [formatThaiDate(iso)];
      if (totalCount > 0) ariaParts.push(`ออกกำลังกาย ${totalCount} ครั้ง`);
      if (scheduledCount > 0) ariaParts.push(`มีแผนล่วงหน้า ${scheduledCount} แผน`);

      cells.push(`
        <button type="button" class="${classes.join(' ')}" data-cal-date="${escapeHtml(iso)}" aria-label="${escapeHtml(ariaParts.join(' '))}">
          <span class="calendar-day-num tabular-nums">${d.getDate()}</span>
          <span class="calendar-dots" aria-hidden="true">
            ${hasGym ? '<span class="cal-dot dot-gym"></span>' : ''}
            ${hasNonGym ? '<span class="cal-dot dot-non-gym"></span>' : ''}
            ${hasScheduledPlan ? '<span class="cal-dot dot-plan"></span>' : ''}
          </span>
        </button>
      `);
    }

    return `
      <div class="calendar-weekdays" aria-hidden="true">
        ${WEEKDAYS.map((wd) => `<div class="calendar-weekday">${wd.short}</div>`).join('')}
      </div>
      <div class="calendar-grid">
        ${cells.join('')}
      </div>
    `;
  }

  function draw() {
    const filtered = getFilteredCheckins();
    const filteredPlans = getFilteredScheduledPlans();

    container.innerHTML = `
      <div class="page-header">
        <div>
          <h1 class="page-title">ปฏิทิน &amp; บันทึกการออกกำลังกาย</h1>
          <p class="page-subtitle">คลิกวันที่ใดก็ได้บนปฏิทินเพื่อบันทึกย้อนหลังหรือวางแผนล่วงหน้า</p>
        </div>
        <button type="button" class="btn btn-primary btn-sm" id="btn-new-checkin-cal">+ เพิ่มบันทึก</button>
      </div>

      <div class="stack">
        <div class="filter-bar" role="region" aria-label="ตัวกรองประวัติการออกกำลังกาย">
          <div class="pill-group" role="group" aria-label="กรองตามสถานที่">
            <button type="button" class="filter-pill ${state.filterVenue === 'all' ? 'is-active' : ''}" data-filter-venue="all">ทั้งหมด</button>
            <button type="button" class="filter-pill ${state.filterVenue === 'gym' ? 'is-active' : ''}" data-filter-venue="gym">ในยิม</button>
            <button type="button" class="filter-pill ${state.filterVenue === 'non_gym' ? 'is-active' : ''}" data-filter-venue="non_gym">นอกยิม</button>
          </div>

          <div class="filter-selects-row">
            ${
              allMemberships.length > 0
                ? `
              <label for="cal-member-filter" class="sr-only">กรองตามสมาชิกยิม</label>
              <select id="cal-member-filter" class="select" aria-label="กรองตามสมาชิกยิม">
                <option value="all" ${state.filterMember === 'all' ? 'selected' : ''}>สมาชิกทั้งหมด</option>
                ${allMemberships
                  .map(
                    (m) => `
                    <option value="${escapeHtml(m.id)}" ${state.filterMember === m.id ? 'selected' : ''}>
                      ${escapeHtml(m.name)}${m.is_active ? '' : ' (เก็บถาวร)'}
                    </option>
                  `
                  )
                  .join('')}
              </select>
            `
                : ''
            }

            <label for="cal-category-filter" class="sr-only">กรองตามประเภทกีฬา</label>
            <select id="cal-category-filter" class="select" aria-label="กรองตามประเภทกีฬา">
              <option value="all" ${state.filterCategory === 'all' ? 'selected' : ''}>ทุกประเภท (7 ประเภท)</option>
              ${CATEGORIES.map(
                (cat) => `
                <option value="${escapeHtml(cat.key)}" ${state.filterCategory === cat.key ? 'selected' : ''}>
                  ${escapeHtml(cat.label)}
                </option>
              `
              ).join('')}
            </select>
          </div>
        </div>

        <section class="card" aria-labelledby="monthly-cal-heading">
          <div class="calendar-nav">
            <div class="row-inline">
              <button type="button" class="btn btn-secondary btn-icon" id="cal-prev-month" aria-label="เดือนก่อนหน้า">‹</button>
              <h2 id="monthly-cal-heading" class="calendar-month-label" style="margin: 0 6px;">
                ${escapeHtml(formatThaiMonthYear(state.viewYear, state.viewMonth))}
              </h2>
              <button type="button" class="btn btn-secondary btn-icon" id="cal-next-month" aria-label="เดือนถัดไป">›</button>
            </div>
            <button type="button" class="btn btn-ghost btn-sm" id="cal-jump-today">วันนี้</button>
          </div>

          ${renderMonthlyGridHtml(filtered, filteredPlans)}

          <div class="venue-dot-legend" style="margin-top: var(--space-3);">
            <span><span class="dot-swatch dot-gym"></span>สมาชิกยิม</span>
            <span><span class="dot-swatch dot-non-gym"></span>นอกยิม / ทั่วไป</span>
            <span><span class="dot-swatch dot-plan"></span>แผนล่วงหน้าที่นัดไว้</span>
            <span class="text-muted">กรอบประ = ตารางประจำ</span>
          </div>
        </section>

        <section class="card" aria-labelledby="heatmap-heading">
          <div class="card-header" style="margin-bottom: var(--space-3);">
            <div>
              <h2 id="heatmap-heading" class="card-title">ความสม่ำเสมอตลอดปี (52 สัปดาห์)</h2>
              <p class="card-subtitle">แสดงภาพรวมกิจกรรมทั้งหมดในช่วง 1 ปีล่าสุด</p>
            </div>
          </div>
          ${renderHeatmapHtml(summary.heatmap, summary.heatmap_start_date, summary.heatmap_end_date, {
            filterVenue: state.filterVenue,
            compact: false,
          })}
        </section>

        <section class="card" aria-labelledby="history-heading">
          <div class="card-header">
            <div>
              <h2 id="history-heading" class="card-title">ประวัติการออกกำลังกาย</h2>
              <p class="card-subtitle tabular-nums">
                ${
                  state.loadingMemberFilter
                    ? 'กำลังโหลดประวัติของสมาชิกที่เลือก...'
                    : `พบทั้งหมด ${formatNumber(filtered.length)} รายการ`
                }
              </p>
            </div>
          </div>

          ${
            state.loadingMemberFilter
              ? `<div class="stack"><div class="skeleton" style="height: 64px;"></div><div class="skeleton" style="height: 64px;"></div></div>`
              : filtered.length === 0
                ? `
            <div class="empty-state">
              <div class="empty-state-icon">${iconSvg('icon-nav-calendar', 'icon-lg')}</div>
              <p class="empty-state-title">ยังไม่มีบันทึกที่ตรงกับตัวกรอง</p>
              <p class="empty-state-desc">ลองเปลี่ยนตัวกรองด้านบน หรือเพิ่มบันทึกการออกกำลังกายครั้งแรกได้เลย</p>
              <button type="button" class="btn btn-primary btn-sm" id="btn-empty-add-checkin">+ เพิ่มบันทึกตอนนี้</button>
            </div>
          `
                : `
            <div class="log-list">
              ${filtered.map((item) => renderLogItemHtml(item)).join('')}
            </div>
          `
          }
        </section>
      </div>
    `;

    bindEvents(filtered);
  }

  function bindEvents(filtered) {
    container.querySelector('#btn-new-checkin-cal')?.addEventListener('click', () => {
      openCreateForDateModal(todayIso);
    });

    container.querySelector('#btn-empty-add-checkin')?.addEventListener('click', () => {
      openCreateForDateModal(todayIso);
    });

    container.querySelectorAll('[data-filter-venue]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.filterVenue = btn.getAttribute('data-filter-venue');
        if (state.filterVenue === 'non_gym' && state.filterMember !== 'all') {
          state.filterMember = 'all';
          state.memberCheckins = null;
        }
        draw();
      });
    });

    container.querySelector('#cal-member-filter')?.addEventListener('change', (e) => {
      const nextMember = e.target.value;
      state.filterMember = nextMember;
      if (nextMember !== 'all' && state.filterVenue === 'non_gym') {
        state.filterVenue = 'all';
      }
      loadMemberFilteredCheckins(nextMember);
    });

    container.querySelector('#cal-category-filter')?.addEventListener('change', (e) => {
      state.filterCategory = e.target.value;
      draw();
    });

    container.querySelector('#cal-prev-month')?.addEventListener('click', () => {
      state.viewMonth -= 1;
      if (state.viewMonth < 0) {
        state.viewMonth = 11;
        state.viewYear -= 1;
      }
      draw();
    });

    container.querySelector('#cal-next-month')?.addEventListener('click', () => {
      state.viewMonth += 1;
      if (state.viewMonth > 11) {
        state.viewMonth = 0;
        state.viewYear += 1;
      }
      draw();
    });

    container.querySelector('#cal-jump-today')?.addEventListener('click', () => {
      state.viewYear = todayDate.getFullYear();
      state.viewMonth = todayDate.getMonth();
      draw();
    });

    container.querySelectorAll('[data-cal-date]').forEach((cell) => {
      cell.addEventListener('click', () => {
        openDayDetailModal(cell.getAttribute('data-cal-date'));
      });
    });

    const tipOutput = container.querySelector('[data-heatmap-tip-output]');
    if (tipOutput) {
      container.querySelectorAll('[data-heat-tip]').forEach((cell) => {
        const show = () => {
          tipOutput.textContent = cell.getAttribute('data-heat-tip') || '';
        };
        cell.addEventListener('mouseenter', show);
        cell.addEventListener('focus', show);
        cell.addEventListener('click', () => {
          show();
          const dt = cell.getAttribute('data-heat-date');
          if (dt) openDayDetailModal(dt);
        });
      });
    }

    container.querySelectorAll('[data-edit-checkin]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = filtered.find((x) => x.id === btn.getAttribute('data-edit-checkin'));
        if (target) openEditModal(target);
      });
    });

    container.querySelectorAll('[data-delete-checkin]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = filtered.find((x) => x.id === btn.getAttribute('data-delete-checkin'));
        if (target) openDeleteConfirmModal(target);
      });
    });
  }

  draw();
}

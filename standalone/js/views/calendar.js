/**
 * Calendar & Log View (ปฏิทิน & บันทึก) — Standalone Offline-First v2 Edition
 * - Venue + Member (#cal-member-filter) + 7-Category Filter Bar
 * - Interactive Monthly Calendar Grid (click date for Day Detail + Quick Backfill Check-in)
 * - 52-Week Annual Activity Heatmap with tooltips
 * - Full Check-in History List with compact emerald Member badges, Edit/Backfill Modal (Member select + 4 duration presets + custom minutes + saved branch/location chips) & Delete Confirmation
 */

import { renderHeatmapHtml } from '../charts.js';
import {
  CATEGORIES,
  CATEGORY_MAP,
  DURATION_PRESET_OPTIONS,
  REMINDER_MODE_MAP,
  REMINDER_MODES,
  VENUES,
  WEEKDAYS,
} from '../constants.js';
import { localEngine } from '../local-engine.js';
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
  const initialMsId = initial.membership_id || '';
  const durVal = initial.duration_minutes !== null && initial.duration_minutes !== undefined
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
        <div class="field" id="mc-membership-row" style="${venue === 'gym' ? '' : 'display: none;'}">
          <label class="field-label" for="mc-membership">สมาชิกยิม (Member)</label>
          <select id="mc-membership" name="membership_id" class="select">
            <option value="" ${!initialMsId ? 'selected' : ''}>ไม่ระบุสมาชิก</option>
            ${allMemberships
              .map(
                (m) => `
                <option value="${escapeHtml(m.id)}" ${initialMsId === m.id ? 'selected' : ''}>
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
        <label class="field-label" for="mc-duration">ระยะเวลา (นาที)</label>
        <div class="duration-preset-grid" id="mc-duration-presets" role="group" aria-label="เลือกระยะเวลาด่วน" data-venue="${escapeHtml(venue)}">
          ${DURATION_PRESET_OPTIONS.map(
            (opt) => `
            <button
              type="button"
              class="duration-preset-btn tabular-nums"
              data-venue="${escapeHtml(venue)}"
              data-mc-preset="${opt.minutes}"
              aria-pressed="${durVal === String(opt.minutes)}"
            >
              ${escapeHtml(opt.label)}
            </button>
          `
          ).join('')}
        </div>
        <input
          id="mc-duration"
          name="duration_minutes"
          type="number"
          min="1"
          max="1440"
          inputmode="numeric"
          class="input duration-custom-input tabular-nums"
          style="margin-top: 6px;"
          placeholder="หรือกรอกเวลาเอง (นาที) เช่น 45, 90..."
          value="${escapeHtml(durVal)}"
        />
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

function renderCalendarPlanFormBody(initial, submitLabel, allMemberships) {
  const venue = initial.venue_type || 'gym';
  const category = initial.category || 'weight_training';
  const initialMsId = initial.membership_id || '';
  const reminderMode = initial.reminder_mode || 'both';
  const durVal =
    initial.duration_minutes !== null && initial.duration_minutes !== undefined
      ? String(initial.duration_minutes)
      : '';

  return `
    <form id="cal-plan-modal-form" class="form-stack">
      <div class="form-grid-2">
        <div class="field">
          <label class="field-label" for="cp-date">วันที่วางแผน</label>
          <input id="cp-date" name="plan_date" type="date" class="input" required value="${escapeHtml(initial.plan_date || '')}" />
        </div>
        <div class="field">
          <label class="field-label" for="cp-time">เวลา (24 ชม.)</label>
          <input id="cp-time" name="plan_time" type="time" class="input tabular-nums" required value="${escapeHtml(initial.plan_time || '18:00')}" />
        </div>
      </div>

      <div class="form-grid-2">
        <div class="field">
          <label class="field-label" for="cp-venue">สถานที่ (ประเภท)</label>
          <select id="cp-venue" name="venue_type" class="select">
            <option value="gym" ${venue === 'gym' ? 'selected' : ''}>สมาชิกยิม</option>
            <option value="non_gym" ${venue === 'non_gym' ? 'selected' : ''}>นอกยิม / ทั่วไป</option>
          </select>
        </div>
        <div class="field">
          <label class="field-label" for="cp-category">ประเภทกีฬา</label>
          <select id="cp-category" name="category" class="select">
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
        <div class="field" id="cp-membership-row" style="${venue === 'gym' ? '' : 'display: none;'}">
          <label class="field-label" for="cp-membership">สมาชิกยิม (Member)</label>
          <select id="cp-membership" name="membership_id" class="select">
            <option value="" ${!initialMsId ? 'selected' : ''}>ไม่ระบุสมาชิก</option>
            ${allMemberships
              .map(
                (m) => `
                <option value="${escapeHtml(m.id)}" ${initialMsId === m.id ? 'selected' : ''}>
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
          <label class="field-label" for="cp-location">ชื่อสถานที่ / สาขา</label>
          <input id="cp-location" name="location_name" type="text" maxlength="120" class="input" placeholder="เช่น สาขาพระราม 9, สวนลุมพินี" value="${escapeHtml(initial.location_name || '')}" />
        </div>
        <div class="field">
          <label class="field-label" for="cp-duration">ระยะเวลา (นาที)</label>
          <input id="cp-duration" name="duration_minutes" type="number" min="1" max="1440" inputmode="numeric" class="input tabular-nums" placeholder="เช่น 60" value="${escapeHtml(durVal)}" />
        </div>
      </div>

      <div class="field">
        <label class="field-label" for="cp-reminder">การแจ้งเตือน</label>
        <select id="cp-reminder" name="reminder_mode" class="select">
          ${REMINDER_MODES.map(
            (m) => `
            <option value="${escapeHtml(m.key)}" ${reminderMode === m.key ? 'selected' : ''}>
              ${escapeHtml(m.label)}
            </option>
          `
          ).join('')}
        </select>
      </div>

      <div class="field">
        <label class="field-label" for="cp-note">บันทึกเพิ่มเติม</label>
        <textarea id="cp-note" name="note" maxlength="1000" class="textarea" placeholder="เตรียมชุดหรือแผนการซ้อม...">${escapeHtml(initial.note || '')}</textarea>
      </div>

      <div class="modal-footer">
        <button type="button" class="btn btn-secondary" data-modal-cancel>ยกเลิก</button>
        <button type="submit" class="btn btn-primary" id="cp-submit-btn">${escapeHtml(submitLabel)}</button>
      </div>
    </form>
  `;
}

export function renderCalendarView(container, ctx) {
  const { summary, membership, profile, checkins, scheduledPlans = [], onRefresh } = ctx;
  const allMemberships = ctx.memberships || membership?.memberships || [];
  const activeMemberships = allMemberships.filter((m) => m.is_active);
  const memberNameMap = new Map(allMemberships.map((m) => [m.id, m.name]));
  const savedNonGymLocations = membership?.saved_locations || [];

  const todayIso = getTodayISO(profile?.timezone);
  const todayDate = parseISODate(todayIso) || new Date();

  const state = {
    viewYear: todayDate.getFullYear(),
    viewMonth: todayDate.getMonth(), // 0-11
    filterVenue: 'all', // 'all' | 'gym' | 'non_gym'
    filterMembershipId: 'all', // 'all' | membership.id
    filterCategory: 'all', // 'all' | WorkoutCategory
  };

  function getFilteredCheckins() {
    return (checkins || []).filter((item) => {
      if (state.filterVenue !== 'all' && item.venue_type !== state.filterVenue) return false;
      if (state.filterMembershipId !== 'all' && item.membership_id !== state.filterMembershipId) {
        return false;
      }
      if (state.filterCategory !== 'all' && item.category !== state.filterCategory) return false;
      return true;
    });
  }

  function wireCheckinModalInteractions(panel) {
    const venueSelect = panel.querySelector('#mc-venue');
    const msRow = panel.querySelector('#mc-membership-row');
    const msSelect = panel.querySelector('#mc-membership');
    const durInput = panel.querySelector('#mc-duration');
    const presetGrid = panel.querySelector('#mc-duration-presets');
    const locInput = panel.querySelector('#mc-location');
    const locChipsHost = panel.querySelector('#mc-location-chips');

    const syncDurationPresets = () => {
      const currentVenue = venueSelect?.value || 'gym';
      const val = String(durInput?.value || '').trim();
      if (presetGrid) presetGrid.setAttribute('data-venue', currentVenue);
      panel.querySelectorAll('[data-mc-preset]').forEach((btn) => {
        btn.setAttribute('data-venue', currentVenue);
        btn.setAttribute('aria-pressed', String(val === btn.getAttribute('data-mc-preset')));
      });
    };

    const renderModalLocationChips = () => {
      if (!locChipsHost) return;
      const currentVenue = venueSelect?.value || 'gym';
      let locs = [];
      if (currentVenue === 'gym') {
        const selectedMsId = msSelect?.value || '';
        const foundMs = allMemberships.find((m) => m.id === selectedMsId);
        if (foundMs) {
          locs = foundMs.locations || [];
        } else {
          // Collect deduplicated active member branches as helpful quick-picks
          const seen = new Set();
          for (const m of activeMemberships) {
            for (const l of m.locations || []) {
              const key = l.toLowerCase();
              if (!seen.has(key)) {
                seen.add(key);
                locs.push(l);
              }
            }
          }
        }
      } else {
        locs = savedNonGymLocations;
      }

      if (locs.length === 0) {
        locChipsHost.innerHTML = '';
        return;
      }

      const currentVal = String(locInput?.value || '').trim().toLowerCase();
      locChipsHost.innerHTML = locs
        .map((loc) => {
          const active = currentVal === loc.toLowerCase();
          return `
            <button
              type="button"
              class="loc-chip ${active ? 'is-active' : ''}"
              data-venue="${escapeHtml(currentVenue)}"
              data-mc-loc="${escapeHtml(loc)}"
            >
              ${iconSvg('icon-pin', 'icon-sm')}
              <span>${escapeHtml(loc)}</span>
            </button>
          `;
        })
        .join('');

      locChipsHost.querySelectorAll('[data-mc-loc]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const picked = btn.getAttribute('data-mc-loc') || '';
          if (locInput) {
            locInput.value =
              locInput.value.trim().toLowerCase() === picked.toLowerCase() ? '' : picked;
          }
          renderModalLocationChips();
        });
      });
    };

    venueSelect?.addEventListener('change', () => {
      const isGym = venueSelect.value === 'gym';
      if (msRow) msRow.style.display = isGym ? '' : 'none';
      if (isGym && msSelect && !msSelect.value && activeMemberships[0]) {
        msSelect.value = activeMemberships[0].id;
      }
      syncDurationPresets();
      renderModalLocationChips();
    });

    msSelect?.addEventListener('change', renderModalLocationChips);
    locInput?.addEventListener('input', renderModalLocationChips);

    panel.querySelectorAll('[data-mc-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const presetVal = btn.getAttribute('data-mc-preset') || '';
        if (durInput) {
          durInput.value = durInput.value.trim() === presetVal ? '' : presetVal;
        }
        syncDurationPresets();
      });
    });

    durInput?.addEventListener('input', syncDurationPresets);

    syncDurationPresets();
    renderModalLocationChips();
  }

  function openCreateForDateModal(dateIso) {
    const defaultVenue = activeMemberships.length > 0 ? 'gym' : 'non_gym';
    const defaultMsId = defaultVenue === 'gym' ? activeMemberships[0]?.id || '' : '';

    openModal({
      title: `เพิ่มบันทึก — ${formatThaiDate(dateIso)}`,
      bodyHtml: renderCheckinFormModalBody(
        {
          checkin_date: dateIso,
          venue_type: defaultVenue,
          membership_id: defaultMsId,
          category: defaultVenue === 'non_gym' ? 'running' : 'weight_training',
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
        wireCheckinModalInteractions(panel);

        panel.querySelector('#modal-checkin-form')?.addEventListener('submit', (e) => {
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

          const venueType = String(fd.get('venue_type') || 'gym');
          const rawMsId = String(fd.get('membership_id') || '').trim();

          if (submitBtn) submitBtn.disabled = true;
          try {
            localEngine.createCheckin({
              client_uuid: generateUUID(),
              checkin_date: String(fd.get('checkin_date') || dateIso),
              venue_type: venueType,
              membership_id: venueType === 'gym' ? rawMsId || null : null,
              category: String(fd.get('category') || 'weight_training'),
              location_name: String(fd.get('location_name') || '').trim() || null,
              duration_minutes: durationNum ? Math.round(durationNum) : null,
              workout_tags: parseTagsInput(String(fd.get('workout_tags') || '')),
              note: String(fd.get('note') || '').trim() || null,
            });
            closeModal();
            showToast('เพิ่มบันทึกการออกกำลังกายเรียบร้อย!', 'success');
            onRefresh();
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
        wireCheckinModalInteractions(panel);

        panel.querySelector('#modal-checkin-form')?.addEventListener('submit', (e) => {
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

          const venueType = String(fd.get('venue_type') || item.venue_type);
          const rawMsId = String(fd.get('membership_id') || '').trim();

          if (submitBtn) submitBtn.disabled = true;
          try {
            localEngine.updateCheckin(item.id, {
              checkin_date: String(fd.get('checkin_date') || item.checkin_date),
              venue_type: venueType,
              membership_id: venueType === 'gym' ? rawMsId || null : null,
              category: String(fd.get('category') || item.category),
              location_name: String(fd.get('location_name') || '').trim() || null,
              duration_minutes: durationNum ? Math.round(durationNum) : null,
              workout_tags: parseTagsInput(String(fd.get('workout_tags') || '')),
              note: String(fd.get('note') || '').trim() || null,
            });
            closeModal();
            showToast('แก้ไขบันทึกเรียบร้อย!', 'success');
            onRefresh();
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
        panel.querySelector('#btn-confirm-delete')?.addEventListener('click', (e) => {
          const btn = e.currentTarget;
          btn.disabled = true;
          try {
            localEngine.deleteCheckin(item.id);
            closeModal();
            showToast('ลบบันทึกเรียบร้อยแล้ว', 'success');
            onRefresh();
          } catch (err) {
            showToast(err?.message || 'ไม่สามารถลบบันทึกได้', 'error');
            btn.disabled = false;
          }
        });
      },
    });
  }

  function openCalendarPlanModal(dateIso, existingPlan = null) {
    const isEdit = Boolean(existingPlan);
    const defaultVenue = activeMemberships.length > 0 ? 'gym' : 'non_gym';
    const initial = existingPlan || {
      plan_date: dateIso,
      plan_time: '18:00',
      venue_type: defaultVenue,
      membership_id: defaultVenue === 'gym' ? activeMemberships[0]?.id || '' : '',
      category: defaultVenue === 'non_gym' ? 'running' : 'weight_training',
      location_name: '',
      duration_minutes: 60,
      note: '',
      reminder_mode: 'both',
    };

    openModal({
      title: isEdit ? 'แก้ไข / เลื่อนวันแผนออกกำลังกาย' : `วางแผนออกกำลังกาย — ${formatThaiDate(dateIso)}`,
      bodyHtml: renderCalendarPlanFormBody(
        initial,
        isEdit ? 'บันทึกการแก้ไขแผน' : 'บันทึกแผนล่วงหน้า',
        allMemberships
      ),
      onMount(panel) {
        panel.querySelector('[data-modal-cancel]')?.addEventListener('click', closeModal);
        const venueEl = panel.querySelector('#cp-venue');
        const msRow = panel.querySelector('#cp-membership-row');
        const msEl = panel.querySelector('#cp-membership');

        venueEl?.addEventListener('change', () => {
          const isGym = venueEl.value === 'gym';
          if (msRow) msRow.style.display = isGym ? '' : 'none';
          if (isGym && msEl && !msEl.value && activeMemberships[0]) {
            msEl.value = activeMemberships[0].id;
          }
        });

        panel.querySelector('#cal-plan-modal-form')?.addEventListener('submit', (e) => {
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
            plan_date: String(fd.get('plan_date') || dateIso),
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
              localEngine.updateScheduledPlan(existingPlan.id, { ...payload, status: 'planned' });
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

  function renderDayPlanItemHtml(plan) {
    const cat = CATEGORY_MAP[plan.category] || {
      key: plan.category,
      label: plan.category,
      icon: 'icon-outdoor_sport',
    };
    const venue = VENUES[plan.venue_type] || VENUES.gym;
    const remLabel = REMINDER_MODE_MAP[plan.reminder_mode]?.shortLabel || plan.reminder_mode;
    const metaParts = [
      `${plan.plan_time} น.`,
      plan.location_name,
      plan.duration_minutes ? formatDurationShort(plan.duration_minutes) : null,
      `เตือน: ${remLabel}`,
    ].filter(Boolean);

    const statusBadge =
      plan.status === 'completed'
        ? `<span class="token-pill" style="background: var(--status-success-bg); color: var(--status-success-fg); border-color: var(--status-success-border);">เช็คอินแล้ว</span>`
        : plan.status === 'skipped'
          ? `<span class="token-pill">ข้ามแล้ว</span>`
          : `<span class="token-pill" style="background: var(--status-info-bg); color: var(--status-info-fg); border-color: var(--status-info-border);">📅 วางแผนไว้</span>`;

    return `
      <article class="scheduled-plan-card ${plan.status !== 'planned' ? 'is-muted' : ''}">
        <div class="due-plan-badges">
          ${statusBadge}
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
            plan.status === 'planned'
              ? `
            <button type="button" class="btn btn-primary btn-sm" data-cal-plan-checkin="${escapeHtml(plan.id)}">✓ เช็คอินเลย</button>
            <button type="button" class="btn btn-secondary btn-sm" data-cal-plan-edit="${escapeHtml(plan.id)}">แก้ไข / เลื่อนวัน</button>
            <button type="button" class="btn btn-teal-outline btn-sm" data-cal-plan-ics="${escapeHtml(plan.id)}">📅 .ics</button>
            <button type="button" class="btn btn-ghost btn-sm" data-cal-plan-skip="${escapeHtml(plan.id)}">ข้าม</button>
          `
              : ''
          }
          <button type="button" class="btn btn-ghost btn-sm" style="color: var(--status-danger-fg);" data-cal-plan-delete="${escapeHtml(plan.id)}">ลบ</button>
        </div>
      </article>
    `;
  }

  function openDayDetailModal(dateIso) {
    const dayItems = getFilteredCheckins().filter((c) => c.checkin_date === dateIso);
    const dayPlans = (scheduledPlans || []).filter((p) => p.plan_date === dateIso);
    const isFutureDay = dateIso > todayIso;

    openModal({
      title: formatThaiDate(dateIso),
      bodyHtml: `
        <div class="stack">
          ${
            dayPlans.length > 0
              ? `
            <div>
              <div class="field-label" style="margin-bottom: 8px;">📅 แผนออกกำลังกายตามวันที่ (${formatNumber(dayPlans.length)})</div>
              <div class="stack" style="gap: var(--space-2);">
                ${dayPlans.map((p) => renderDayPlanItemHtml(p)).join('')}
              </div>
            </div>
          `
              : ''
          }

          ${
            dayItems.length > 0
              ? `
            <div>
              <div class="field-label" style="margin-bottom: 8px;">✓ บันทึกที่เช็คอินแล้ว (${formatNumber(dayItems.length)})</div>
              <div class="log-list">
                ${dayItems.map((item) => renderLogItemHtml(item)).join('')}
              </div>
            </div>
          `
              : dayPlans.length === 0
                ? `
            <div class="empty-state" style="padding: var(--space-5) var(--space-3);">
              <p class="empty-state-title">${isFutureDay ? 'ยังไม่มีแผนออกกำลังกายในวันนี้' : 'ยังไม่มีบันทึกในวันนี้'}</p>
              <p class="empty-state-desc">${
                isFutureDay
                  ? 'วางแผนล่วงหน้าไว้เพื่อรับแจ้งเตือนคืนก่อนหน้าและก่อนถึงเวลา'
                  : 'สามารถบันทึกย้อนหลัง เพิ่มกิจกรรม หรือวางแผนออกกำลังกายของวันนี้ได้ทันที'
              }</p>
            </div>
          `
                : ''
          }

          <div class="modal-footer" style="margin-top: var(--space-2); flex-wrap: wrap;">
            <button type="button" class="btn btn-secondary" data-modal-cancel>ปิด</button>
            <button type="button" class="btn ${isFutureDay ? 'btn-primary' : 'btn-teal-outline'}" id="btn-plan-for-day">
              + วางแผนวันนี้
            </button>
            ${
              !isFutureDay
                ? `<button type="button" class="btn btn-primary" id="btn-add-for-day">+ เพิ่มบันทึกวันที่นี้</button>`
                : ''
            }
          </div>
        </div>
      `,
      onMount(panel) {
        panel.querySelector('[data-modal-cancel]')?.addEventListener('click', closeModal);
        panel.querySelector('#btn-plan-for-day')?.addEventListener('click', () => {
          openCalendarPlanModal(dateIso, null);
        });
        panel.querySelector('#btn-add-for-day')?.addEventListener('click', () => {
          openCreateForDateModal(dateIso);
        });
        panel.querySelectorAll('[data-cal-plan-checkin]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const planId = btn.getAttribute('data-cal-plan-checkin');
            try {
              localEngine.checkinScheduledPlan(planId);
              closeModal();
              showToast('✓ เช็กอินตามแผนเรียบร้อย!', 'success');
              onRefresh();
            } catch (err) {
              showToast(err?.message || 'ไม่สามารถเช็กอินตามแผนได้', 'error');
            }
          });
        });
        panel.querySelectorAll('[data-cal-plan-edit]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const target = dayPlans.find((p) => p.id === btn.getAttribute('data-cal-plan-edit'));
            if (target) openCalendarPlanModal(dateIso, target);
          });
        });
        panel.querySelectorAll('[data-cal-plan-ics]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const planId = btn.getAttribute('data-cal-plan-ics');
            try {
              localEngine.downloadScheduledPlanIcs(planId);
              showToast('ดาวน์โหลดไฟล์ .ics สำหรับ Apple Calendar แล้ว!', 'success');
            } catch (err) {
              showToast(err?.message || 'ไม่สามารถดาวน์โหลดไฟล์ .ics ได้', 'error');
            }
          });
        });
        panel.querySelectorAll('[data-cal-plan-skip]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const planId = btn.getAttribute('data-cal-plan-skip');
            try {
              localEngine.updateScheduledPlan(planId, { status: 'skipped' });
              closeModal();
              showToast('ข้ามแผนนี้เรียบร้อยแล้ว', 'info');
              onRefresh();
            } catch (err) {
              showToast(err?.message || 'ไม่สามารถข้ามแผนได้', 'error');
            }
          });
        });
        panel.querySelectorAll('[data-cal-plan-delete]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const planId = btn.getAttribute('data-cal-plan-delete');
            try {
              localEngine.deleteScheduledPlan(planId);
              closeModal();
              showToast('ลบแผนออกกำลังกายเรียบร้อยแล้ว', 'success');
              onRefresh();
            } catch (err) {
              showToast(err?.message || 'ไม่สามารถลบแผนได้', 'error');
            }
          });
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
    const memberName =
      item.venue_type === 'gym'
        ? item.membership_name || (item.membership_id ? memberNameMap.get(item.membership_id) : null)
        : null;

    const metaParts = [formatThaiDate(item.checkin_date)];
    if (item.location_name) metaParts.push(item.location_name);
    if (item.duration_minutes) metaParts.push(`${item.duration_minutes} นาที`);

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
              memberName
                ? `<span class="member-badge-sm" title="${escapeHtml(memberName)}">${escapeHtml(memberName)}</span>`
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

  function renderMonthlyGridHtml(filtered) {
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

    const plannedWeekdays = new Set((membership?.planned_sessions || []).map((s) => s.weekday));
    const scheduledPlanDates = new Set(
      (scheduledPlans || []).filter((p) => p.status === 'planned').map((p) => p.plan_date)
    );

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
      const hasScheduledPlan = scheduledPlanDates.has(iso);
      const isPlannedFuture = isFuture && isCurrentMonth && plannedWeekdays.has(getMondayWeekday(d));

      const classes = ['calendar-cell'];
      if (!isCurrentMonth) classes.push('is-outside');
      if (isToday) classes.push('is-today');
      if (hasGym && hasNonGym) classes.push('has-both');
      else if (hasGym) classes.push('has-gym');
      else if (hasNonGym) classes.push('has-non-gym');
      else if (hasScheduledPlan) classes.push('has-scheduled-plan');
      else if (isPlannedFuture) classes.push('is-planned-future');

      const totalCount = (counts?.gym || 0) + (counts?.non_gym || 0);
      const aria = `${formatThaiDate(iso)}${totalCount > 0 ? ` ออกกำลังกาย ${totalCount} ครั้ง` : ''}${hasScheduledPlan ? ' มีแผนออกกำลังกายล่วงหน้า' : ''}`;

      cells.push(`
        <button type="button" class="${classes.join(' ')}" data-cal-date="${escapeHtml(iso)}" aria-label="${escapeHtml(aria)}">
          <span class="calendar-day-num tabular-nums">${d.getDate()}</span>
          <span class="calendar-dots" aria-hidden="true">
            ${hasGym ? '<span class="cal-dot dot-gym"></span>' : ''}
            ${hasNonGym ? '<span class="cal-dot dot-non-gym"></span>' : ''}
            ${hasScheduledPlan ? '<span class="cal-dot dot-plan-dashed"></span>' : ''}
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

    container.innerHTML = `
      <div class="page-header">
        <div>
          <h1 class="page-title">ปฏิทิน &amp; บันทึกการออกกำลังกาย</h1>
          <p class="page-subtitle">คลิกวันที่ใดก็ได้บนปฏิทินเพื่อดูรายละเอียดหรือบันทึกย้อนหลัง</p>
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
                <option value="all" ${state.filterMembershipId === 'all' ? 'selected' : ''}>สมาชิกทั้งหมด</option>
                ${allMemberships
                  .map(
                    (m) => `
                    <option value="${escapeHtml(m.id)}" ${state.filterMembershipId === m.id ? 'selected' : ''}>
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

          ${renderMonthlyGridHtml(filtered)}

          <div class="venue-dot-legend" style="margin-top: var(--space-3);">
            <span><span class="dot-swatch dot-gym"></span>สมาชิกยิม</span>
            <span><span class="dot-swatch dot-non-gym"></span>นอกยิม / ทั่วไป</span>
            <span><span class="dot-swatch dot-plan-dashed-swatch"></span>แผนล่วงหน้าตามวันที่</span>
            <span class="text-muted">กรอบเส้นประ = ตารางประจำ</span>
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
              <p class="card-subtitle tabular-nums">พบทั้งหมด ${formatNumber(filtered.length)} รายการ</p>
            </div>
          </div>

          ${
            filtered.length === 0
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
        draw();
      });
    });

    container.querySelector('#cal-member-filter')?.addEventListener('change', (e) => {
      state.filterMembershipId = e.target.value;
      draw();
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

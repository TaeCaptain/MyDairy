/**
 * Calendar & Log View (ปฏิทิน & บันทึก) — Standalone Offline-First Edition
 * - Venue + 7-Category Filter Bar
 * - Interactive Monthly Calendar Grid (click date for Day Detail + Quick Backfill Check-in)
 * - 52-Week Annual Activity Heatmap with tooltips
 * - Full Check-in History List with Edit Modal & Delete Confirmation
 */

import { renderHeatmapHtml } from '../charts.js';
import { CATEGORIES, CATEGORY_MAP, VENUES, WEEKDAYS } from '../constants.js';
import { localEngine } from '../local-engine.js';
import {
  closeModal,
  escapeHtml,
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

function renderCheckinFormModalBody(initial, submitLabel) {
  const venue = initial.venue_type || 'gym';
  const category = initial.category || 'weight_training';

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

      <div class="form-grid-2">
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
          <input id="mc-duration" name="duration_minutes" type="number" min="1" max="1440" class="input tabular-nums" placeholder="เช่น 45" value="${escapeHtml(initial.duration_minutes ?? '')}" />
        </div>
      </div>

      <div class="field">
        <label class="field-label" for="mc-location">ชื่อสถานที่</label>
        <input id="mc-location" name="location_name" type="text" maxlength="120" class="input" placeholder="เช่น ยิมสาขาหลัก, สวนลุมพินี" value="${escapeHtml(initial.location_name || '')}" />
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

export function renderCalendarView(container, ctx) {
  const { summary, membership, profile, checkins, onRefresh } = ctx;
  const todayIso = getTodayISO(profile?.timezone);
  const todayDate = parseISODate(todayIso) || new Date();

  const state = {
    viewYear: todayDate.getFullYear(),
    viewMonth: todayDate.getMonth(), // 0-11
    filterVenue: 'all', // 'all' | 'gym' | 'non_gym'
    filterCategory: 'all', // 'all' | WorkoutCategory
  };

  function getFilteredCheckins() {
    return (checkins || []).filter((item) => {
      if (state.filterVenue !== 'all' && item.venue_type !== state.filterVenue) return false;
      if (state.filterCategory !== 'all' && item.category !== state.filterCategory) return false;
      return true;
    });
  }

  function openCreateForDateModal(dateIso) {
    openModal({
      title: `เพิ่มบันทึก — ${formatThaiDate(dateIso)}`,
      bodyHtml: renderCheckinFormModalBody(
        {
          checkin_date: dateIso,
          venue_type: membership?.is_gym_member === false ? 'non_gym' : 'gym',
          category: membership?.is_gym_member === false ? 'running' : 'weight_training',
          location_name: '',
          duration_minutes: '',
          workout_tags: [],
          note: '',
        },
        'บันทึกการออกกำลังกาย'
      ),
      onMount(panel) {
        panel.querySelector('[data-modal-cancel]')?.addEventListener('click', closeModal);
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

          if (submitBtn) submitBtn.disabled = true;
          try {
            localEngine.createCheckin({
              client_uuid: generateUUID(),
              checkin_date: String(fd.get('checkin_date') || dateIso),
              venue_type: String(fd.get('venue_type') || 'gym'),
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
      bodyHtml: renderCheckinFormModalBody(item, 'บันทึกการแก้ไข'),
      onMount(panel) {
        panel.querySelector('[data-modal-cancel]')?.addEventListener('click', closeModal);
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

          if (submitBtn) submitBtn.disabled = true;
          try {
            localEngine.updateCheckin(item.id, {
              checkin_date: String(fd.get('checkin_date') || item.checkin_date),
              venue_type: String(fd.get('venue_type') || item.venue_type),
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

  function openDayDetailModal(dateIso) {
    const dayItems = getFilteredCheckins().filter((c) => c.checkin_date === dateIso);
    openModal({
      title: formatThaiDate(dateIso),
      bodyHtml: `
        <div class="stack">
          ${
            dayItems.length === 0
              ? `
            <div class="empty-state" style="padding: var(--space-5) var(--space-3);">
              <p class="empty-state-title">ยังไม่มีบันทึกในวันนี้</p>
              <p class="empty-state-desc">สามารถบันทึกย้อนหลังหรือเพิ่มกิจกรรมของวันนี้ได้ทันที</p>
            </div>
          `
              : `
            <div class="log-list">
              ${dayItems.map((item) => renderLogItemHtml(item)).join('')}
            </div>
          `
          }
          <div class="modal-footer" style="margin-top: var(--space-2);">
            <button type="button" class="btn btn-secondary" data-modal-cancel>ปิด</button>
            <button type="button" class="btn btn-primary" id="btn-add-for-day">
              + เพิ่มบันทึกวันที่นี้
            </button>
          </div>
        </div>
      `,
      onMount(panel) {
        panel.querySelector('[data-modal-cancel]')?.addEventListener('click', closeModal);
        panel.querySelector('#btn-add-for-day')?.addEventListener('click', () => {
          openCreateForDateModal(dateIso);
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
      const isPlannedFuture = isFuture && isCurrentMonth && plannedWeekdays.has(getMondayWeekday(d));

      const classes = ['calendar-cell'];
      if (!isCurrentMonth) classes.push('is-outside');
      if (isToday) classes.push('is-today');
      if (hasGym && hasNonGym) classes.push('has-both');
      else if (hasGym) classes.push('has-gym');
      else if (hasNonGym) classes.push('has-non-gym');
      else if (isPlannedFuture) classes.push('is-planned-future');

      const totalCount = (counts?.gym || 0) + (counts?.non_gym || 0);
      const aria = `${formatThaiDate(iso)}${totalCount > 0 ? ` ออกกำลังกาย ${totalCount} ครั้ง` : ''}`;

      cells.push(`
        <button type="button" class="${classes.join(' ')}" data-cal-date="${escapeHtml(iso)}" aria-label="${escapeHtml(aria)}">
          <span class="calendar-day-num tabular-nums">${d.getDate()}</span>
          <span class="calendar-dots" aria-hidden="true">
            ${hasGym ? '<span class="cal-dot dot-gym"></span>' : ''}
            ${hasNonGym ? '<span class="cal-dot dot-non-gym"></span>' : ''}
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

          <div class="row-inline">
            <label for="cal-category-filter" class="field-label">ประเภทกีฬา:</label>
            <select id="cal-category-filter" class="select" style="width: auto; min-height: 36px; padding: 4px 10px;">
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
            <span class="text-muted">เส้นประ = ตารางที่วางแผนไว้</span>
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

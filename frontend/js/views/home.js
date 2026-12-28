/**
 * Home Dashboard View (หน้าหลัก) — v2
 * - Smart Alerts & Rest Mode Banner
 * - Multi-Membership ROI Hero Card with horizontal Member Switcher pills
 * - 1-Click Quick Check-In Card:
 *   - Favorites Shortcut Strip (Dual-Action: Fill / 1-Tap Instant ⚡ + Save + Manage Modal)
 *   - Dual Venue + Active Member Selector Pills
 *   - 7 Workout Categories
 *   - Visible Duration Preset Strip (30 นาที / 1 ชม. / 2 ชม. / 3 ชม.) + Custom Minutes Input
 *   - Visible Location / Branch Input + Contextual Saved Chips + Inline Save
 *   - Collapsible Extra Details (Date / Tags / Note)
 * - Weekly Goal Ring + Mon-Sun Dots + Weekly Streak Card
 * - Mini Activity Heatmap & Top Category Preview Card
 */

import { api } from '../api.js';
import { renderHeatmapHtml, renderWeeklyRingSvg } from '../charts.js';
import {
  CATEGORIES,
  CATEGORY_MAP,
  DURATION_PRESETS,
  PREFS_STORAGE_KEY,
  REMINDER_MODES,
  VENUES,
  WEEKDAYS,
} from '../constants.js';
import {
  findLocationPin,
  formatCoords,
  isValidCoordPair,
  openLocationPinModal,
  upsertLocationPin,
} from '../map.js';
import { evaluateScheduledPlanReminders } from '../notifications.js';
import {
  addDaysISO,
  announce,
  buildMembershipUpdatePayload,
  closeModal,
  escapeHtml,
  formatCurrency,
  formatDurationShort,
  formatNumber,
  formatThaiDate,
  generateUUID,
  getTodayISO,
  getWeekStartMondayISO,
  iconSvg,
  openModal,
  parseTagsInput,
  showToast,
} from '../utils.js';

function loadUiPrefs() {
  try {
    return JSON.parse(localStorage.getItem(PREFS_STORAGE_KEY) || '{}');
  } catch {
    return {};
  }
}

function saveUiPrefs(patch) {
  try {
    const next = { ...loadUiPrefs(), ...patch };
    localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage failures
  }
}

function buildAutoFavoriteLabel({ venue_type, category, location_name, duration_minutes, memberName }) {
  const catShort = CATEGORY_MAP[category]?.shortLabel || category;
  const place =
    (location_name || '').trim() ||
    (venue_type === 'gym' ? memberName || 'ยิม' : 'นอกยิม');
  const dur = formatDurationShort(duration_minutes);
  const parts = [catShort, place];
  if (dur) parts.push(dur);
  return parts.join(' · ').slice(0, 80);
}

function renderRoiHeroCard(activeRois, selectedRoi, heroFade) {
  if (!activeRois.length || !selectedRoi) {
    return `
      <section class="card non-member-hero col-span-7" aria-labelledby="non-member-heading">
        <div>
          <span class="token-pill" data-venue="non_gym">
            ${iconSvg('icon-venue-non_gym', 'icon-sm')}
            <span>โหมดออกกำลังกายทั่วไป (ยังไม่มีสมาชิกยิมที่ใช้งาน)</span>
          </span>
          <h2 id="non-member-heading" class="card-title" style="margin-top: 10px;">
            ติดตามความคุ้มค่าสมาชิกยิมรายปีได้ทุกเมื่อ
          </h2>
          <p class="card-subtitle" style="margin-top: 4px; max-width: 480px;">
            หากคุณสมัครสมาชิกฟิตเนสหรือยิมปีนผา สามารถเพิ่มสมาชิกได้หลายใบเพื่อคำนวณต้นทุนต่อครั้ง (ROI) แยกแต่ละใบ โดยประวัติเดิมถูกเก็บไว้ครบถ้วน
          </p>
        </div>
        <button type="button" class="btn btn-teal-outline" data-goto-add-member>
          ${iconSvg('icon-plus', 'icon-sm')}
          <span>เพิ่มสมาชิกยิม</span>
        </button>
      </section>
    `;
  }

  const currency = selectedRoi.currency || 'THB';
  const hasVisits =
    selectedRoi.gym_visits_in_period > 0 && selectedRoi.current_cost_per_visit !== null;
  const targetVisits = selectedRoi.target_visits_needed;
  const progressPct =
    selectedRoi.visit_progress_pct !== null && selectedRoi.visit_progress_pct !== undefined
      ? Math.min(100, Math.max(0, Number(selectedRoi.visit_progress_pct)))
      : Math.min(100, Math.max(0, Number(selectedRoi.time_progress_pct || 0)));

  let deltaText = '';
  if (!hasVisits) {
    deltaText = `เช็กอินครั้งแรกวันนี้ ต้นทุนจะเริ่มต้นที่ ${formatCurrency(selectedRoi.next_visit_cost_per_visit, currency, 0)}/ครั้ง`;
  } else if (selectedRoi.savings_on_next_visit && selectedRoi.savings_on_next_visit > 0) {
    deltaText = `ไปวันนี้ลดอีก ${formatCurrency(selectedRoi.savings_on_next_visit, currency, 0)} → เหลือ ${formatCurrency(selectedRoi.next_visit_cost_per_visit, currency, 0)}/ครั้ง`;
  } else {
    deltaText = `ไปยิมครั้งถัดไป เหลือ ${formatCurrency(selectedRoi.next_visit_cost_per_visit, currency, 0)}/ครั้ง`;
  }

  const targetOnTrack =
    selectedRoi.target_cost_per_visit &&
    selectedRoi.projected_cost_per_visit &&
    selectedRoi.projected_cost_per_visit <= selectedRoi.target_cost_per_visit;

  return `
    <section class="card card-hero col-span-7" aria-labelledby="roi-hero-heading">
      ${
        activeRois.length > 1
          ? `
        <div class="h-scroll-strip member-switcher-strip" role="tablist" aria-label="เลือกดูความคุ้มค่าสมาชิกยิม">
          ${activeRois
            .map((m) => {
              const isSelected = m.membership_id === selectedRoi.membership_id;
              return `
                <button
                  type="button"
                  role="tab"
                  aria-selected="${isSelected}"
                  class="member-switch-pill ${isSelected ? 'is-active' : ''}"
                  data-hero-member-id="${escapeHtml(m.membership_id)}"
                  title="${escapeHtml(m.name)}"
                >
                  ${iconSvg('icon-venue-gym', 'icon-sm')}
                  <span>${escapeHtml(m.name)}</span>
                </button>
              `;
            })
            .join('')}
        </div>
      `
          : ''
      }

      <div class="${heroFade ? 'roi-body-fade' : ''}">
        <div class="card-header" style="margin-bottom: var(--space-3);">
          <div class="roi-top-meta">
            <span class="token-pill" data-venue="gym">
              ${iconSvg('icon-venue-gym', 'icon-sm')}
              <span>${escapeHtml(selectedRoi.name || 'สมาชิกยิม')}</span>
            </span>
            <span class="roi-days-pill tabular-nums">เหลือ ${formatNumber(selectedRoi.days_remaining)} วัน</span>
          </div>
          <button type="button" class="btn btn-ghost btn-sm" data-goto-tab="stats">จัดการสมาชิก</button>
        </div>

        <p id="roi-hero-heading" class="roi-label">ต้นทุนเฉลี่ยต่อครั้ง (Gym Membership ROI)</p>
        <div class="roi-figure-row">
          ${
            hasVisits
              ? `
            <span class="roi-hero-figure tabular-nums">${escapeHtml(formatCurrency(selectedRoi.current_cost_per_visit, currency, 0))}</span>
            <span class="roi-unit">/ ครั้ง</span>
          `
              : `
            <span class="roi-hero-figure tabular-nums" style="font-size: clamp(1.5rem, 4vw, 2rem);">ยังไม่ได้เข้ายิม</span>
          `
          }
        </div>

        <div class="roi-delta-pill tabular-nums" role="status">
          ${iconSvg('icon-check-circle', 'icon-sm')}
          <span>${escapeHtml(deltaText)}</span>
        </div>

        <div class="progress-block">
          <div class="progress-track" role="progressbar" aria-valuenow="${Math.round(progressPct)}" aria-valuemin="0" aria-valuemax="100">
            <div class="progress-fill" style="width: ${progressPct.toFixed(1)}%;"></div>
          </div>
          <div class="progress-captions tabular-nums">
            <span>
              เข้ายิมแล้ว <strong>${formatNumber(selectedRoi.gym_visits_in_period)}</strong>${
                targetVisits ? ` / ${formatNumber(targetVisits)} ครั้ง (ตามเป้า)` : ' ครั้งในรอบสัญญา'
              }
            </span>
            <strong>${Math.round(progressPct)}%</strong>
          </div>
        </div>

        <div class="roi-stats-grid">
          <div class="roi-stat-item">
            <div class="roi-stat-label">คาดการณ์สิ้นปี</div>
            <div class="roi-stat-value tabular-nums">
              ${
                selectedRoi.projected_cost_per_visit !== null
                  ? `${escapeHtml(formatCurrency(selectedRoi.projected_cost_per_visit, currency, 0))}/ครั้ง`
                  : '—'
              }
            </div>
            <div class="roi-stat-sub tabular-nums">
              ${
                selectedRoi.projected_annual_visits !== null
                  ? `~${formatNumber(selectedRoi.projected_annual_visits, 0)} ครั้ง/ปี`
                  : 'รอข้อมูลเพิ่มเติม'
              }
            </div>
          </div>

          <div class="roi-stat-item">
            <div class="roi-stat-label">เป้าหมายต่อครั้ง</div>
            <div class="roi-stat-value tabular-nums ${targetOnTrack ? 'text-success' : ''}">
              ${
                selectedRoi.target_cost_per_visit
                  ? escapeHtml(formatCurrency(selectedRoi.target_cost_per_visit, currency, 0))
                  : 'ยังไม่ตั้งเป้า'
              }
            </div>
            <div class="roi-stat-sub tabular-nums">
              ${
                selectedRoi.required_weekly_gym_pace !== null
                  ? `ต้องไป ${formatNumber(selectedRoi.required_weekly_gym_pace, 1)} ครั้ง/สัปดาห์`
                  : `ค่าสมาชิก ${escapeHtml(formatCurrency(selectedRoi.total_cost, currency, 0))}`
              }
            </div>
          </div>

          <div class="roi-stat-item">
            <div class="roi-stat-label">ระยะเวลาสัญญา</div>
            <div class="roi-stat-value tabular-nums">${Math.round(selectedRoi.time_progress_pct || 0)}%</div>
            <div class="roi-stat-sub tabular-nums">ผ่านมา ${formatNumber(selectedRoi.days_elapsed)}/${formatNumber(selectedRoi.days_total)} วัน</div>
          </div>
        </div>
      </div>
    </section>
  `;
}

function renderWeeklyConsistencyCard(summary, membership, scheduledPlans = []) {
  const overall = summary.overall_stats;
  const asOf = summary.as_of_date;
  const weekStart = getWeekStartMondayISO(asOf);

  const heatmapByDate = new Map((summary.heatmap || []).map((d) => [d.date, d]));
  const plannedWeekdays = new Set((membership?.planned_sessions || []).map((s) => s.weekday));
  const scheduledDates = new Set(
    (scheduledPlans || [])
      .filter((p) => p && p.status === 'planned' && p.plan_date)
      .map((p) => p.plan_date)
  );

  const weekDotsHtml = WEEKDAYS.map((wd) => {
    const dayIso = addDaysISO(weekStart, wd.index);
    const entry = heatmapByDate.get(dayIso);
    const isToday = dayIso === asOf;
    const isFuture = dayIso > asOf;
    const hasGym = (entry?.gym_count || 0) > 0;
    const hasNonGym = (entry?.non_gym_count || 0) > 0;

    let cls = '';
    if (hasGym && hasNonGym) cls = 'is-both';
    else if (hasGym) cls = 'is-gym';
    else if (hasNonGym) cls = 'is-non-gym';
    else if ((isFuture && plannedWeekdays.has(wd.index)) || (dayIso >= asOf && scheduledDates.has(dayIso))) {
      cls = 'is-planned';
    }

    if (isToday) cls += ' is-today';

    return `
      <div class="week-day-dot" title="${escapeHtml(formatThaiDate(dayIso))}">
        <span class="week-dot-circle ${cls}" aria-hidden="true">${hasGym || hasNonGym ? '✓' : ''}</span>
        <span>${wd.short}</span>
      </div>
    `;
  }).join('');

  return `
    <section class="card col-span-7" aria-labelledby="weekly-consistency-heading">
      <div class="card-header" style="margin-bottom: var(--space-3);">
        <div>
          <h2 id="weekly-consistency-heading" class="card-title">ความสม่ำเสมอรายสัปดาห์</h2>
          <p class="card-subtitle">นับรวมการออกกำลังกายทุกสถานที่ (ทั้งในยิมและนอกยิม)</p>
        </div>
        ${
          overall.is_rest_mode_active
            ? `<span class="token-pill" style="background: var(--status-info-bg); color: var(--status-info-fg); border-color: var(--status-info-border);">โหมดพักผ่อน</span>`
            : overall.weekly_goal_met
              ? `<span class="token-pill" style="background: var(--status-success-bg); color: var(--status-success-fg); border-color: var(--status-success-border);">ถึงเป้าสัปดาห์นี้แล้ว!</span>`
              : ''
        }
      </div>

      <div class="consistency-grid">
        <div>
          <div class="weekly-goal-box">
            ${renderWeeklyRingSvg(overall.this_week_total, overall.weekly_goal_days)}
            <div>
              <div style="font-weight: var(--weight-bold); font-size: var(--text-md);" class="tabular-nums">
                ${formatNumber(overall.this_week_total)} / ${formatNumber(overall.weekly_goal_days)} ครั้งในสัปดาห์นี้
              </div>
              <div class="venue-dot-legend tabular-nums">
                <span><span class="dot-swatch dot-gym"></span>ยิม ${formatNumber(overall.this_week_gym)}</span>
                <span><span class="dot-swatch dot-non-gym"></span>นอกยิม ${formatNumber(overall.this_week_non_gym)}</span>
              </div>
            </div>
          </div>
          <div class="week-dots-row" aria-label="สถานะการออกกำลังกายวันจันทร์ถึงอาทิตย์">
            ${weekDotsHtml}
          </div>
        </div>

        <div class="streak-box">
          <span class="text-xs text-muted">สตรีคต่อเนื่องรายสัปดาห์</span>
          <div class="streak-value-row">
            <span class="streak-flame">${iconSvg('icon-flame', 'icon-lg')}</span>
            <span class="streak-number tabular-nums">${formatNumber(overall.weekly_streak)}</span>
            <span class="text-sm text-secondary">สัปดาห์</span>
          </div>
          <span class="text-xs text-muted tabular-nums">
            รวมทั้งหมด ${formatNumber(overall.total_workouts)} ครั้ง (ยิม ${formatNumber(overall.gym_workouts)} • นอกยิม ${formatNumber(overall.non_gym_workouts)})
          </span>
        </div>
      </div>
    </section>
  `;
}

function renderMiniPreviewCard(summary) {
  const topCategories = (summary.category_breakdown || [])
    .filter((c) => c.total_count > 0)
    .slice(0, 3);

  return `
    <section class="card col-span-5" aria-labelledby="mini-preview-heading">
      <div class="card-header" style="margin-bottom: var(--space-3);">
        <div>
          <h2 id="mini-preview-heading" class="card-title">ภาพรวมกิจกรรมล่าสุด</h2>
          <p class="card-subtitle">กิจกรรม 12 สัปดาห์ล่าสุด &amp; ประเภทยอดนิยม</p>
        </div>
        <button type="button" class="btn btn-ghost btn-sm" data-goto-tab="calendar">ดูปฏิทิน</button>
      </div>

      ${renderHeatmapHtml(summary.heatmap, summary.heatmap_start_date, summary.heatmap_end_date, {
        filterVenue: 'all',
        compact: true,
      })}

      <div class="divider"></div>

      <div class="row-between" style="margin-bottom: var(--space-2);">
        <span class="text-xs text-muted" style="font-weight: var(--weight-semibold);">ประเภทที่เล่นบ่อย</span>
        <button type="button" class="btn btn-ghost btn-sm" data-goto-tab="stats" style="min-height: 28px; padding: 0 6px;">ดูสถิติทั้งหมด</button>
      </div>

      ${
        topCategories.length === 0
          ? `<p class="text-xs text-muted" style="margin: 0;">เริ่มเช็กอินครั้งแรกเพื่อดูสถิติแยกตามประเภทกีฬา</p>`
          : `
        <div class="cat-bar-list">
          ${topCategories
            .map((item) => {
              const cat = CATEGORY_MAP[item.category] || { label: item.category, icon: 'icon-outdoor_sport' };
              return `
                <div class="cat-bar-row" data-category="${escapeHtml(item.category)}">
                  <div class="cat-bar-top">
                    <span class="cat-bar-name">
                      ${iconSvg(cat.icon, 'icon-sm')}
                      <span>${escapeHtml(cat.label)}</span>
                    </span>
                    <span class="tabular-nums text-muted">${formatNumber(item.total_count)} ครั้ง (${Math.round(item.percentage)}%)</span>
                  </div>
                  <div class="cat-bar-track">
                    <div class="cat-bar-fill" style="width: ${Math.min(100, item.percentage)}%;"></div>
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>
      `
      }
    </section>
  `;
}

let activeHomeReminderListener = null;

export function renderHomeView(container, ctx) {
  const {
    summary,
    membership,
    memberships = [],
    scheduledPlans = [],
    user,
    onRefresh,
    onBackgroundSync,
    onNavigate,
  } = ctx;
  const prefs = loadUiPrefs();

  if (activeHomeReminderListener) {
    window.removeEventListener('mygym:reminders-updated', activeHomeReminderListener);
    activeHomeReminderListener = null;
  }

  const allMemberships =
    memberships.length > 0 ? memberships : membership?.memberships || [];
  const activeMemberships = allMemberships.filter((m) => m.is_active);
  const activeRois = (summary.memberships_roi || []).filter((m) => m.is_active);
  const memberNameMap = new Map(allMemberships.map((m) => [m.id, m.name]));

  const initialHeroId =
    activeRois.find((m) => m.membership_id === prefs.lastHeroMembershipId)?.membership_id ||
    activeRois[0]?.membership_id ||
    null;

  const initialMemberId =
    activeMemberships.find((m) => m.id === prefs.lastMembershipId)?.id ||
    activeMemberships.find((m) => m.id === initialHeroId)?.id ||
    activeMemberships[0]?.id ||
    null;

  const hasActiveGym = activeMemberships.length > 0;
  const initialVenue = !hasActiveGym ? 'non_gym' : prefs.lastVenue || 'gym';

  const state = {
    selectedHeroMembershipId: initialHeroId,
    heroFade: false,
    venue_type: initialVenue,
    membership_id: initialMemberId,
    category:
      initialVenue === 'gym'
        ? prefs.lastGymCat ||
          activeMemberships.find((m) => m.id === initialMemberId)?.default_category ||
          'weight_training'
        : prefs.lastNonGymCat || 'running',
    detailsOpen: false,
    location_name: '',
    latitude: null,
    longitude: null,
    pinAddress: null,
    duration_minutes: '',
    tags_raw: '',
    note: '',
    checkin_date: getTodayISO(user?.timezone),
    plan_time: '18:00',
    reminder_mode: 'both',
    completingPlanId: null,
    completingPlan: null,
    busyPlanId: null,
    submitting: false,
    instantFavId: null,
    activeFavoriteId: null,
    prefillFlash: false,
    saveFavOpen: false,
    saveFavLabel: '',
    savingFavorite: false,
    savingLocation: false,
    dismissedAlerts: new Set(),
    dismissedPlanBanners: new Set(),
    restUpdating: false,
  };

  function getSelectedMember() {
    if (!activeMemberships.length) return null;
    return (
      activeMemberships.find((m) => m.id === state.membership_id) || activeMemberships[0]
    );
  }

  function getContextualSavedLocations() {
    if (state.venue_type === 'gym') {
      const m = getSelectedMember();
      return Array.isArray(m?.locations) ? m.locations : [];
    }
    return Array.isArray(membership?.saved_locations) ? membership.saved_locations : [];
  }

  function getEffectivePinCoords() {
    if (isValidCoordPair(state.latitude, state.longitude)) {
      return {
        latitude: Number(state.latitude),
        longitude: Number(state.longitude),
        address: state.pinAddress || null,
        source: 'attached',
      };
    }
    const savedPin = findLocationPin(membership?.location_pins, state.location_name);
    if (savedPin) {
      return {
        latitude: Number(savedPin.latitude),
        longitude: Number(savedPin.longitude),
        address: savedPin.address || null,
        source: 'saved',
      };
    }
    return null;
  }

  function syncPinButtonDom() {
    const pinBtn = container.querySelector('#btn-qc-pin-location');
    const pinStatusEl = container.querySelector('#qc-pin-status');
    const coords = getEffectivePinCoords();
    if (pinBtn) {
      pinBtn.classList.toggle('is-pinned', Boolean(coords));
      pinBtn.setAttribute('data-venue', state.venue_type);
      const labelEl = pinBtn.querySelector('[data-pin-btn-label]');
      if (labelEl) {
        labelEl.textContent = coords ? 'ปักหมุดแล้ว' : 'ปักหมุด';
      }
      pinBtn.title = coords
        ? `พิกัด: ${formatCoords(coords.latitude, coords.longitude)} (แตะเพื่อแก้ไข)`
        : 'ปักหมุดพิกัดสถานที่นี้ด้วย GPS ค้นหา หรือแผนที่';
    }
    if (pinStatusEl) {
      if (coords) {
        pinStatusEl.hidden = false;
        pinStatusEl.innerHTML = `
          <span class="qc-pin-coords-badge tabular-nums" data-venue="${escapeHtml(state.venue_type)}">
            <span aria-hidden="true">📍</span>
            <span>${coords.source === 'saved' ? 'ใช้พิกัดที่บันทึกไว้' : 'แนบพิกัดแล้ว'} (${escapeHtml(formatCoords(coords.latitude, coords.longitude))})</span>
            ${
              coords.source === 'attached'
                ? `<button type="button" class="qc-pin-clear-x" id="btn-qc-clear-pin" aria-label="ล้างพิกัดที่แนบ">×</button>`
                : ''
            }
          </span>
        `;
        pinStatusEl.querySelector('#btn-qc-clear-pin')?.addEventListener('click', () => {
          state.latitude = null;
          state.longitude = null;
          state.pinAddress = null;
          syncPinButtonDom();
        });
      } else {
        pinStatusEl.hidden = true;
        pinStatusEl.innerHTML = '';
      }
    }
  }

  function renderLocationChipsHtml() {
    const isGym = state.venue_type === 'gym';
    const selectedMember = getSelectedMember();
    const savedList = getContextualSavedLocations();
    const trimmed = state.location_name.trim();
    const canOfferSave =
      trimmed.length > 0 &&
      !savedList.some((l) => l.toLowerCase() === trimmed.toLowerCase()) &&
      (!isGym || Boolean(selectedMember));

    if (!canOfferSave && savedList.length === 0) {
      return '';
    }

    const saveBtnHtml = canOfferSave
      ? `
        <button
          type="button"
          class="loc-save-btn"
          data-venue="${escapeHtml(state.venue_type)}"
          id="btn-inline-save-loc"
          ${state.savingLocation ? 'disabled' : ''}
        >
          ${state.savingLocation ? '<span class="spinner" aria-hidden="true"></span>' : iconSvg('icon-plus', 'icon-sm')}
          <span>${isGym ? `บันทึกเข้า ${escapeHtml(selectedMember.name)}` : 'บันทึกสถานที่นี้'}</span>
        </button>
      `
      : '';

    const chipsHtml = savedList
      .map((loc) => {
        const isActive = trimmed.length > 0 && trimmed.toLowerCase() === loc.toLowerCase();
        return `
          <button
            type="button"
            class="loc-chip ${isActive ? 'is-active' : ''}"
            data-venue="${escapeHtml(state.venue_type)}"
            data-quick-loc="${escapeHtml(loc)}"
          >
            ${iconSvg('icon-pin', 'icon-sm')}
            <span>${escapeHtml(loc)}</span>
          </button>
        `;
      })
      .join('');

    return `${saveBtnHtml}${chipsHtml}`;
  }

  function updateLocationChipsDom() {
    const row = container.querySelector('#qc-location-chips');
    const clearBtn = container.querySelector('#qc-location-clear');
    if (clearBtn) {
      clearBtn.hidden = !state.location_name;
    }
    syncPinButtonDom();
    if (!row) return;
    row.innerHTML = renderLocationChipsHtml();
    bindLocationChipHandlers();
  }

  function bindLocationChipHandlers() {
    container.querySelectorAll('[data-quick-loc]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const loc = btn.getAttribute('data-quick-loc') || '';
        const current = state.location_name.trim();
        state.location_name = current.toLowerCase() === loc.toLowerCase() ? '' : loc;
        state.latitude = null;
        state.longitude = null;
        state.pinAddress = null;
        const inputEl = container.querySelector('#qc-location');
        if (inputEl) inputEl.value = state.location_name;
        updateLocationChipsDom();
      });
    });

    container.querySelector('#btn-inline-save-loc')?.addEventListener('click', async () => {
      const trimmed = state.location_name.trim();
      if (!trimmed || state.savingLocation) return;
      const isGym = state.venue_type === 'gym';
      const selectedMember = getSelectedMember();

      state.savingLocation = true;
      updateLocationChipsDom();
      try {
        if (isGym && selectedMember) {
          const nextLocations = [...(selectedMember.locations || []), trimmed];
          await api.memberships.update(selectedMember.id, { locations: nextLocations });
          showToast(`บันทึกสาขา '${trimmed}' เข้า ${selectedMember.name} แล้ว`, 'success');
        } else {
          const nextSaved = [...(membership?.saved_locations || []), trimmed];
          await api.membership.update(
            buildMembershipUpdatePayload(membership, { saved_locations: nextSaved })
          );
          showToast(`บันทึกสถานที่ '${trimmed}' เรียบร้อยแล้ว`, 'success');
        }
        await onRefresh();
      } catch (err) {
        showToast(err?.message || 'ไม่สามารถบันทึกสถานที่ได้', 'error');
        state.savingLocation = false;
        updateLocationChipsDom();
      }
    });
  }

  function openManageFavoritesModal() {
    let workingFavorites = [...(membership?.favorites || [])];
    let editingId = null;
    let busy = false;

    const memberNameMap = new Map(allMemberships.map((m) => [m.id, m.name]));

    function renderModalBody() {
      if (workingFavorites.length === 0) {
        return `
          <div class="empty-state" style="padding: var(--space-5) var(--space-3);">
            <p class="empty-state-title">ยังไม่มีทางลัดที่บันทึกไว้</p>
            <p class="empty-state-desc">ปิดหน้าต่างนี้แล้วกด "★ ทางลัด" ที่การ์ดเช็กอินเพื่อสร้างทางลัดแรกได้เลย</p>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-primary" data-modal-cancel>ปิด</button>
          </div>
        `;
      }

      return `
        <div class="fav-manage-list" id="fav-manage-modal">
          ${workingFavorites
            .map((fav) => {
              const cat = CATEGORY_MAP[fav.category] || { label: fav.category };
              const memberName = fav.membership_id ? memberNameMap.get(fav.membership_id) : null;
              const metaParts = [
                fav.venue_type === 'gym' ? memberName || 'สมาชิกยิม' : 'นอกยิม',
                cat.label,
              ];
              if (fav.location_name) metaParts.push(fav.location_name);
              if (fav.duration_minutes) metaParts.push(formatDurationShort(fav.duration_minutes));

              const isEditing = editingId === fav.id;

              return `
                <div class="fav-manage-item">
                  <div class="fav-manage-main">
                    ${
                      isEditing
                        ? `
                      <div class="inline-add-row">
                        <input
                          type="text"
                          class="input"
                          maxlength="80"
                          id="fav-rename-input"
                          value="${escapeHtml(fav.label)}"
                          aria-label="ชื่อทางลัดใหม่"
                        />
                        <button type="button" class="btn btn-primary btn-sm" data-fav-save-rename="${escapeHtml(fav.id)}" ${busy ? 'disabled' : ''}>บันทึก</button>
                        <button type="button" class="btn btn-ghost btn-sm" data-fav-cancel-rename ${busy ? 'disabled' : ''}>ยกเลิก</button>
                      </div>
                    `
                        : `
                      <div class="row-inline" style="gap: 6px;">
                        <span class="dot-swatch ${fav.venue_type === 'gym' ? 'dot-gym' : 'dot-non-gym'}" style="margin: 0;"></span>
                        <strong style="font-size: var(--text-sm); word-break: break-word;">${escapeHtml(fav.label)}</strong>
                      </div>
                    `
                    }
                    <div class="text-xs text-muted">${escapeHtml(metaParts.join(' • '))}</div>
                  </div>
                  ${
                    !isEditing
                      ? `
                    <div class="fav-manage-actions">
                      <button type="button" class="btn btn-ghost btn-sm" data-fav-start-rename="${escapeHtml(fav.id)}" ${busy ? 'disabled' : ''}>เปลี่ยนชื่อ</button>
                      <button type="button" class="btn btn-ghost btn-sm" style="color: var(--status-danger-fg);" data-fav-delete="${escapeHtml(fav.id)}" ${busy ? 'disabled' : ''}>ลบ</button>
                    </div>
                  `
                      : ''
                  }
                </div>
              `;
            })
            .join('')}
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-secondary" data-modal-cancel>ปิด</button>
        </div>
      `;
    }

    function mountModal(panel) {
      panel.querySelector('[data-modal-cancel]')?.addEventListener('click', closeModal);

      panel.querySelectorAll('[data-fav-start-rename]').forEach((btn) => {
        btn.addEventListener('click', () => {
          editingId = btn.getAttribute('data-fav-start-rename');
          rerenderModal(panel);
          const input = panel.querySelector('#fav-rename-input');
          if (input instanceof HTMLInputElement) {
            input.focus();
            input.select();
          }
        });
      });

      panel.querySelector('[data-fav-cancel-rename]')?.addEventListener('click', () => {
        editingId = null;
        rerenderModal(panel);
      });

      const handleSaveRename = async (id) => {
        const input = panel.querySelector('#fav-rename-input');
        const nextLabel = String(input?.value || '').trim();
        if (!nextLabel) {
          showToast('กรุณาระบุชื่อทางลัด', 'error');
          return;
        }
        const nextList = workingFavorites.map((f) =>
          f.id === id ? { ...f, label: nextLabel.slice(0, 80) } : f
        );
        busy = true;
        rerenderModal(panel);
        try {
          await api.membership.update(
            buildMembershipUpdatePayload(membership, { favorites: nextList })
          );
          workingFavorites = nextList;
          editingId = null;
          busy = false;
          showToast('เปลี่ยนชื่อทางลัดเรียบร้อยแล้ว', 'success');
          rerenderModal(panel);
          await onRefresh();
        } catch (err) {
          busy = false;
          showToast(err?.message || 'ไม่สามารถเปลี่ยนชื่อทางลัดได้', 'error');
          rerenderModal(panel);
        }
      };

      panel.querySelector('[data-fav-save-rename]')?.addEventListener('click', (e) => {
        handleSaveRename(e.currentTarget.getAttribute('data-fav-save-rename'));
      });

      panel.querySelector('#fav-rename-input')?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          if (editingId) handleSaveRename(editingId);
        }
      });

      panel.querySelectorAll('[data-fav-delete]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = btn.getAttribute('data-fav-delete');
          const nextList = workingFavorites.filter((f) => f.id !== id);
          busy = true;
          rerenderModal(panel);
          try {
            await api.membership.update(
              buildMembershipUpdatePayload(membership, { favorites: nextList })
            );
            workingFavorites = nextList;
            busy = false;
            showToast('ลบทางลัดเรียบร้อยแล้ว', 'success');
            rerenderModal(panel);
            await onRefresh();
          } catch (err) {
            busy = false;
            showToast(err?.message || 'ไม่สามารถลบทางลัดได้', 'error');
            rerenderModal(panel);
          }
        });
      });
    }

    function rerenderModal(panel) {
      const bodyEl = panel.querySelector('.modal-body');
      if (!bodyEl) return;
      bodyEl.innerHTML = renderModalBody();
      mountModal(panel);
    }

    openModal({
      title: 'จัดการทางลัดเช็กอิน (Favorites)',
      bodyHtml: renderModalBody(),
      onMount: mountModal,
    });
  }

  function openReschedulePlanModal(plan) {
    const todayIso = getTodayISO(user?.timezone);
    const baseDate = plan.plan_date >= todayIso ? plan.plan_date : todayIso;
    const plus1 = addDaysISO(baseDate, 1);
    const plus2 = addDaysISO(baseDate, 2);
    const catLabel = CATEGORY_MAP[plan.category]?.label || plan.category;

    openModal({
      title: `เลื่อนแผน — ${catLabel}`,
      bodyHtml: `
        <form id="reschedule-plan-form" class="form-stack">
          <p class="text-xs text-muted" style="margin: 0;">
            แผนเดิม: ${escapeHtml(formatThaiDate(plan.plan_date))} เวลา ${escapeHtml(plan.plan_time || '18:00')}${plan.location_name ? ` · ${escapeHtml(plan.location_name)}` : ''}
          </p>

          <div class="row-inline">
            <button type="button" class="btn btn-secondary btn-sm" id="btn-resched-plus1" data-quick-resched="${escapeHtml(plus1)}">
              +1 วัน (${escapeHtml(formatThaiDate(plus1, { includeWeekday: false }))})
            </button>
            <button type="button" class="btn btn-secondary btn-sm" id="btn-resched-plus2" data-quick-resched="${escapeHtml(plus2)}">
              +2 วัน (${escapeHtml(formatThaiDate(plus2, { includeWeekday: false }))})
            </button>
          </div>

          <div class="form-grid-2">
            <div class="field">
              <label class="field-label" for="rs-plan-date">วันที่ใหม่</label>
              <input id="rs-plan-date" name="plan_date" type="date" class="input" required value="${escapeHtml(plus1)}" />
            </div>
            <div class="field">
              <label class="field-label" for="rs-plan-time">เวลาใหม่ (24 ชม.)</label>
              <input id="rs-plan-time" name="plan_time" type="time" class="input tabular-nums" required value="${escapeHtml(plan.plan_time || '18:00')}" />
            </div>
          </div>

          <div class="modal-footer">
            <button type="button" class="btn btn-secondary" data-modal-cancel>ยกเลิก</button>
            <button type="submit" class="btn btn-primary" id="rs-submit-btn">บันทึกการเลื่อนวัน</button>
          </div>
        </form>
      `,
      onMount(panel) {
        panel.querySelector('[data-modal-cancel]')?.addEventListener('click', closeModal);
        const dateInput = panel.querySelector('#rs-plan-date');
        const timeInput = panel.querySelector('#rs-plan-time');
        const submitBtn = panel.querySelector('#rs-submit-btn');

        async function submitReschedule(nextDate, nextTime) {
          const cleanTime = String(nextTime || '18:00').slice(0, 5);
          if (!nextDate || !/^([01]\d|2[0-3]):[0-5]\d$/.test(cleanTime)) {
            showToast('กรุณาระบุวันที่และเวลาให้ถูกต้อง', 'error');
            return;
          }
          if (submitBtn) submitBtn.disabled = true;
          try {
            await api.plans.update(plan.id, {
              plan_date: nextDate,
              plan_time: cleanTime,
              status: 'planned',
            });
            closeModal();
            showToast(
              `เลื่อนแผนไปยัง ${formatThaiDate(nextDate, { includeWeekday: false })} เวลา ${cleanTime} แล้ว`,
              'success'
            );
            await onRefresh();
          } catch (err) {
            showToast(err?.message || 'ไม่สามารถเลื่อนวันแผนได้', 'error');
            if (submitBtn) submitBtn.disabled = false;
          }
        }

        panel.querySelectorAll('[data-quick-resched]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const targetDate = btn.getAttribute('data-quick-resched');
            if (dateInput && targetDate) dateInput.value = targetDate;
            submitReschedule(targetDate, timeInput?.value || plan.plan_time || '18:00');
          });
        });

        panel.querySelector('#reschedule-plan-form')?.addEventListener('submit', (e) => {
          e.preventDefault();
          submitReschedule(dateInput?.value, timeInput?.value);
        });
      },
    });
  }

  function renderScheduledReminderRegionHtml() {
    const evaluation = evaluateScheduledPlanReminders(
      scheduledPlans,
      membership,
      user?.timezone
    );
    const visibleNightPlans = evaluation.nightBeforePlans.filter(
      (p) => !state.dismissedPlanBanners.has(`night:${p.id}`)
    );
    const visibleSameDayPlans = evaluation.sameDayAlertPlans.filter(
      (p) => !state.dismissedPlanBanners.has(`sameday:${p.id}`)
    );
    const duePlans = evaluation.dueAndOverduePlans;

    if (
      visibleNightPlans.length === 0 &&
      visibleSameDayPlans.length === 0 &&
      duePlans.length === 0
    ) {
      return '';
    }

    const sameDayBannersHtml = visibleSameDayPlans
      .map((plan) => {
        const cat = CATEGORY_MAP[plan.category] || { label: plan.category };
        const place = plan.location_name || plan.membership_name || '';
        const text = `⏰ ใกล้ถึงเวลา ${plan.plan_time} · ${cat.label}${place ? ` · ${place}` : ''}`;
        return `
          <div class="alert-banner plan-reminder-banner is-same-day" role="status" data-plan-banner="sameday:${escapeHtml(plan.id)}">
            <div class="alert-body">
              <p class="alert-title">${escapeHtml(text)}</p>
              <p class="alert-message">เตรียมตัวออกกำลังกาย เมื่อเสร็จแล้วกดเช็คอินตามแผนด้านล่างได้เลย</p>
            </div>
            <div class="alert-actions">
              <button type="button" class="alert-dismiss" data-dismiss-plan-banner="sameday:${escapeHtml(plan.id)}" aria-label="ปิดการแจ้งเตือนนี้">×</button>
            </div>
          </div>
        `;
      })
      .join('');

    const nightBeforeBannersHtml = visibleNightPlans
      .map((plan) => {
        const cat = CATEGORY_MAP[plan.category] || { label: plan.category };
        const place = plan.location_name || plan.membership_name || '';
        const text = `🌙 พรุ่งนี้ ${plan.plan_time} มีแผน: ${cat.label}${place ? ` · ${place}` : ''} — เตรียมชุดและอุปกรณ์ให้พร้อม`;
        return `
          <div class="alert-banner plan-reminder-banner is-night-before" role="status" data-plan-banner="night:${escapeHtml(plan.id)}">
            <div class="alert-body">
              <p class="alert-title">${escapeHtml(text)}</p>
              ${plan.note ? `<p class="alert-message">${escapeHtml(plan.note)}</p>` : ''}
            </div>
            <div class="alert-actions">
              <button type="button" class="alert-dismiss" data-dismiss-plan-banner="night:${escapeHtml(plan.id)}" aria-label="ปิดการแจ้งเตือนนี้">×</button>
            </div>
          </div>
        `;
      })
      .join('');

    const dueCardHtml =
      duePlans.length > 0
        ? `
      <section class="card due-plans-card" id="due-plans-card" aria-labelledby="due-plans-heading">
        <div class="card-header" style="margin-bottom: var(--space-3);">
          <div>
            <h2 id="due-plans-heading" class="card-title">📌 แผนออกกำลังกายพร้อมเช็คอิน</h2>
            <p class="card-subtitle">กดยืนยันเมื่อออกกำลังกายเสร็จเพื่อบันทึกจริงและคำนวณต้นทุนสมาชิก</p>
          </div>
          <span class="token-pill tabular-nums" style="background: var(--brand-primary-tint); color: var(--brand-primary-text); border-color: var(--venue-gym-border);">
            ${formatNumber(duePlans.length)} แผน
          </span>
        </div>

        <div class="due-plans-list">
          ${duePlans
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
              const isBusy = state.busyPlanId === plan.id;
              const isCompleting = state.completingPlanId === plan.id;

              let stateBadgeHtml = '';
              if (plan.state === 'due_now') {
                stateBadgeHtml = `<span class="plan-state-badge is-due-now">🔔 ถึงเวลาแล้ว (${escapeHtml(plan.plan_time)})</span>`;
              } else if (plan.state === 'overdue') {
                stateBadgeHtml = `<span class="plan-state-badge is-overdue">⏳ ค้างจาก ${escapeHtml(formatThaiDate(plan.plan_date, { includeWeekday: false }))}</span>`;
              } else {
                stateBadgeHtml = `<span class="plan-state-badge is-today">📅 วันนี้ ${escapeHtml(plan.plan_time)}</span>`;
              }

              const metaParts = [];
              if (plan.location_name) metaParts.push(plan.location_name);
              if (plan.duration_minutes) metaParts.push(formatDurationShort(plan.duration_minutes));
              if (plan.note) metaParts.push(plan.note);

              const primaryLabel =
                plan.state === 'overdue' ? '✓ เช็คอินย้อนหลัง' : '✓ เช็คอินตามแผน';

              return `
                <article class="due-plan-item ${isCompleting ? 'is-completing' : ''}">
                  <div class="due-plan-top">
                    <div class="due-plan-info">
                      <div class="due-plan-badges">
                        ${stateBadgeHtml}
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
                      ${
                        metaParts.length > 0
                          ? `<div class="due-plan-meta tabular-nums">${escapeHtml(metaParts.join(' • '))}</div>`
                          : ''
                      }
                    </div>
                  </div>

                  <div class="due-plan-actions">
                    <button
                      type="button"
                      class="btn ${plan.venue_type === 'gym' ? 'btn-primary' : 'btn-accent'} btn-sm"
                      data-due-checkin="${escapeHtml(plan.id)}"
                      ${isBusy || state.submitting ? 'disabled' : ''}
                    >
                      ${isBusy ? '<span class="spinner" aria-hidden="true"></span>' : ''}
                      <span>${escapeHtml(primaryLabel)}</span>
                    </button>
                    <button
                      type="button"
                      class="btn btn-secondary btn-sm"
                      data-due-edit-checkin="${escapeHtml(plan.id)}"
                      ${isBusy ? 'disabled' : ''}
                    >
                      แก้ไขก่อนเช็คอิน
                    </button>
                    <button
                      type="button"
                      class="btn btn-ghost btn-sm"
                      data-due-reschedule="${escapeHtml(plan.id)}"
                      ${isBusy ? 'disabled' : ''}
                    >
                      เลื่อนวัน
                    </button>
                    <button
                      type="button"
                      class="btn btn-ghost btn-sm"
                      style="color: var(--ink-muted);"
                      data-due-skip="${escapeHtml(plan.id)}"
                      ${isBusy ? 'disabled' : ''}
                    >
                      ข้าม
                    </button>
                  </div>
                </article>
              `;
            })
            .join('')}
        </div>
      </section>
    `
        : '';

    return `
      ${
        sameDayBannersHtml || nightBeforeBannersHtml
          ? `<div class="alerts-stack" aria-label="การแจ้งเตือนแผนออกกำลังกาย">${sameDayBannersHtml}${nightBeforeBannersHtml}</div>`
          : ''
      }
      ${dueCardHtml}
    `;
  }

  function bindScheduledReminderHandlers() {
    const region = container.querySelector('#home-plan-reminders-region');
    if (!region) return;

    region.querySelectorAll('[data-dismiss-plan-banner]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-dismiss-plan-banner');
        if (key) {
          state.dismissedPlanBanners.add(key);
          refreshReminderRegionInPlace();
        }
      });
    });

    region.querySelectorAll('[data-due-checkin]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const planId = btn.getAttribute('data-due-checkin');
        const plan = (scheduledPlans || []).find((p) => p.id === planId);
        if (!plan || state.busyPlanId) return;
        state.busyPlanId = plan.id;
        refreshReminderRegionInPlace();
        try {
          await api.plans.checkin(plan.id);
          const catLabel = CATEGORY_MAP[plan.category]?.label || plan.category;
          showToast(
            plan.venue_type === 'gym'
              ? `เช็คอินตามแผน (${catLabel}) เรียบร้อย! ต้นทุนต่อครั้งลดลงแล้ว`
              : `เช็คอินตามแผน (${catLabel}) นอกยิมเรียบร้อย!`,
            'success'
          );
          if (state.completingPlanId === plan.id) {
            state.completingPlanId = null;
            state.completingPlan = null;
          }
          await onRefresh();
        } catch (err) {
          showToast(err?.message || 'ไม่สามารถเช็คอินตามแผนได้', 'error');
          state.busyPlanId = null;
          refreshReminderRegionInPlace();
        }
      });
    });

    region.querySelectorAll('[data-due-edit-checkin]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const planId = btn.getAttribute('data-due-edit-checkin');
        const plan = (scheduledPlans || []).find((p) => p.id === planId);
        if (!plan) return;
        const todayIso = getTodayISO(user?.timezone);

        state.completingPlanId = plan.id;
        state.completingPlan = plan;
        state.venue_type = plan.venue_type || 'gym';
        if (state.venue_type === 'gym') {
          const validMember =
            activeMemberships.find((m) => m.id === plan.membership_id) ||
            activeMemberships[0] ||
            null;
          state.membership_id = validMember?.id || null;
          if (validMember) {
            state.selectedHeroMembershipId = validMember.id;
          }
        }
        state.category = plan.category || 'weight_training';
        state.location_name = plan.location_name || '';
        state.duration_minutes =
          plan.duration_minutes !== null && plan.duration_minutes !== undefined
            ? String(plan.duration_minutes)
            : '';
        state.tags_raw = Array.isArray(plan.workout_tags) ? plan.workout_tags.join(', ') : '';
        state.note = plan.note || '';
        state.checkin_date = plan.plan_date <= todayIso ? plan.plan_date : todayIso;
        state.activeFavoriteId = null;
        state.prefillFlash = true;
        if (state.tags_raw || state.note) {
          state.detailsOpen = true;
        }
        draw();

        const qcCard = container.querySelector('#quick-checkin-card');
        if (qcCard instanceof HTMLElement) {
          qcCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
        announce('เติมข้อมูลจากแผนออกกำลังกายเรียบร้อย สามารถแก้ไขแล้วกดเช็คอินตามแผนได้');
      });
    });

    region.querySelectorAll('[data-due-reschedule]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const planId = btn.getAttribute('data-due-reschedule');
        const plan = (scheduledPlans || []).find((p) => p.id === planId);
        if (plan) openReschedulePlanModal(plan);
      });
    });

    region.querySelectorAll('[data-due-skip]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const planId = btn.getAttribute('data-due-skip');
        const plan = (scheduledPlans || []).find((p) => p.id === planId);
        if (!plan || state.busyPlanId) return;
        state.busyPlanId = plan.id;
        refreshReminderRegionInPlace();
        try {
          await api.plans.update(plan.id, { status: 'skipped' });
          if (state.completingPlanId === plan.id) {
            state.completingPlanId = null;
            state.completingPlan = null;
          }
          showToast('ข้ามแผนออกกำลังกายนี้เรียบร้อยแล้ว', 'info');
          await onRefresh();
        } catch (err) {
          showToast(err?.message || 'ไม่สามารถอัปเดตสถานะแผนได้', 'error');
          state.busyPlanId = null;
          refreshReminderRegionInPlace();
        }
      });
    });
  }

  function refreshReminderRegionInPlace() {
    const region = container.querySelector('#home-plan-reminders-region');
    if (!region) return;
    region.innerHTML = renderScheduledReminderRegionHtml();
    bindScheduledReminderHandlers();
  }

  function draw() {
    const overall = summary.overall_stats;
    const selectedRoi =
      activeRois.find((m) => m.membership_id === state.selectedHeroMembershipId) ||
      activeRois[0] ||
      null;
    const selectedMember = getSelectedMember();
    const activeAlerts = (summary.smart_alerts || []).filter(
      (a) => !state.dismissedAlerts.has(a.id)
    );
    const activeCat = CATEGORY_MAP[state.category] || CATEGORIES[0];
    const isGym = state.venue_type === 'gym';
    const todayIso = getTodayISO(user?.timezone);
    const favorites = Array.isArray(membership?.favorites) ? membership.favorites : [];
    const isFuturePlanMode =
      !state.completingPlanId && Boolean(state.checkin_date && state.checkin_date > todayIso);

    const locationPlaceholder = isGym
      ? selectedMember?.locations?.[0]
        ? `เช่น ${selectedMember.locations[0]}`
        : 'เช่น สาขาพระราม 9, อโศก'
      : 'เช่น สวนลุมพินี, สวนเบญจกิติ, Urban Playground';

    const flashClass = state.prefillFlash ? 'qc-prefill-flash' : '';
    const heroFadeNow = state.heroFade;
    state.heroFade = false;
    state.prefillFlash = false;

    container.innerHTML = `
      <div class="page-header">
        <div>
          <h1 class="page-title">สวัสดี, ${escapeHtml(user?.display_name || 'นักออกกำลังกาย')}</h1>
          <p class="page-subtitle">${escapeHtml(formatThaiDate(todayIso))}</p>
        </div>
        ${
          overall.checked_in_today
            ? `<span class="token-pill" style="background: var(--status-success-bg); color: var(--status-success-fg); border-color: var(--status-success-border);">
                ${iconSvg('icon-check-circle', 'icon-sm')}
                <span class="tabular-nums">เช็กอินวันนี้แล้ว ${formatNumber(overall.today_checkins_count)} ครั้ง</span>
              </span>`
            : ''
        }
      </div>

      <div class="stack">
        <!-- Scheduled Plan Reminders (Night-Before / Same-Day) & Due Check-In Card -->
        <div id="home-plan-reminders-region" class="stack">
          ${renderScheduledReminderRegionHtml()}
        </div>

        ${
          overall.is_rest_mode_active && membership?.rest_mode_until
            ? `
          <div class="alert-banner severity-info" role="status">
            <div class="alert-body">
              <p class="alert-title">กำลังอยู่ในโหมดพักผ่อนถึง ${escapeHtml(formatThaiDate(membership.rest_mode_until, { includeWeekday: false }))}</p>
              <p class="alert-message">พักผ่อนให้เต็มที่ ระบบได้หยุดแจ้งเตือนและช่วยรักษาสตรีครายสัปดาห์ของคุณไว้แล้ว</p>
            </div>
            <div class="alert-actions">
              <button type="button" class="btn btn-secondary btn-sm" id="btn-disable-rest-home" ${state.restUpdating ? 'disabled' : ''}>
                ปิดโหมดพัก
              </button>
            </div>
          </div>
        `
            : ''
        }

        ${
          activeAlerts.length > 0
            ? `
          <div class="alerts-stack" aria-label="การแจ้งเตือนอัจฉริยะ">
            ${activeAlerts
              .map(
                (alert) => `
              <div class="alert-banner severity-${escapeHtml(alert.severity)}" role="status">
                <div class="alert-body">
                  <p class="alert-title">${escapeHtml(alert.title)}</p>
                  <p class="alert-message">${escapeHtml(alert.message)}</p>
                </div>
                <div class="alert-actions">
                  ${
                    alert.type === 'inactivity'
                      ? `<button type="button" class="btn btn-secondary btn-sm" data-goto-tab="planner">โหมดพัก</button>`
                      : ''
                  }
                  <button type="button" class="alert-dismiss" data-dismiss-alert="${escapeHtml(alert.id)}" aria-label="ปิดการแจ้งเตือนนี้">×</button>
                </div>
              </div>
            `
              )
              .join('')}
          </div>
        `
            : ''
        }

        <div class="bento-home">
          ${renderRoiHeroCard(activeRois, selectedRoi, heroFadeNow)}

          <section class="card col-span-5 ${isFuturePlanMode ? 'is-future-plan-card' : ''}" id="quick-checkin-card" aria-labelledby="quick-checkin-heading">
            <div class="card-header qc-card-header" style="margin-bottom: var(--space-3);">
              <div>
                <h2 id="quick-checkin-heading" class="card-title">${isFuturePlanMode ? 'ลงแผนออกกำลังกายล่วงหน้า' : 'เช็กอินออกกำลังกาย'}</h2>
                <p class="card-subtitle">${isFuturePlanMode ? 'เลือกวันล่วงหน้าไว้ ระบบจะเตือนก่อนถึงเวลา' : 'กดเลือกหรือเปลี่ยนวันที่เพื่อวางแผนล่วงหน้า'}</p>
              </div>
              <div class="qc-date-chip-wrap">
                <label class="sr-only" for="qc-date">วันที่ออกกำลังกายหรือวันวางแผน</label>
                <input
                  id="qc-date"
                  name="checkin_date"
                  type="date"
                  class="qc-date-input tabular-nums ${isFuturePlanMode ? 'is-future' : ''}"
                  aria-label="เลือกวันที่ออกกำลังกายหรือวันวางแผนล่วงหน้า"
                  value="${escapeHtml(state.checkin_date)}"
                />
                <span class="qc-date-subtext tabular-nums">${escapeHtml(formatThaiDate(state.checkin_date, { includeWeekday: false }))}</span>
              </div>
            </div>

            <!-- Favorite Check-In Shortcuts Strip -->
            <div class="favorites-section" aria-label="ทางลัดเช็กอินด่วน">
              <div class="fav-header-row">
                <span class="fav-heading">
                  ${iconSvg('icon-star', 'icon-sm')}
                  <span>ทางลัดเช็คอิน (Favorites)</span>
                </span>
                ${
                  favorites.length > 0
                    ? `<button type="button" class="btn-link-sm" id="btn-manage-favorites">จัดการ</button>`
                    : ''
                }
              </div>

              ${
                favorites.length === 0
                  ? `<p class="fav-empty-hint">กด ★ ทางลัด ด้านล่างเพื่อบันทึกสูตรเช็คอินที่ใช้บ่อยไว้กด 1 คลิก</p>`
                  : `
                <div class="h-scroll-strip" id="favorites-strip">
                  ${favorites
                    .map((fav) => {
                      const isSelected = state.activeFavoriteId === fav.id;
                      const isBoltBusy = state.instantFavId === fav.id;
                      return `
                        <div class="fav-chip ${isSelected ? 'is-selected' : ''}" data-venue="${escapeHtml(fav.venue_type)}">
                          <button
                            type="button"
                            class="fav-chip-fill"
                            data-fav-fill="${escapeHtml(fav.id)}"
                            title="เติมข้อมูลจากทางลัด: ${escapeHtml(fav.label)}"
                          >
                            <span class="dot-swatch ${fav.venue_type === 'gym' ? 'dot-gym' : 'dot-non-gym'}" aria-hidden="true"></span>
                            <span class="fav-chip-label">${escapeHtml(fav.label)}</span>
                          </button>
                          <button
                            type="button"
                            class="fav-chip-bolt"
                            data-fav-bolt="${escapeHtml(fav.id)}"
                            aria-label="เช็คอินทันที: ${escapeHtml(fav.label)}"
                            title="เช็คอินทันที (1 คลิก)"
                            ${state.instantFavId !== null || state.submitting ? 'disabled' : ''}
                          >
                            ${
                              isBoltBusy
                                ? '<span class="spinner" style="width:14px;height:14px;" aria-hidden="true"></span>'
                                : iconSvg('icon-bolt', 'icon-sm')
                            }
                          </button>
                        </div>
                      `;
                    })
                    .join('')}
                </div>
              `
              }
            </div>

            <form id="quick-checkin-form" class="form-stack ${flashClass}" data-venue="${escapeHtml(state.venue_type)}">
              <!-- Venue Segmented Control -->
              <div>
                <div class="segmented" role="radiogroup" aria-label="เลือกสถานที่ออกกำลังกาย">
                  <button
                    type="button"
                    role="radio"
                    aria-checked="${isGym}"
                    data-venue="gym"
                    data-select-venue="gym"
                    class="segmented-btn ${isGym ? 'is-active' : ''}"
                  >
                    ${iconSvg('icon-venue-gym', 'icon-sm')}
                    <span>สมาชิกยิม</span>
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked="${!isGym}"
                    data-venue="non_gym"
                    data-select-venue="non_gym"
                    class="segmented-btn ${!isGym ? 'is-active' : ''}"
                  >
                    ${iconSvg('icon-venue-non_gym', 'icon-sm')}
                    <span>นอกยิม / ทั่วไป</span>
                  </button>
                </div>
                <p class="venue-hint">${escapeHtml(VENUES[state.venue_type].hint)}</p>
              </div>

              <!-- Active Member Selector (Gym Venue Only) -->
              ${
                isGym
                  ? activeMemberships.length > 1
                    ? `
                  <div>
                    <div class="field-label" style="margin-bottom: 6px;">เลือกสมาชิก (Member)</div>
                    <div class="h-scroll-strip" role="radiogroup" aria-label="เลือกสมาชิกยิมสำหรับเช็กอินนี้">
                      ${activeMemberships
                        .map((m) => {
                          const checked = selectedMember?.id === m.id;
                          return `
                            <button
                              type="button"
                              role="radio"
                              aria-checked="${checked}"
                              class="member-select-pill"
                              data-select-member="${escapeHtml(m.id)}"
                              title="${escapeHtml(m.name)}"
                            >
                              ${iconSvg('icon-venue-gym', 'icon-sm')}
                              <span>${escapeHtml(m.name)}</span>
                            </button>
                          `;
                        })
                        .join('')}
                    </div>
                  </div>
                `
                    : activeMemberships.length === 1
                      ? `
                  <div>
                    <span class="member-single-pill">
                      ${iconSvg('icon-venue-gym', 'icon-sm')}
                      <span>${escapeHtml(activeMemberships[0].name)} • นับ ROI อัตโนมัติ</span>
                    </span>
                  </div>
                `
                      : `
                  <div class="member-empty-inline">
                    <span>ยังไม่มีสมาชิกยิมที่ใช้งานอยู่</span>
                    <button type="button" class="btn-link-sm" data-goto-add-member>เพิ่มสมาชิก →</button>
                  </div>
                `
                  : ''
              }

              <!-- 7 Workout Categories -->
              <div>
                <div class="field-label" style="margin-bottom: 8px;">ประเภทการออกกำลังกาย</div>
                <div class="category-grid" role="group" aria-label="เลือกประเภทการออกกำลังกาย">
                  ${CATEGORIES.map((cat) => {
                    const selected = state.category === cat.key;
                    return `
                      <button
                        type="button"
                        class="category-chip"
                        data-category="${escapeHtml(cat.key)}"
                        data-select-category="${escapeHtml(cat.key)}"
                        aria-pressed="${selected}"
                      >
                        ${iconSvg(cat.icon, 'icon-sm')}
                        <span>${escapeHtml(cat.label)}</span>
                      </button>
                    `;
                  }).join('')}
                </div>
              </div>

              <!-- Duration Presets (30 นาที / 1 ชม. / 2 ชม. / 3 ชม.) + Visible Custom Minutes Input -->
              <div>
                <div class="field-label" style="margin-bottom: 6px;">ระยะเวลา (ไม่บังคับ)</div>
                <div class="duration-preset-grid" role="group" aria-label="เลือกระยะเวลาด่วน" data-venue="${escapeHtml(state.venue_type)}">
                  ${DURATION_PRESETS.map((preset) => {
                    const pressed = String(state.duration_minutes) === String(preset.minutes);
                    return `
                      <button
                        type="button"
                        class="duration-preset-btn tabular-nums"
                        data-venue="${escapeHtml(state.venue_type)}"
                        data-quick-duration="${preset.minutes}"
                        aria-pressed="${pressed}"
                      >
                        ${escapeHtml(preset.label)}
                      </button>
                    `;
                  }).join('')}
                </div>
                <div class="duration-custom-row">
                  <div class="input-clear-wrap">
                    <input
                      id="qc-duration"
                      name="duration_minutes"
                      type="number"
                      min="1"
                      max="1440"
                      inputmode="numeric"
                      class="input tabular-nums"
                      aria-label="กรอกระยะเวลาออกกำลังกายเองเป็นนาที"
                      placeholder="หรือกรอกเวลาเอง (นาที) เช่น 45, 90..."
                      value="${escapeHtml(state.duration_minutes)}"
                    />
                    <button
                      type="button"
                      class="input-clear-btn"
                      id="qc-duration-clear"
                      aria-label="ล้างระยะเวลา"
                      ${state.duration_minutes ? '' : 'hidden'}
                    >×</button>
                  </div>
                </div>
              </div>

              <!-- Location / Branch Input + Pin Button + Contextual Quick-Pick Chips -->
              <div class="field">
                <label class="field-label" for="qc-location">${isGym ? 'สาขา / สถานที่ยิม' : 'สถานที่ออกกำลังกาย'}</label>
                <div class="qc-location-row">
                  <div class="input-clear-wrap qc-location-input-wrap">
                    <input
                      id="qc-location"
                      name="location_name"
                      type="text"
                      maxlength="120"
                      class="input"
                      placeholder="${escapeHtml(locationPlaceholder)}"
                      value="${escapeHtml(state.location_name)}"
                    />
                    <button
                      type="button"
                      class="input-clear-btn"
                      id="qc-location-clear"
                      aria-label="ล้างชื่อสถานที่"
                      ${state.location_name ? '' : 'hidden'}
                    >×</button>
                  </div>
                  <button
                    type="button"
                    class="btn-loc-pin ${getEffectivePinCoords() ? 'is-pinned' : ''}"
                    id="btn-qc-pin-location"
                    data-venue="${escapeHtml(state.venue_type)}"
                    aria-label="ปักหมุดพิกัดสถานที่ออกกำลังกาย"
                  >
                    <span aria-hidden="true">📍</span>
                    <span data-pin-btn-label>${getEffectivePinCoords() ? 'ปักหมุดแล้ว' : 'ปักหมุด'}</span>
                  </button>
                </div>
                <div id="qc-pin-status" class="qc-pin-status" hidden></div>
                <div class="location-chips-row" id="qc-location-chips">
                  ${renderLocationChipsHtml()}
                </div>
              </div>

              <!-- Collapsible Extra Details (Tags / Note) -->
              <div>
                <button
                  type="button"
                  class="accordion-trigger"
                  id="toggle-checkin-details"
                  aria-expanded="${state.detailsOpen}"
                >
                  <span>${state.detailsOpen ? '− ซ่อนรายละเอียดเพิ่มเติม' : '+ เพิ่มรายละเอียด (แท็ก / โน้ต)'}</span>
                </button>

                ${
                  state.detailsOpen
                    ? `
                  <div class="accordion-panel form-stack">
                    <div class="field">
                      <label class="field-label" for="qc-tags">แท็ก (คั่นด้วยจุลภาค)</label>
                      <input
                        id="qc-tags"
                        name="tags_raw"
                        type="text"
                        class="input"
                        placeholder="เช่น PushDay, Zone2, Bouldering"
                        value="${escapeHtml(state.tags_raw)}"
                      />
                    </div>

                    <div class="field">
                      <label class="field-label" for="qc-note">บันทึกเพิ่มเติม</label>
                      <textarea
                        id="qc-note"
                        name="note"
                        maxlength="1000"
                        class="textarea"
                        placeholder="บันทึกความรู้สึก น้ำหนักที่ยก หรือระยะทางวิ่ง..."
                      >${escapeHtml(state.note)}</textarea>
                    </div>
                  </div>
                `
                    : ''
                }
              </div>

              ${
                isFuturePlanMode
                  ? `
                <!-- Auto-Future-Plan Mode Panel -->
                <div class="future-plan-panel" id="future-plan-panel" role="region" aria-label="ตั้งค่าแผนล่วงหน้า">
                  <div class="future-plan-panel-head">
                    <span class="future-plan-badge">📅 โหมดลงแผนล่วงหน้า</span>
                    <button type="button" class="btn-link-sm" id="btn-reset-to-today">กลับเป็นวันนี้</button>
                  </div>

                  <div class="field">
                    <label class="field-label" for="qc-plan-time">เวลาที่ตั้งใจไป (24 ชม.)</label>
                    <input
                      id="qc-plan-time"
                      name="plan_time"
                      type="time"
                      class="input tabular-nums"
                      value="${escapeHtml(state.plan_time || '18:00')}"
                    />
                  </div>

                  <div>
                    <div class="field-label" style="margin-bottom: 6px;">การแจ้งเตือน</div>
                    <div class="reminder-pills-grid" role="radiogroup" aria-label="เลือกรูปแบบการแจ้งเตือนแผนล่วงหน้า">
                      ${REMINDER_MODES.map((mode) => {
                        const checked = state.reminder_mode === mode.key;
                        return `
                          <button
                            type="button"
                            role="radio"
                            aria-checked="${checked}"
                            class="reminder-mode-pill"
                            data-select-reminder-mode="${escapeHtml(mode.key)}"
                          >
                            ${escapeHtml(mode.shortLabel)}
                          </button>
                        `;
                      }).join('')}
                    </div>
                  </div>
                </div>
              `
                  : ''
              }

              ${
                state.completingPlanId && state.completingPlan
                  ? `
                <div class="completing-plan-banner" role="status">
                  <div>
                    <strong>📌 กำลังเช็คอินตามแผนที่เลือก</strong>
                    <div class="text-xs text-secondary">
                      ${escapeHtml(formatThaiDate(state.completingPlan.plan_date, { includeWeekday: false }))} เวลา ${escapeHtml(state.completingPlan.plan_time || '18:00')} — ปรับข้อมูลด้านบนแล้วกดบันทึกเพื่อเช็คอินตามแผน
                    </div>
                  </div>
                  <button type="button" class="btn btn-ghost btn-sm" id="btn-cancel-completing-plan">ยกเลิก</button>
                </div>
              `
                  : ''
              }

              <!-- Primary Check-In / Future Plan CTA + Save Favorite Shortcut Button -->
              <div class="qc-cta-row">
                <button
                  type="submit"
                  class="btn ${isFuturePlanMode ? 'btn-accent' : isGym ? 'btn-primary' : 'btn-accent'} btn-lg btn-cta-main"
                  id="qc-primary-submit-btn"
                  ${state.submitting || state.instantFavId !== null ? 'disabled' : ''}
                >
                  ${
                    state.submitting
                      ? '<span class="spinner" aria-hidden="true"></span>'
                      : isFuturePlanMode
                        ? iconSvg('icon-calendar-plus', 'icon')
                        : iconSvg('icon-check-circle', 'icon')
                  }
                  <span>${
                    isFuturePlanMode
                      ? '📅 บันทึกเป็นแผนล่วงหน้า'
                      : state.completingPlanId
                        ? `✓ ยืนยันเช็คอินตามแผน (${escapeHtml(activeCat.shortLabel)})`
                        : `เช็กอิน (${escapeHtml(activeCat.shortLabel)})`
                  }</span>
                </button>
                <button
                  type="button"
                  class="btn-fav-save"
                  id="btn-toggle-save-fav"
                  aria-expanded="${state.saveFavOpen}"
                  title="บันทึกค่าปัจจุบันเป็นทางลัด"
                >
                  ${iconSvg('icon-star', 'icon-sm')}
                  <span class="fav-save-full">บันทึกทางลัด</span>
                  <span class="fav-save-short">ทางลัด</span>
                </button>
              </div>
              ${
                isFuturePlanMode
                  ? `<p class="future-plan-helper">ยังไม่นับเข้าจำนวนครั้งหรือหารค่าสมาชิกจนกว่าจะกดเช็คอินจริง</p>`
                  : ''
              }

              ${
                state.saveFavOpen
                  ? `
                <div class="fav-save-inline" id="fav-save-drawer">
                  <label class="field-label" for="qc-fav-label">ตั้งชื่อทางลัดเช็กอิน</label>
                  <input
                    id="qc-fav-label"
                    type="text"
                    maxlength="80"
                    class="input"
                    placeholder="เช่น เวท · สาขาพระราม 9 · 1 ชม."
                    value="${escapeHtml(state.saveFavLabel)}"
                  />
                  <div class="row-inline" style="justify-content: flex-end;">
                    <button type="button" class="btn btn-ghost btn-sm" id="btn-cancel-save-fav" style="min-height: 40px;">ยกเลิก</button>
                    <button type="button" class="btn btn-primary btn-sm" id="btn-confirm-save-fav" style="min-height: 40px;" ${state.savingFavorite ? 'disabled' : ''}>
                      ${state.savingFavorite ? '<span class="spinner" aria-hidden="true"></span>' : ''}
                      <span>บันทึกทางลัด</span>
                    </button>
                  </div>
                </div>
              `
                  : ''
              }
            </form>
          </section>

          ${renderWeeklyConsistencyCard(summary, membership, scheduledPlans)}
          ${renderMiniPreviewCard(summary)}
        </div>
      </div>
    `;

    bindEvents();
  }

  function syncFormInputs() {
    const form = container.querySelector('#quick-checkin-form');
    const dateEl = container.querySelector('#qc-date');
    if (dateEl && dateEl.value) state.checkin_date = dateEl.value;
    if (!form) return;
    const planTimeEl = form.querySelector('#qc-plan-time');
    if (planTimeEl && planTimeEl.value) state.plan_time = planTimeEl.value.slice(0, 5);
    const durEl = form.querySelector('[name="duration_minutes"]');
    if (durEl) state.duration_minutes = durEl.value;
    const locEl = form.querySelector('[name="location_name"]');
    if (locEl) state.location_name = locEl.value;
    const tagsEl = form.querySelector('[name="tags_raw"]');
    if (tagsEl) state.tags_raw = tagsEl.value;
    const noteEl = form.querySelector('[name="note"]');
    if (noteEl) state.note = noteEl.value;
    const favLabelEl = form.querySelector('#qc-fav-label');
    if (favLabelEl) state.saveFavLabel = favLabelEl.value;
  }

  async function saveCurrentAsFavorite() {
    syncFormInputs();
    const label = state.saveFavLabel.trim();
    if (!label) {
      showToast('กรุณาตั้งชื่อทางลัดก่อนบันทึก', 'error');
      return;
    }
    const existingFavs = Array.isArray(membership?.favorites) ? membership.favorites : [];
    if (existingFavs.length >= 30) {
      showToast('บันทึกทางลัดได้สูงสุด 30 รายการ กรุณาลบรายการที่ไม่ใช้ก่อน', 'error');
      return;
    }

    const durationVal = state.duration_minutes ? Number(state.duration_minutes) : null;
    if (
      durationVal !== null &&
      (!Number.isFinite(durationVal) || durationVal <= 0 || durationVal > 1440)
    ) {
      showToast('ระยะเวลาต้องอยู่ระหว่าง 1 ถึง 1,440 นาที', 'error');
      return;
    }

    const selectedMember = getSelectedMember();
    const newFav = {
      id: generateUUID(),
      label: label.slice(0, 80),
      venue_type: state.venue_type,
      membership_id: state.venue_type === 'gym' ? selectedMember?.id || null : null,
      category: state.category,
      location_name: state.location_name.trim() || null,
      duration_minutes: durationVal ? Math.round(durationVal) : null,
      workout_tags: parseTagsInput(state.tags_raw),
      note: state.note.trim().slice(0, 500) || null,
    };

    state.savingFavorite = true;
    draw();
    try {
      await api.membership.update(
        buildMembershipUpdatePayload(membership, {
          favorites: [...existingFavs, newFav],
        })
      );
      state.saveFavOpen = false;
      state.savingFavorite = false;
      state.activeFavoriteId = newFav.id;
      showToast('บันทึกทางลัดเรียบร้อย!', 'success');
      await onRefresh();
    } catch (err) {
      showToast(err?.message || 'ไม่สามารถบันทึกทางลัดได้', 'error');
      state.savingFavorite = false;
      draw();
    }
  }

  function bindEvents() {
    bindScheduledReminderHandlers();

    container.querySelectorAll('[data-goto-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        onNavigate(btn.getAttribute('data-goto-tab'));
      });
    });

    container.querySelectorAll('[data-goto-add-member]').forEach((btn) => {
      btn.addEventListener('click', () => {
        onNavigate('stats', { openAddMember: true });
      });
    });

    // Hero Member Switcher pills
    container.querySelectorAll('[data-hero-member-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        syncFormInputs();
        const nextId = btn.getAttribute('data-hero-member-id');
        if (!nextId || nextId === state.selectedHeroMembershipId) return;
        state.selectedHeroMembershipId = nextId;
        state.heroFade = true;
        saveUiPrefs({ lastHeroMembershipId: nextId });
        if (activeMemberships.some((m) => m.id === nextId)) {
          state.membership_id = nextId;
          saveUiPrefs({ lastMembershipId: nextId });
        }
        draw();
      });
    });

    container.querySelectorAll('[data-dismiss-alert]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.dismissedAlerts.add(btn.getAttribute('data-dismiss-alert'));
        draw();
      });
    });

    container.querySelector('#btn-disable-rest-home')?.addEventListener('click', async () => {
      if (!membership) return;
      state.restUpdating = true;
      draw();
      try {
        await api.membership.update(
          buildMembershipUpdatePayload(membership, { rest_mode_until: null })
        );
        showToast('ปิดโหมดพักผ่อนเรียบร้อยแล้ว พร้อมกลับมาลุยกันต่อ!', 'success');
        await onRefresh();
      } catch (err) {
        showToast(err?.message || 'ไม่สามารถปิดโหมดพักผ่อนได้', 'error');
        state.restUpdating = false;
        draw();
      }
    });

    // Favorites: Manage button
    container.querySelector('#btn-manage-favorites')?.addEventListener('click', () => {
      openManageFavoritesModal();
    });

    // Favorites: Left body Prefill
    container.querySelectorAll('[data-fav-fill]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const favId = btn.getAttribute('data-fav-fill');
        const fav = (membership?.favorites || []).find((f) => f.id === favId);
        if (!fav) return;

        state.venue_type = fav.venue_type || 'gym';
        if (state.venue_type === 'gym') {
          const validMember =
            activeMemberships.find((m) => m.id === fav.membership_id) ||
            activeMemberships[0] ||
            null;
          state.membership_id = validMember?.id || null;
          if (validMember) {
            state.selectedHeroMembershipId = validMember.id;
            saveUiPrefs({ lastMembershipId: validMember.id, lastHeroMembershipId: validMember.id });
          }
        }
        state.category = fav.category || 'weight_training';
        state.location_name = fav.location_name || '';
        state.latitude = null;
        state.longitude = null;
        state.pinAddress = null;
        state.duration_minutes =
          fav.duration_minutes !== null && fav.duration_minutes !== undefined
            ? String(fav.duration_minutes)
            : '';
        state.tags_raw = Array.isArray(fav.workout_tags) ? fav.workout_tags.join(', ') : '';
        state.note = fav.note || '';
        state.activeFavoriteId = fav.id;
        state.prefillFlash = true;
        saveUiPrefs({ lastVenue: state.venue_type });
        announce(`เติมข้อมูลจากทางลัด ${fav.label} แล้ว`);
        draw();
      });
    });

    // Favorites: Right Quick-Bolt 1-Tap Instant Check-In
    container.querySelectorAll('[data-fav-bolt]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (state.instantFavId !== null || state.submitting) return;
        const favId = btn.getAttribute('data-fav-bolt');
        const fav = (membership?.favorites || []).find((f) => f.id === favId);
        if (!fav) return;

        const isFavGym = fav.venue_type === 'gym';
        const validMemberId = isFavGym
          ? allMemberships.find((m) => m.id === fav.membership_id)?.id ||
            activeMemberships[0]?.id ||
            null
          : null;

        state.instantFavId = fav.id;
        draw();
        try {
          await api.checkins.create({
            client_uuid: generateUUID(),
            checkin_date: getTodayISO(user?.timezone),
            venue_type: fav.venue_type || 'gym',
            membership_id: isFavGym ? validMemberId : null,
            category: fav.category || 'weight_training',
            location_name: fav.location_name || null,
            duration_minutes: fav.duration_minutes || null,
            workout_tags: Array.isArray(fav.workout_tags) ? fav.workout_tags : [],
            note: fav.note || null,
          });
          showToast(`⚡ เช็กอิน '${fav.label}' เรียบร้อย!`, 'success');
          await onRefresh();
        } catch (err) {
          showToast(err?.message || 'ไม่สามารถเช็กอินด่วนได้', 'error');
          state.instantFavId = null;
          draw();
        }
      });
    });

    // Venue Segmented Control
    container.querySelectorAll('[data-select-venue]').forEach((btn) => {
      btn.addEventListener('click', () => {
        syncFormInputs();
        const nextVenue = btn.getAttribute('data-select-venue');
        state.venue_type = nextVenue;
        state.activeFavoriteId = null;
        const p = loadUiPrefs();
        state.category =
          nextVenue === 'gym'
            ? p.lastGymCat || getSelectedMember()?.default_category || 'weight_training'
            : p.lastNonGymCat || 'running';
        saveUiPrefs({ lastVenue: nextVenue });
        draw();
      });
    });

    // Quick Check-In Member Selector Pills
    container.querySelectorAll('[data-select-member]').forEach((btn) => {
      btn.addEventListener('click', () => {
        syncFormInputs();
        const nextId = btn.getAttribute('data-select-member');
        const nextMember = activeMemberships.find((m) => m.id === nextId);
        if (!nextMember) return;
        state.membership_id = nextMember.id;
        state.selectedHeroMembershipId = nextMember.id;
        state.activeFavoriteId = null;
        if (nextMember.default_category && CATEGORY_MAP[nextMember.default_category]) {
          state.category = nextMember.default_category;
          saveUiPrefs({ lastGymCat: nextMember.default_category });
        }
        saveUiPrefs({
          lastMembershipId: nextMember.id,
          lastHeroMembershipId: nextMember.id,
        });
        draw();
      });
    });

    // Category Chips
    container.querySelectorAll('[data-select-category]').forEach((btn) => {
      btn.addEventListener('click', () => {
        syncFormInputs();
        const cat = btn.getAttribute('data-select-category');
        state.category = cat;
        state.activeFavoriteId = null;
        if (state.venue_type === 'gym') {
          saveUiPrefs({ lastGymCat: cat });
        } else {
          saveUiPrefs({ lastNonGymCat: cat });
        }
        draw();
      });
    });

    // Duration Preset Buttons (toggle on/off, sync with custom input)
    const syncDurationPresetsDom = () => {
      const currentVal = String(state.duration_minutes || '').trim();
      container.querySelectorAll('[data-quick-duration]').forEach((b) => {
        const isMatch = currentVal === b.getAttribute('data-quick-duration');
        b.setAttribute('aria-pressed', String(isMatch));
      });
      const clearBtn = container.querySelector('#qc-duration-clear');
      if (clearBtn) clearBtn.hidden = !currentVal;
    };

    container.querySelectorAll('[data-quick-duration]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mins = btn.getAttribute('data-quick-duration') || '';
        const current = String(state.duration_minutes || '').trim();
        state.duration_minutes = current === mins ? '' : mins;
        const durInput = container.querySelector('#qc-duration');
        if (durInput) durInput.value = state.duration_minutes;
        syncDurationPresetsDom();
      });
    });

    container.querySelector('#qc-duration')?.addEventListener('input', (e) => {
      state.duration_minutes = e.target.value;
      syncDurationPresetsDom();
    });

    container.querySelector('#qc-duration-clear')?.addEventListener('click', () => {
      state.duration_minutes = '';
      const durInput = container.querySelector('#qc-duration');
      if (durInput) {
        durInput.value = '';
        durInput.focus();
      }
      syncDurationPresetsDom();
    });

    // Location input + clear + pin modal + contextual chips
    container.querySelector('#qc-location')?.addEventListener('input', (e) => {
      state.location_name = e.target.value;
      updateLocationChipsDom();
    });

    container.querySelector('#qc-location-clear')?.addEventListener('click', () => {
      state.location_name = '';
      state.latitude = null;
      state.longitude = null;
      state.pinAddress = null;
      const locInput = container.querySelector('#qc-location');
      if (locInput) {
        locInput.value = '';
        locInput.focus();
      }
      updateLocationChipsDom();
    });

    container.querySelector('#btn-qc-pin-location')?.addEventListener('click', () => {
      syncFormInputs();
      const trimmedName = state.location_name.trim();
      const existingCoords = getEffectivePinCoords();
      const savedPin = findLocationPin(membership?.location_pins, trimmedName);

      openLocationPinModal({
        title: trimmedName ? `ปักหมุด — ${trimmedName}` : 'ปักหมุดสถานที่เช็กอิน',
        initialName: trimmedName || savedPin?.name || '',
        initialLat: existingCoords?.latitude ?? null,
        initialLng: existingCoords?.longitude ?? null,
        initialAddress: existingCoords?.address || savedPin?.address || null,
        allowDelete: false,
        showSavePinCheckbox: true,
        defaultSavePin: true,
        onSave: async ({ name, latitude, longitude, address, savePin }) => {
          state.location_name = name;
          state.latitude = latitude;
          state.longitude = longitude;
          state.pinAddress = address || null;

          if (savePin && name) {
            const currentPins = Array.isArray(membership?.location_pins)
              ? membership.location_pins
              : [];
            const nextPins = upsertLocationPin(
              currentPins,
              { name, latitude, longitude, address },
              savedPin?.name || null
            );
            const updatedMembership = await api.membership.update(
              buildMembershipUpdatePayload(membership, { location_pins: nextPins })
            );
            if (membership && Array.isArray(updatedMembership?.location_pins)) {
              membership.location_pins = updatedMembership.location_pins;
            } else if (membership) {
              membership.location_pins = nextPins;
            }
            if (typeof onBackgroundSync === 'function') {
              onBackgroundSync();
            }
            showToast(`บันทึกพิกัด '${name}' และแนบกับการเช็กอินแล้ว`, 'success');
          } else {
            showToast(`แนบพิกัด '${name}' กับการเช็กอินนี้แล้ว`, 'success');
          }

          draw();
        },
      });
    });

    syncPinButtonDom();
    bindLocationChipHandlers();

    // Collapsible Details Accordion
    container.querySelector('#toggle-checkin-details')?.addEventListener('click', () => {
      syncFormInputs();
      state.detailsOpen = !state.detailsOpen;
      draw();
    });

    // Compact Date Picker in Quick Check-In Header (Auto-Future-Plan Mode trigger)
    container.querySelector('#qc-date')?.addEventListener('change', (e) => {
      syncFormInputs();
      const nextDate = e.target.value;
      if (nextDate) {
        state.checkin_date = nextDate;
        const todayIso = getTodayISO(user?.timezone);
        if (nextDate > todayIso && state.completingPlanId) {
          state.completingPlanId = null;
          state.completingPlan = null;
        }
        draw();
      }
    });

    container.querySelector('#btn-reset-to-today')?.addEventListener('click', () => {
      syncFormInputs();
      state.checkin_date = getTodayISO(user?.timezone);
      draw();
    });

    container.querySelector('#qc-plan-time')?.addEventListener('change', (e) => {
      if (e.target.value) {
        state.plan_time = e.target.value.slice(0, 5);
      }
    });

    container.querySelectorAll('[data-select-reminder-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        syncFormInputs();
        state.reminder_mode = btn.getAttribute('data-select-reminder-mode') || 'both';
        draw();
      });
    });

    container.querySelector('#btn-cancel-completing-plan')?.addEventListener('click', () => {
      state.completingPlanId = null;
      state.completingPlan = null;
      state.checkin_date = getTodayISO(user?.timezone);
      draw();
    });

    // Save Favorite Inline Drawer
    container.querySelector('#btn-toggle-save-fav')?.addEventListener('click', () => {
      syncFormInputs();
      state.saveFavOpen = !state.saveFavOpen;
      if (state.saveFavOpen) {
        state.saveFavLabel = buildAutoFavoriteLabel({
          venue_type: state.venue_type,
          category: state.category,
          location_name: state.location_name,
          duration_minutes: state.duration_minutes,
          memberName: getSelectedMember()?.name,
        });
      }
      draw();
      if (state.saveFavOpen) {
        const labelInput = container.querySelector('#qc-fav-label');
        if (labelInput instanceof HTMLInputElement) {
          labelInput.focus();
          labelInput.select();
        }
      }
    });

    container.querySelector('#btn-cancel-save-fav')?.addEventListener('click', () => {
      state.saveFavOpen = false;
      draw();
    });

    container.querySelector('#btn-confirm-save-fav')?.addEventListener('click', () => {
      saveCurrentAsFavorite();
    });

    container.querySelector('#qc-fav-label')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        saveCurrentAsFavorite();
      }
    });

    // Heatmap hover/click tooltip inside preview card
    const tipOutput = container.querySelector('[data-heatmap-tip-output]');
    if (tipOutput) {
      container.querySelectorAll('[data-heat-tip]').forEach((cell) => {
        const show = () => {
          tipOutput.textContent = cell.getAttribute('data-heat-tip') || '';
        };
        cell.addEventListener('mouseenter', show);
        cell.addEventListener('focus', show);
        cell.addEventListener('click', show);
      });
    }

    // Quick Check-In / Future Plan / Completing Plan Submit
    container.querySelector('#quick-checkin-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      syncFormInputs();

      const durationVal = state.duration_minutes ? Number(state.duration_minutes) : null;
      if (
        durationVal !== null &&
        (!Number.isFinite(durationVal) || durationVal <= 0 || durationVal > 1440)
      ) {
        showToast('ระยะเวลาต้องอยู่ระหว่าง 1 ถึง 1,440 นาที', 'error');
        return;
      }

      const todayIso = getTodayISO(user?.timezone);
      const selectedDate = state.checkin_date || todayIso;
      const selectedMember = getSelectedMember();
      const isFuturePlanMode = !state.completingPlanId && selectedDate > todayIso;

      if (isFuturePlanMode) {
        const cleanTime = String(state.plan_time || '18:00').slice(0, 5);
        if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(cleanTime)) {
          showToast('กรุณาระบุเวลาในรูปแบบ HH:MM (เช่น 18:00)', 'error');
          return;
        }

        const planPayload = {
          plan_date: selectedDate,
          plan_time: cleanTime,
          venue_type: state.venue_type,
          membership_id: state.venue_type === 'gym' ? selectedMember?.id || null : null,
          category: state.category,
          location_name: state.location_name.trim() || null,
          duration_minutes: durationVal ? Math.round(durationVal) : null,
          workout_tags: parseTagsInput(state.tags_raw),
          note: state.note.trim() || null,
          reminder_mode: state.reminder_mode || 'both',
        };

        state.submitting = true;
        draw();

        try {
          const created = await api.plans.create(planPayload);
          const catLabel = CATEGORY_MAP[planPayload.category]?.label || planPayload.category;
          showToast(
            `📅 บันทึกแผนล่วงหน้า (${catLabel} · ${formatThaiDate(selectedDate, { includeWeekday: false })} ${cleanTime}) เรียบร้อย!`,
            'success',
            6500,
            created?.id
              ? {
                  actionLabel: '📅 ดาวน์โหลด .ics',
                  onAction: async () => {
                    try {
                      await api.calendar.downloadScheduledPlanIcs(
                        created.id,
                        `mygym-plan-${created.plan_date || selectedDate}.ics`
                      );
                    } catch (icsErr) {
                      showToast(icsErr?.message || 'ไม่สามารถดาวน์โหลดไฟล์ .ics ได้', 'error');
                    }
                  },
                }
              : null
          );
          state.checkin_date = todayIso;
          state.location_name = '';
          state.duration_minutes = '';
          state.tags_raw = '';
          state.note = '';
          state.detailsOpen = false;
          state.activeFavoriteId = null;
          await onRefresh();
        } catch (err) {
          showToast(err?.message || 'ไม่สามารถบันทึกแผนล่วงหน้าได้', 'error');
          state.submitting = false;
          draw();
        }
        return;
      }

      const effectiveCoords = getEffectivePinCoords();
      const payload = {
        client_uuid: generateUUID(),
        checkin_date: selectedDate,
        venue_type: state.venue_type,
        membership_id: state.venue_type === 'gym' ? selectedMember?.id || null : null,
        category: state.category,
        location_name: state.location_name.trim() || null,
        workout_tags: parseTagsInput(state.tags_raw),
        duration_minutes: durationVal ? Math.round(durationVal) : null,
        note: state.note.trim() || null,
      };
      if (!state.completingPlanId && effectiveCoords) {
        payload.latitude = effectiveCoords.latitude;
        payload.longitude = effectiveCoords.longitude;
      }

      state.submitting = true;
      draw();

      try {
        if (state.completingPlanId) {
          await api.plans.checkin(state.completingPlanId, payload);
          const catLabel = CATEGORY_MAP[payload.category]?.label || payload.category;
          showToast(
            payload.venue_type === 'gym'
              ? `เช็คอินตามแผน (${catLabel}) เรียบร้อย! ต้นทุนต่อครั้งลดลงแล้ว`
              : `เช็คอินตามแผน (${catLabel}) นอกยิมเรียบร้อย!`,
            'success'
          );
          state.completingPlanId = null;
          state.completingPlan = null;
        } else {
          await api.checkins.create(payload);
          const catLabel = CATEGORY_MAP[payload.category]?.label || payload.category;
          showToast(
            payload.venue_type === 'gym'
              ? `เช็กอินสมาชิกยิม (${catLabel}) เรียบร้อย! ต้นทุนต่อครั้งลดลงแล้ว`
              : `บันทึก${catLabel} นอกยิมเรียบร้อย!`,
            'success'
          );
        }
        state.checkin_date = todayIso;
        state.location_name = '';
        state.latitude = null;
        state.longitude = null;
        state.pinAddress = null;
        state.duration_minutes = '';
        state.tags_raw = '';
        state.note = '';
        state.detailsOpen = false;
        state.activeFavoriteId = null;
        await onRefresh();
      } catch (err) {
        showToast(err?.message || 'ไม่สามารถบันทึกการเช็กอินได้', 'error');
        state.submitting = false;
        draw();
      }
    });
  }

  activeHomeReminderListener = () => {
    if (!container.isConnected) return;
    if (typeof ctx.getActiveTab === 'function' && ctx.getActiveTab() !== 'home') return;
    refreshReminderRegionInPlace();
  };
  window.addEventListener('mygym:reminders-updated', activeHomeReminderListener);

  draw();
}

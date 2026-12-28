/**
 * Home Dashboard View (หน้าหลัก) — Standalone Offline-First v2 Edition
 * - Smart Alerts & Rest Mode Banner
 * - Multi-Membership ROI Hero Card with horizontal Member Switcher pills
 * - Quick Check-In Card v2:
 *   - Dual-Action Favorites Strip (prefill + 1-tap instant bolt + save + manage modal)
 *   - Venue Switcher + Member Selector
 *   - 7 Category Chips
 *   - 4-Preset Duration Strip (30 นาที / 1 ชม. / 2 ชม. / 3 ชม.) + synced compact custom minutes input
 *   - Visible Branch / Location Input + Contextual Saved Chips + Inline Quick-Save
 *   - Collapsible Extra Details (Date / Tags / Note)
 * - Overall Weekly Goal Ring + Mon-Sun Dots + Weekly Streak Card
 * - Mini Activity Heatmap & Top Category Preview Card
 */

import { renderHeatmapHtml, renderWeeklyRingSvg } from '../charts.js';
import {
  CATEGORIES,
  CATEGORY_MAP,
  DURATION_PRESET_OPTIONS,
  DURATION_PRESETS,
  PREFS_STORAGE_KEY,
  REMINDER_MODES,
  VENUES,
  WEEKDAYS,
} from '../constants.js';
import { localEngine } from '../local-engine.js';
import { openLocationPinModal } from '../map.js';
import { evaluateScheduledPlanReminders } from '../notifications.js';
import {
  addDaysISO,
  announce,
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

function renderRoiHeroCard(activeRois, selectedHeroId, heroAnimKey) {
  if (!activeRois || activeRois.length === 0) {
    return `
      <section class="card non-member-hero col-span-7" aria-labelledby="non-member-heading">
        <div>
          <span class="token-pill" data-venue="non_gym">
            ${iconSvg('icon-venue-non_gym', 'icon-sm')}
            <span>โหมดออกกำลังกายทั่วไป (ยังไม่มีสมาชิกยิมที่ใช้งานอยู่)</span>
          </span>
          <h2 id="non-member-heading" class="card-title" style="margin-top: 10px;">
            ติดตามความคุ้มค่าสมาชิกยิมได้ทุกที่ ทุกสัญญา
          </h2>
          <p class="card-subtitle" style="margin-top: 4px; max-width: 480px;">
            เพิ่มสมาชิกฟิตเนส คลับปีนผา หรือสระว่ายน้ำได้หลายใบพร้อมกัน เพื่อคำนวณต้นทุนเฉลี่ยต่อครั้ง (ROI) แยกแต่ละใบอย่างแม่นยำ
          </p>
        </div>
        <button type="button" class="btn btn-teal-outline" data-goto-add-member="true">
          ${iconSvg('icon-plus', 'icon-sm')}
          <span>เพิ่มสมาชิกยิม</span>
        </button>
      </section>
    `;
  }

  const roi = activeRois.find((r) => r.membership_id === selectedHeroId) || activeRois[0];
  const currency = roi.currency || 'THB';
  const hasVisits = roi.gym_visits_in_period > 0 && roi.current_cost_per_visit !== null;
  const targetVisits = roi.target_visits_needed;
  const progressPct =
    roi.visit_progress_pct !== null && roi.visit_progress_pct !== undefined
      ? Math.min(100, Math.max(0, Number(roi.visit_progress_pct)))
      : Math.min(100, Math.max(0, Number(roi.time_progress_pct || 0)));

  let deltaText = '';
  if (!hasVisits) {
    deltaText = `เช็กอินครั้งแรกวันนี้ ต้นทุนจะเริ่มต้นที่ ${formatCurrency(roi.next_visit_cost_per_visit, currency, 0)}/ครั้ง`;
  } else if (roi.savings_on_next_visit && roi.savings_on_next_visit > 0) {
    deltaText = `ไปวันนี้ลดอีก ${formatCurrency(roi.savings_on_next_visit, currency, 0)} → เหลือ ${formatCurrency(roi.next_visit_cost_per_visit, currency, 0)}/ครั้ง`;
  } else {
    deltaText = `ไปยิมครั้งถัดไป เหลือ ${formatCurrency(roi.next_visit_cost_per_visit, currency, 0)}/ครั้ง`;
  }

  const targetOnTrack =
    roi.target_cost_per_visit &&
    roi.projected_cost_per_visit &&
    roi.projected_cost_per_visit <= roi.target_cost_per_visit;

  const switcherHtml =
    activeRois.length > 1
      ? `
      <div class="h-scroll-strip member-switcher-strip" role="tablist" aria-label="สลับดูความคุ้มค่าสมาชิกยิม">
        ${activeRois
          .map((item) => {
            const isSelected = item.membership_id === roi.membership_id;
            return `
              <button
                type="button"
                role="tab"
                aria-selected="${isSelected}"
                class="member-switch-pill ${isSelected ? 'is-active' : ''}"
                data-hero-member="${escapeHtml(item.membership_id)}"
              >
                <span>${escapeHtml(item.name)}</span>
              </button>
            `;
          })
          .join('')}
      </div>
    `
      : '';

  return `
    <section class="card card-hero col-span-7" aria-labelledby="roi-hero-heading">
      ${switcherHtml}

      <div class="${heroAnimKey > 0 ? 'roi-body-fade' : ''}">
        <div class="card-header" style="margin-bottom: var(--space-3);">
          <div class="roi-top-meta">
            <span class="token-pill" data-venue="gym">
              ${iconSvg('icon-venue-gym', 'icon-sm')}
              <span>${escapeHtml(roi.name || 'สมาชิกยิม')}</span>
            </span>
            <span class="roi-days-pill tabular-nums">เหลือ ${formatNumber(roi.days_remaining)} วัน</span>
          </div>
          <button type="button" class="btn btn-ghost btn-sm" data-goto-tab="stats">จัดการ</button>
        </div>

        <p id="roi-hero-heading" class="roi-label">ต้นทุนเฉลี่ยต่อครั้ง (Gym Membership ROI)</p>
        <div class="roi-figure-row">
          ${
            hasVisits
              ? `
            <span class="roi-hero-figure tabular-nums">${escapeHtml(formatCurrency(roi.current_cost_per_visit, currency, 0))}</span>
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
              เข้ายิมแล้ว <strong>${formatNumber(roi.gym_visits_in_period)}</strong>${
                targetVisits ? ` / ${formatNumber(targetVisits)} ครั้ง (ตามเป้า)` : ' ครั้งในรอบสัญญา'
              }
            </span>
            <strong>${Math.round(progressPct)}%</strong>
          </div>
        </div>

        <div class="roi-stats-grid">
          <div class="roi-stat-item">
            <div class="roi-stat-label">คาดการณ์สิ้นสัญญา</div>
            <div class="roi-stat-value tabular-nums">
              ${
                roi.projected_cost_per_visit !== null
                  ? `${escapeHtml(formatCurrency(roi.projected_cost_per_visit, currency, 0))}/ครั้ง`
                  : '—'
              }
            </div>
            <div class="roi-stat-sub tabular-nums">
              ${
                roi.projected_annual_visits !== null
                  ? `~${formatNumber(roi.projected_annual_visits, 0)} ครั้ง/สัญญา`
                  : 'รอข้อมูลเพิ่มเติม'
              }
            </div>
          </div>

          <div class="roi-stat-item">
            <div class="roi-stat-label">เป้าหมายต่อครั้ง</div>
            <div class="roi-stat-value tabular-nums ${targetOnTrack ? 'text-success' : ''}">
              ${
                roi.target_cost_per_visit
                  ? escapeHtml(formatCurrency(roi.target_cost_per_visit, currency, 0))
                  : 'ยังไม่ตั้งเป้า'
              }
            </div>
            <div class="roi-stat-sub tabular-nums">
              ${
                roi.required_weekly_gym_pace !== null
                  ? `ต้องไป ${formatNumber(roi.required_weekly_gym_pace, 1)} ครั้ง/สัปดาห์`
                  : `ค่าสมาชิก ${escapeHtml(formatCurrency(roi.total_cost, currency, 0))}`
              }
            </div>
          </div>

          <div class="roi-stat-item">
            <div class="roi-stat-label">ระยะเวลาสัญญา</div>
            <div class="roi-stat-value tabular-nums">${Math.round(roi.time_progress_pct || 0)}%</div>
            <div class="roi-stat-sub tabular-nums">ผ่านมา ${formatNumber(roi.days_elapsed)}/${formatNumber(roi.days_total)} วัน</div>
          </div>
        </div>
      </div>
    </section>
  `;
}

function renderWeeklyConsistencyCard(summary, membership) {
  const overall = summary.overall_stats;
  const asOf = summary.as_of_date;
  const weekStart = getWeekStartMondayISO(asOf);

  const heatmapByDate = new Map((summary.heatmap || []).map((d) => [d.date, d]));
  const plannedWeekdays = new Set((membership?.planned_sessions || []).map((s) => s.weekday));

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
    else if (isFuture && plannedWeekdays.has(wd.index)) cls = 'is-planned';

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
    .sort((a, b) => b.total_count - a.total_count)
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

let homeLastCreatedPlan = null;

function renderHomeDuePlansCard(duePlans) {
  if (!duePlans || duePlans.length === 0) return '';

  return `
    <section class="card due-plans-card" aria-labelledby="due-plans-heading">
      <div class="card-header" style="margin-bottom: var(--space-3);">
        <div>
          <h2 id="due-plans-heading" class="card-title">📌 แผนออกกำลังกายพร้อมเช็คอิน</h2>
          <p class="card-subtitle">กดยืนยันเช็คอินตามแผนเพื่อบันทึกสถิติและนับเข้าความคุ้มค่าสมาชิกยิมทันที</p>
        </div>
        <span class="token-pill tabular-nums" style="background: var(--status-info-bg); color: var(--status-info-fg); border-color: var(--status-info-border);">
          ${formatNumber(duePlans.length)} รายการ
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
            let urgencyHtml = '';
            if (plan.urgency === 'due_now') {
              urgencyHtml = `<span class="plan-urgency-badge is-due-now">🔔 ถึงเวลาแล้ว</span>`;
            } else if (plan.urgency === 'today_upcoming') {
              urgencyHtml = `<span class="plan-urgency-badge is-today-upcoming tabular-nums">📅 วันนี้ ${escapeHtml(plan.plan_time)}</span>`;
            } else {
              urgencyHtml = `<span class="plan-urgency-badge is-overdue">⏳ ค้างจาก ${escapeHtml(formatThaiDate(plan.plan_date, { includeWeekday: false }))}</span>`;
            }

            const metaParts = [
              `${plan.plan_time} น.`,
              plan.location_name,
              plan.duration_minutes ? formatDurationShort(plan.duration_minutes) : null,
            ].filter(Boolean);

            const checkinBtnLabel =
              plan.urgency === 'overdue' ? '✓ เช็คอินย้อนหลัง' : '✓ เช็คอินตามแผน';

            return `
              <article class="due-plan-item" data-due-plan-id="${escapeHtml(plan.id)}">
                <div class="due-plan-top">
                  <div class="due-plan-badges">
                    ${urgencyHtml}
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
                </div>

                <div class="due-plan-meta tabular-nums">
                  ${escapeHtml(metaParts.join(' • '))}
                </div>
                ${plan.note ? `<p class="due-plan-note">${escapeHtml(plan.note)}</p>` : ''}

                <div class="due-plan-actions">
                  <button type="button" class="btn btn-primary btn-sm" data-plan-checkin="${escapeHtml(plan.id)}">
                    ${escapeHtml(checkinBtnLabel)}
                  </button>
                  <button type="button" class="btn btn-secondary btn-sm" data-plan-edit-before="${escapeHtml(plan.id)}">
                    แก้ไขก่อนเช็คอิน
                  </button>
                  <button type="button" class="btn btn-ghost btn-sm" data-plan-reschedule="${escapeHtml(plan.id)}">
                    เลื่อนวัน
                  </button>
                  <button type="button" class="btn btn-ghost btn-sm" style="color: var(--ink-muted);" data-plan-skip="${escapeHtml(plan.id)}">
                    ข้าม
                  </button>
                </div>
              </article>
            `;
          })
          .join('')}
      </div>
    </section>
  `;
}

export function renderHomeView(container, ctx) {
  const { summary, membership, profile, scheduledPlans = [], onRefresh, onNavigate } = ctx;
  const prefs = loadUiPrefs();

  const reminders =
    ctx.reminders ||
    evaluateScheduledPlanReminders(scheduledPlans, membership, profile?.timezone);
  const dueAndOverduePlans = reminders?.dueAndOverduePlans || [];
  const nightBeforePlans = reminders?.nightBeforePlans || [];
  const sameDayAlertPlans = reminders?.sameDayAlertPlans || [];

  const allMemberships = ctx.memberships || membership?.memberships || [];
  const activeMemberships = allMemberships.filter((m) => m.is_active);
  const activeRois = (summary.memberships_roi || []).filter((r) => r.is_active);

  const initialHeroId =
    activeRois.find((r) => r.membership_id === prefs.selectedHeroMembershipId)?.membership_id ||
    activeRois[0]?.membership_id ||
    null;

  const initialMemberId =
    activeMemberships.find((m) => m.id === prefs.lastMembershipId)?.id ||
    activeMemberships[0]?.id ||
    null;

  const initialVenue =
    activeMemberships.length === 0 && prefs.lastVenue !== 'gym'
      ? 'non_gym'
      : prefs.lastVenue || (activeMemberships.length > 0 ? 'gym' : 'non_gym');

  const state = {
    selectedHeroMembershipId: initialHeroId,
    heroAnimKey: 0,
    venue_type: initialVenue,
    membership_id: initialVenue === 'gym' ? initialMemberId : null,
    category:
      initialVenue === 'gym'
        ? prefs.lastGymCat || 'weight_training'
        : prefs.lastNonGymCat || 'running',
    detailsOpen: false,
    location_name: '',
    latitude: null,
    longitude: null,
    duration_minutes: '',
    tags_raw: '',
    note: '',
    checkin_date: getTodayISO(profile?.timezone),
    plan_time: '18:00',
    reminder_mode: 'both',
    completingPlanId: null,
    completingPlanLabel: '',
    selectedFavoriteId: null,
    prefillFlash: false,
    boltSubmittingId: null,
    favDrawerOpen: false,
    favLabelDraft: '',
    savingFav: false,
    savingLoc: false,
    submitting: false,
    dismissedAlerts: new Set(),
    restUpdating: false,
  };

  function openReschedulePlanModal(plan) {
    const todayIsoLocal = getTodayISO(profile?.timezone);
    const tomorrowIso = addDaysISO(todayIsoLocal, 1);
    const inTwoDaysIso = addDaysISO(todayIsoLocal, 2);
    const inSevenDaysIso = addDaysISO(todayIsoLocal, 7);
    const catLabel = CATEGORY_MAP[plan.category]?.label || plan.category;

    openModal({
      title: `เลื่อนวันแผน — ${catLabel}`,
      bodyHtml: `
        <form id="home-reschedule-form" class="form-stack">
          <div class="field">
            <span class="field-label">เลื่อนด่วน</span>
            <div class="row-inline" style="flex-wrap: wrap;">
              <button type="button" class="btn btn-secondary btn-sm" data-quick-shift="${escapeHtml(tomorrowIso)}">+1 วัน (พรุ่งนี้)</button>
              <button type="button" class="btn btn-secondary btn-sm" data-quick-shift="${escapeHtml(inTwoDaysIso)}">+2 วัน</button>
              <button type="button" class="btn btn-secondary btn-sm" data-quick-shift="${escapeHtml(inSevenDaysIso)}">+7 วัน</button>
            </div>
          </div>

          <div class="form-grid-2">
            <div class="field">
              <label class="field-label" for="hr-date">วันที่ใหม่</label>
              <input id="hr-date" name="plan_date" type="date" class="input" required value="${escapeHtml(tomorrowIso)}" />
            </div>
            <div class="field">
              <label class="field-label" for="hr-time">เวลา (24 ชม.)</label>
              <input id="hr-time" name="plan_time" type="time" class="input tabular-nums" required value="${escapeHtml(plan.plan_time || '18:00')}" />
            </div>
          </div>

          <div class="modal-footer">
            <button type="button" class="btn btn-secondary" data-modal-cancel>ยกเลิก</button>
            <button type="submit" class="btn btn-primary">บันทึกวันใหม่</button>
          </div>
        </form>
      `,
      onMount(panel) {
        panel.querySelector('[data-modal-cancel]')?.addEventListener('click', closeModal);
        const dateEl = panel.querySelector('#hr-date');
        panel.querySelectorAll('[data-quick-shift]').forEach((btn) => {
          btn.addEventListener('click', () => {
            if (dateEl) dateEl.value = btn.getAttribute('data-quick-shift') || tomorrowIso;
          });
        });

        panel.querySelector('#home-reschedule-form')?.addEventListener('submit', (e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          const nextDate = String(fd.get('plan_date') || '').trim();
          const nextTime = String(fd.get('plan_time') || '').slice(0, 5);
          try {
            localEngine.updateScheduledPlan(plan.id, {
              plan_date: nextDate,
              plan_time: nextTime,
              status: 'planned',
            });
            closeModal();
            showToast(
              `เลื่อนแผนไปวันที่ ${formatThaiDate(nextDate, { includeWeekday: false })} เวลา ${nextTime} น. แล้ว`,
              'success'
            );
            onRefresh();
          } catch (err) {
            showToast(err?.message || 'ไม่สามารถเลื่อนวันแผนได้', 'error');
          }
        });
      },
    });
  }

  function getSelectedMember() {
    if (state.venue_type !== 'gym') return null;
    return (
      activeMemberships.find((m) => m.id === state.membership_id) ||
      activeMemberships[0] ||
      null
    );
  }

  function getContextualSavedLocations() {
    if (state.venue_type === 'gym') {
      const member = getSelectedMember();
      return member ? [...(member.locations || [])] : [];
    }
    return [...(membership?.saved_locations || [])];
  }

  function findSavedPinByName(locName) {
    const clean = String(locName || '').trim().toLowerCase();
    if (!clean) return null;
    const pins = membership?.location_pins || [];
    return pins.find((p) => String(p.name || '').trim().toLowerCase() === clean) || null;
  }

  function getPinIndicatorState() {
    const hasExplicitCoords =
      typeof state.latitude === 'number' &&
      Number.isFinite(state.latitude) &&
      typeof state.longitude === 'number' &&
      Number.isFinite(state.longitude);
    const matchedPin = findSavedPinByName(state.location_name);
    return {
      hasExplicitCoords,
      matchedPin,
      isHighlighted: hasExplicitCoords || Boolean(matchedPin),
      label: hasExplicitCoords ? '📍 GPS แล้ว' : matchedPin ? '📍 ปักแล้ว' : '📍 ปักหมุด',
    };
  }

  function buildDefaultFavoriteLabel() {
    const cat = CATEGORY_MAP[state.category] || CATEGORIES[0];
    const member = getSelectedMember();
    const loc = state.location_name.trim();
    const placePart = loc || (state.venue_type === 'gym' ? member?.name || 'ในยิม' : 'นอกยิม');
    const durPart = state.duration_minutes ? formatDurationShort(state.duration_minutes) : '';
    const parts = [cat.shortLabel, placePart];
    if (durPart) parts.push(durPart);
    return parts.join(' · ').slice(0, 80);
  }

  function renderLocationChipsHtml() {
    const isGym = state.venue_type === 'gym';
    const selectedMember = getSelectedMember();
    const savedLocs = getContextualSavedLocations();
    const trimmed = state.location_name.trim();
    const alreadySaved = savedLocs.some((l) => l.toLowerCase() === trimmed.toLowerCase());
    const canSaveNew = trimmed.length > 0 && !alreadySaved && (!isGym || Boolean(selectedMember));

    if (!canSaveNew && savedLocs.length === 0) {
      return '';
    }

    const saveBtnHtml = canSaveNew
      ? `
        <button
          type="button"
          class="loc-save-btn"
          data-venue="${escapeHtml(state.venue_type)}"
          id="btn-inline-save-loc"
          ${state.savingLoc ? 'disabled' : ''}
        >
          ${iconSvg('icon-plus', 'icon-sm')}
          <span>${
            isGym
              ? `เก็บเข้า ${escapeHtml(selectedMember.name)}`
              : 'บันทึกสถานที่'
          }</span>
        </button>
      `
      : '';

    const chipsHtml = savedLocs
      .map((loc) => {
        const isActive = trimmed.toLowerCase() === loc.toLowerCase();
        return `
          <button
            type="button"
            class="loc-chip ${isActive ? 'is-active' : ''}"
            data-venue="${escapeHtml(state.venue_type)}"
            data-pick-location="${escapeHtml(loc)}"
            aria-pressed="${isActive}"
          >
            ${iconSvg('icon-pin', 'icon-sm')}
            <span>${escapeHtml(loc)}</span>
          </button>
        `;
      })
      .join('');

    return `${saveBtnHtml}${chipsHtml}`;
  }

  function openManageFavoritesModal() {
    const renderModalContent = (panel) => {
      const currentMembership = localEngine.getMembership();
      const favs = currentMembership.favorites || [];
      const memberMap = new Map(localEngine.listMemberships().map((m) => [m.id, m.name]));
      const listHost = panel.querySelector('#fav-manage-list-host');
      if (!listHost) return;

      if (favs.length === 0) {
        listHost.innerHTML = `
          <div class="empty-state" style="padding: var(--space-5) var(--space-3);">
            <p class="empty-state-title">ยังไม่มีทางลัดเช็กอิน</p>
            <p class="empty-state-desc">กดปุ่ม "★ ทางลัด" ที่หน้าหลักเพื่อบันทึกสูตรเช็กอินที่ใช้บ่อยไว้กด 1 คลิก</p>
          </div>
        `;
        return;
      }

      listHost.innerHTML = `
        <div class="fav-manage-list">
          ${favs
            .map((fav) => {
              const cat = CATEGORY_MAP[fav.category] || CATEGORIES[0];
              const mName = fav.membership_id ? memberMap.get(fav.membership_id) : null;
              const metaParts = [
                fav.venue_type === 'gym' ? mName || 'สมาชิกยิม' : 'นอกยิม',
                fav.location_name,
                fav.duration_minutes ? formatDurationShort(fav.duration_minutes) : null,
              ].filter(Boolean);

              return `
                <div class="fav-manage-item" data-fav-manage-row="${escapeHtml(fav.id)}">
                  <div class="fav-manage-main">
                    <div class="row-inline" style="gap: 6px;">
                      <span class="dot-swatch ${fav.venue_type === 'gym' ? 'dot-gym' : 'dot-non-gym'}" aria-hidden="true"></span>
                      <strong class="text-sm" data-fav-label-text>${escapeHtml(fav.label)}</strong>
                      <span class="token-pill" data-category="${escapeHtml(fav.category)}" style="padding: 1px 7px; font-size: 11px;">
                        ${escapeHtml(cat.shortLabel)}
                      </span>
                    </div>
                    <div class="text-xs text-muted" style="margin-top: 3px;">${escapeHtml(metaParts.join(' • '))}</div>
                    <form class="inline-add-row" data-fav-rename-form="${escapeHtml(fav.id)}" style="display: none; margin-top: 8px;">
                      <input type="text" class="input" maxlength="80" required value="${escapeHtml(fav.label)}" aria-label="ชื่อทางลัดใหม่" />
                      <button type="submit" class="btn btn-primary btn-sm">บันทึก</button>
                      <button type="button" class="btn btn-ghost btn-sm" data-cancel-rename>ยกเลิก</button>
                    </form>
                  </div>
                  <div class="fav-manage-actions">
                    <button type="button" class="btn btn-ghost btn-sm" style="min-height: 40px;" data-start-rename="${escapeHtml(fav.id)}">เปลี่ยนชื่อ</button>
                    <button type="button" class="btn btn-ghost btn-sm" style="min-height: 40px; color: var(--status-danger-fg);" data-delete-fav="${escapeHtml(fav.id)}">ลบ</button>
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>
      `;

      listHost.querySelectorAll('[data-start-rename]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.getAttribute('data-start-rename');
          const row = listHost.querySelector(`[data-fav-manage-row="${CSS.escape(id)}"]`);
          const form = row?.querySelector('[data-fav-rename-form]');
          if (form) {
            form.style.display = 'flex';
            const input = form.querySelector('input');
            input?.focus();
            input?.select();
          }
        });
      });

      listHost.querySelectorAll('[data-cancel-rename]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const form = btn.closest('form');
          if (form) form.style.display = 'none';
        });
      });

      listHost.querySelectorAll('[data-fav-rename-form]').forEach((form) => {
        form.addEventListener('submit', (e) => {
          e.preventDefault();
          const id = form.getAttribute('data-fav-rename-form');
          const nextLabel = String(form.querySelector('input')?.value || '').trim();
          if (!nextLabel) {
            showToast('กรุณากรอกชื่อทางลัด', 'error');
            return;
          }
          try {
            localEngine.updateFavorite(id, { label: nextLabel });
            showToast('เปลี่ยนชื่อทางลัดเรียบร้อย', 'success');
            renderModalContent(panel);
            onRefresh();
          } catch (err) {
            showToast(err?.message || 'ไม่สามารถเปลี่ยนชื่อทางลัดได้', 'error');
          }
        });
      });

      listHost.querySelectorAll('[data-delete-fav]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.getAttribute('data-delete-fav');
          try {
            localEngine.deleteFavorite(id);
            if (state.selectedFavoriteId === id) state.selectedFavoriteId = null;
            showToast('ลบทางลัดเรียบร้อยแล้ว', 'success');
            renderModalContent(panel);
            onRefresh();
          } catch (err) {
            showToast(err?.message || 'ไม่สามารถลบทางลัดได้', 'error');
          }
        });
      });
    };

    openModal({
      title: 'จัดการทางลัดเช็กอิน (Favorites)',
      bodyHtml: `
        <div id="fav-manage-list-host"></div>
        <div class="modal-footer">
          <button type="button" class="btn btn-secondary" data-modal-done>ปิด</button>
        </div>
      `,
      onMount(panel) {
        panel.querySelector('[data-modal-done]')?.addEventListener('click', closeModal);
        renderModalContent(panel);
      },
    });
  }

  function draw() {
    const overall = summary.overall_stats;
    const activeAlerts = (summary.smart_alerts || []).filter(
      (a) => !state.dismissedAlerts.has(a.id)
    );
    const activeCat = CATEGORY_MAP[state.category] || CATEGORIES[0];
    const isGym = state.venue_type === 'gym';
    const todayIso = getTodayISO(profile?.timezone);
    const tomorrowIso = addDaysISO(todayIso, 1);
    const isFuturePlanMode = !state.completingPlanId && Boolean(state.checkin_date && state.checkin_date > todayIso);
    const favorites = membership?.favorites || [];
    const selectedMember = getSelectedMember();

    const activeSameDayBanners = sameDayAlertPlans.filter(
      (p) => !state.dismissedAlerts.has(`sd-${p.id}`)
    );
    const activeNightBeforeBanners = nightBeforePlans.filter(
      (p) => !state.dismissedAlerts.has(`nb-${p.id}`)
    );

    const durationNum = state.duration_minutes ? Number(state.duration_minutes) : null;
    const isCustomDuration =
      durationNum !== null &&
      Number.isFinite(durationNum) &&
      durationNum > 0 &&
      !DURATION_PRESETS.includes(durationNum);

    const memberSelectorHtml = !isGym
      ? ''
      : activeMemberships.length > 1
        ? `
          <div>
            <div class="field-label" style="margin-bottom: 6px;">เลือกสมาชิก (Member)</div>
            <div class="h-scroll-strip" role="radiogroup" aria-label="เลือกสมาชิกยิมสำหรับเช็กอิน">
              ${activeMemberships
                .map((m) => {
                  const checked = selectedMember && selectedMember.id === m.id;
                  return `
                    <button
                      type="button"
                      role="radio"
                      aria-checked="${checked}"
                      class="member-select-pill"
                      data-select-member="${escapeHtml(m.id)}"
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
            <div class="member-single-pill">
              ${iconSvg('icon-venue-gym', 'icon-sm')}
              <span>${escapeHtml(activeMemberships[0].name)} • นับ ROI อัตโนมัติ</span>
            </div>
          `
          : `
            <div class="member-empty-inline">
              <span>ยังไม่มีสมาชิกยิมที่ใช้งานอยู่</span>
              <button type="button" class="btn-link-sm" data-goto-add-member="true">เพิ่มสมาชิก →</button>
            </div>
          `;

    container.innerHTML = `
      <div class="page-header">
        <div>
          <h1 class="page-title">สวัสดี, ${escapeHtml(profile?.display_name || 'My Gym Diary')}</h1>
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
          activeSameDayBanners.length > 0
            ? `
          <div class="alerts-stack" aria-label="เตือนแผนออกกำลังกายวันนี้">
            ${activeSameDayBanners
              .map((plan) => {
                const catLabel = CATEGORY_MAP[plan.category]?.label || plan.category;
                const timingText =
                  typeof plan.minutes_until === 'number' && plan.minutes_until > 0
                    ? `อีก ${formatNumber(plan.minutes_until)} นาที`
                    : 'ถึงเวลาแล้ว!';
                const locSuffix = plan.location_name ? ` • ${plan.location_name}` : '';
                return `
                  <div class="alert-banner reminder-banner-sameday" role="status">
                    <div class="alert-body">
                      <p class="alert-title">🔔 เตือนแผนวันนี้ (${escapeHtml(timingText)}): ${escapeHtml(catLabel)} เวลา ${escapeHtml(plan.plan_time)} น.</p>
                      <p class="alert-message">${escapeHtml(VENUES[plan.venue_type]?.shortLabel || plan.venue_type)}${escapeHtml(locSuffix)} — ออกกำลังกายเสร็จแล้วกดเช็คอินตามแผนได้เลย!</p>
                    </div>
                    <div class="alert-actions">
                      <button type="button" class="btn btn-primary btn-sm" data-plan-checkin="${escapeHtml(plan.id)}">✓ เช็คอิน</button>
                      <button type="button" class="alert-dismiss" data-dismiss-alert="sd-${escapeHtml(plan.id)}" aria-label="ปิดการแจ้งเตือนนี้">×</button>
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>
        `
            : ''
        }

        ${
          activeNightBeforeBanners.length > 0
            ? `
          <div class="alerts-stack" aria-label="เตือนแผนออกกำลังกายพรุ่งนี้">
            ${activeNightBeforeBanners
              .map((plan) => {
                const catLabel = CATEGORY_MAP[plan.category]?.label || plan.category;
                const locSuffix = plan.location_name ? ` ที่ ${plan.location_name}` : '';
                return `
                  <div class="alert-banner reminder-banner-night" role="status">
                    <div class="alert-body">
                      <p class="alert-title">🌙 เตือนคืนก่อนหน้า: พรุ่งนี้มีแผน ${escapeHtml(catLabel)} เวลา ${escapeHtml(plan.plan_time)} น.</p>
                      <p class="alert-message">เตรียมชุดและอุปกรณ์ให้พร้อม (${escapeHtml(VENUES[plan.venue_type]?.shortLabel || plan.venue_type)}${escapeHtml(locSuffix)})</p>
                    </div>
                    <div class="alert-actions">
                      <button type="button" class="btn btn-secondary btn-sm" data-plan-ics="${escapeHtml(plan.id)}">📅 .ics</button>
                      <button type="button" class="alert-dismiss" data-dismiss-alert="nb-${escapeHtml(plan.id)}" aria-label="ปิดการแจ้งเตือนนี้">×</button>
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>
        `
            : ''
        }

        ${renderHomeDuePlansCard(dueAndOverduePlans)}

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
          ${renderRoiHeroCard(activeRois, state.selectedHeroMembershipId, state.heroAnimKey)}

          <section class="card col-span-5" aria-labelledby="quick-checkin-heading">
            <div class="card-header" style="margin-bottom: var(--space-3);">
              <div>
                <h2 id="quick-checkin-heading" class="card-title">
                  ${
                    state.completingPlanId
                      ? 'เช็กอินตามแผน (ปรับแก้ได้)'
                      : isFuturePlanMode
                        ? 'ลงแผนออกกำลังกายล่วงหน้า'
                        : 'เช็กอินออกกำลังกาย'
                  }
                </h2>
                <p class="card-subtitle">
                  ${
                    isFuturePlanMode
                      ? 'เลือกวันล่วงหน้าไว้ ระบบจะยังไม่นับเข้า Gym ROI จนกว่าจะเช็กอินจริง'
                      : 'กดเลือกประเภทหรือทางลัดแล้วบันทึกได้ทันที'
                  }
                </p>
              </div>
              <span class="text-xs text-muted">${escapeHtml(formatThaiDate(state.checkin_date, { includeWeekday: false }))}</span>
            </div>

            ${
              state.completingPlanId
                ? `
              <div class="completing-plan-banner" role="status">
                <div class="text-xs">
                  <strong>กำลังเช็คอินจากแผน:</strong> ${escapeHtml(state.completingPlanLabel)}
                </div>
                <button type="button" class="btn btn-ghost btn-sm" id="btn-cancel-completing-plan" style="min-height: 30px;">ยกเลิก</button>
              </div>
            `
                : ''
            }

            ${
              homeLastCreatedPlan
                ? `
              <div class="post-plan-ics-banner" role="status">
                <div class="text-xs">
                  <strong>บันทึกแผน ${escapeHtml(formatThaiDate(homeLastCreatedPlan.plan_date, { includeWeekday: false }))} (${escapeHtml(homeLastCreatedPlan.plan_time)} น.) แล้ว!</strong>
                  <div class="text-muted">เพิ่มลง Apple Calendar เพื่อรับแจ้งเตือนบน iPhone/Mac</div>
                </div>
                <div class="row-inline" style="gap: 4px; flex-shrink: 0;">
                  <button type="button" class="btn btn-teal-outline btn-sm" id="btn-recent-plan-ics">📅 ดาวน์โหลด .ics</button>
                  <button type="button" class="alert-dismiss" id="btn-dismiss-recent-plan" aria-label="ปิดแถบนี้">×</button>
                </div>
              </div>
            `
                : ''
            }

            <!-- Visible Compact Date Selector Bar (triggers Auto-Future-Plan Mode when > today) -->
            <div class="qc-date-bar">
              <label class="field-label" for="qc-date" style="margin: 0; white-space: nowrap;">วันที่</label>
              <input
                id="qc-date"
                name="checkin_date"
                type="date"
                class="input qc-date-input tabular-nums"
                value="${escapeHtml(state.checkin_date)}"
                form="quick-checkin-form"
              />
              <div class="qc-date-quick-pills">
                <button
                  type="button"
                  class="mini-chip ${state.checkin_date === todayIso ? 'is-active' : ''}"
                  data-qc-quick-date="${escapeHtml(todayIso)}"
                >วันนี้</button>
                ${
                  !state.completingPlanId
                    ? `<button
                        type="button"
                        class="mini-chip ${state.checkin_date === tomorrowIso ? 'is-active' : ''}"
                        data-qc-quick-date="${escapeHtml(tomorrowIso)}"
                      >พรุ่งนี้</button>`
                    : ''
                }
              </div>
            </div>

            <!-- Favorites Dual-Action Strip -->
            <div class="favorites-section" style="margin-bottom: var(--space-3);">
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
                <div class="h-scroll-strip favorites-strip" role="list" aria-label="รายการทางลัดเช็กอิน">
                  ${favorites
                    .map((fav) => {
                      const isSel = state.selectedFavoriteId === fav.id;
                      const isBoltBusy = state.boltSubmittingId === fav.id;
                      return `
                        <div class="fav-chip ${isSel ? 'is-selected' : ''}" data-venue="${escapeHtml(fav.venue_type)}" role="listitem">
                          <button
                            type="button"
                            class="fav-chip-fill"
                            data-fav-prefill="${escapeHtml(fav.id)}"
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
                            ${state.boltSubmittingId ? 'disabled' : ''}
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

            <form
              id="quick-checkin-form"
              class="form-stack ${state.prefillFlash ? 'qc-prefill-flash' : ''}"
              data-venue="${escapeHtml(state.venue_type)}"
            >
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

              ${memberSelectorHtml}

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

              <!-- Duration Preset Strip + Synced Compact Custom Input -->
              <div>
                <div class="duration-header-row">
                  <label class="field-label" for="qc-duration">ระยะเวลา (ไม่บังคับ)</label>
                  <span id="qc-custom-dur-slot">
                    ${
                      isCustomDuration
                        ? `<button type="button" class="duration-custom-badge tabular-nums" id="btn-clear-custom-dur" aria-label="ล้างระยะเวลากำหนดเอง">กำหนดเอง: ${formatNumber(durationNum)} นาที ×</button>`
                        : ''
                    }
                  </span>
                </div>
                <div class="duration-preset-grid" role="group" aria-label="เลือกระยะเวลาด่วน" data-venue="${escapeHtml(state.venue_type)}">
                  ${DURATION_PRESET_OPTIONS.map((opt) => {
                    const pressed = String(state.duration_minutes) === String(opt.minutes);
                    return `
                      <button
                        type="button"
                        class="duration-preset-btn tabular-nums"
                        data-venue="${escapeHtml(state.venue_type)}"
                        data-quick-duration="${opt.minutes}"
                        aria-pressed="${pressed}"
                      >
                        ${escapeHtml(opt.label)}
                      </button>
                    `;
                  }).join('')}
                </div>
                <div class="duration-custom-row">
                  <input
                    id="qc-duration"
                    name="duration_minutes"
                    type="number"
                    min="1"
                    max="1440"
                    inputmode="numeric"
                    class="input duration-custom-input tabular-nums"
                    placeholder="หรือกรอกเวลาเอง (นาที) เช่น 45, 90..."
                    value="${escapeHtml(state.duration_minutes)}"
                  />
                </div>
              </div>

              <!-- Visible Branch / Location Input + Compact Pin Picker Button + Contextual Saved Chips -->
              ${(() => {
                const pinInd = getPinIndicatorState();
                return `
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
                      placeholder="${
                        isGym
                          ? escapeHtml(
                              selectedMember?.locations?.[0]
                                ? `เช่น ${selectedMember.locations[0]}`
                                : 'เช่น สาขาพระราม 9, อโศก'
                            )
                          : 'เช่น สวนลุมพินี, สวนเบญจกิติ, Urban Playground'
                      }"
                      value="${escapeHtml(state.location_name)}"
                    />
                    <button
                      type="button"
                      class="input-clear-btn"
                      id="btn-clear-qc-loc"
                      aria-label="ล้างชื่อสถานที่"
                      style="${state.location_name ? '' : 'display: none;'}"
                    >×</button>
                  </div>
                  <button
                    type="button"
                    class="btn-qc-pin ${pinInd.isHighlighted ? 'is-pinned' : ''}"
                    id="btn-qc-pin-location"
                    data-venue="${escapeHtml(state.venue_type)}"
                    aria-pressed="${pinInd.isHighlighted}"
                    title="ปักหมุดตำแหน่งหรือแนบพิกัด GPS"
                  >${escapeHtml(pinInd.label)}</button>
                </div>
                ${
                  pinInd.hasExplicitCoords
                    ? `
                  <div class="qc-gps-pill tabular-nums" id="qc-gps-pill">
                    <span>📍 แนบพิกัด GPS: ${state.latitude.toFixed(5)}, ${state.longitude.toFixed(5)}</span>
                    <button type="button" class="qc-gps-clear-btn" id="btn-clear-qc-coords" aria-label="ลบพิกัด GPS ที่แนบ">×</button>
                  </div>
                `
                    : ''
                }
                <div class="location-chips-row" id="qc-location-chips">
                  ${renderLocationChipsHtml()}
                </div>
              </div>
                `;
              })()}

              <!-- Auto-Future-Plan Mode Panel (revealed automatically when selectedDate > today) -->
              ${
                isFuturePlanMode
                  ? `
                <div class="future-plan-panel form-stack" id="future-plan-mode-panel">
                  <div class="future-plan-header">
                    <span class="future-plan-badge">📅 โหมดลงแผนล่วงหน้า</span>
                    <span class="text-xs text-muted">ยังไม่นับเข้า Gym ROI จนกว่าจะเช็กอินจริง</span>
                  </div>

                  <div class="field">
                    <label class="field-label" for="qc-plan-time">เวลาที่วางแผน (24 ชม.)</label>
                    <input
                      id="qc-plan-time"
                      name="plan_time"
                      type="time"
                      class="input tabular-nums"
                      required
                      value="${escapeHtml(state.plan_time || '18:00')}"
                    />
                  </div>

                  <div class="field">
                    <span class="field-label">แจ้งเตือนล่วงหน้า</span>
                    <div class="reminder-mode-grid" role="radiogroup" aria-label="เลือกรูปแบบการแจ้งเตือนแผนล่วงหน้า">
                      ${REMINDER_MODES.map((mode) => {
                        const checked = state.reminder_mode === mode.key;
                        return `
                          <button
                            type="button"
                            role="radio"
                            aria-checked="${checked}"
                            class="reminder-mode-pill ${checked ? 'is-active' : ''}"
                            data-qc-reminder-mode="${escapeHtml(mode.key)}"
                          >
                            ${escapeHtml(mode.label)}
                          </button>
                        `;
                      }).join('')}
                    </div>
                  </div>
                </div>
              `
                  : ''
              }

              <!-- Collapsible Extra Details -->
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

              <!-- Submit CTA + Save Favorite Button -->
              <div class="qc-cta-row">
                <button
                  type="submit"
                  class="btn ${isFuturePlanMode ? 'btn-accent' : isGym ? 'btn-primary' : 'btn-accent'} btn-lg btn-cta-main"
                  ${state.submitting ? 'disabled' : ''}
                >
                  ${
                    state.submitting
                      ? '<span class="spinner" aria-hidden="true"></span>'
                      : iconSvg(isFuturePlanMode ? 'icon-calendar-plus' : 'icon-check-circle', 'icon')
                  }
                  <span>${
                    state.completingPlanId
                      ? `✓ ยืนยันเช็กอินตามแผน (${escapeHtml(activeCat.shortLabel)})`
                      : isFuturePlanMode
                        ? '📅 บันทึกเป็นแผนล่วงหน้า'
                        : `เช็กอิน (${escapeHtml(activeCat.shortLabel)})`
                  }</span>
                </button>

                <button
                  type="button"
                  class="btn-fav-save"
                  id="btn-toggle-fav-drawer"
                  aria-expanded="${state.favDrawerOpen}"
                  title="บันทึกสูตรเช็กอินนี้เป็นทางลัด (Favorite)"
                >
                  ${iconSvg('icon-star', 'icon-sm')}
                  <span class="fav-save-full">บันทึกทางลัด</span>
                  <span class="fav-save-short">ทางลัด</span>
                </button>
              </div>

              ${
                state.favDrawerOpen
                  ? `
                <div class="fav-save-inline" id="fav-save-inline-panel">
                  <label class="field-label" for="qc-fav-label">ตั้งชื่อทางลัดเช็กอิน</label>
                  <input
                    id="qc-fav-label"
                    type="text"
                    maxlength="80"
                    class="input"
                    placeholder="เช่น เวท · พระราม 9 · 1 ชม."
                    value="${escapeHtml(state.favLabelDraft)}"
                  />
                  <div class="row-between">
                    <span class="text-xs text-muted">กด ⚡ ที่ทางลัดเพื่อเช็กอินทันทีใน 1 คลิก</span>
                    <div class="row-inline">
                      <button type="button" class="btn btn-ghost btn-sm" id="btn-cancel-fav-save">ยกเลิก</button>
                      <button type="button" class="btn btn-primary btn-sm" id="btn-confirm-fav-save" ${state.savingFav ? 'disabled' : ''}>บันทึกทางลัด</button>
                    </div>
                  </div>
                </div>
              `
                  : ''
              }
            </form>
          </section>

          ${renderWeeklyConsistencyCard(summary, membership)}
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
    const favLabelEl = container.querySelector('#qc-fav-label');
    if (favLabelEl) state.favLabelDraft = favLabelEl.value;
  }

  function syncDurationUIInPlace() {
    const durVal = String(state.duration_minutes || '').trim();
    const num = durVal ? Number(durVal) : null;
    container.querySelectorAll('[data-quick-duration]').forEach((btn) => {
      const preset = btn.getAttribute('data-quick-duration');
      btn.setAttribute('aria-pressed', String(durVal === preset));
    });
    const badgeSlot = container.querySelector('#qc-custom-dur-slot');
    if (badgeSlot) {
      const isCustom =
        num !== null && Number.isFinite(num) && num > 0 && !DURATION_PRESETS.includes(num);
      badgeSlot.innerHTML = isCustom
        ? `<button type="button" class="duration-custom-badge tabular-nums" id="btn-clear-custom-dur" aria-label="ล้างระยะเวลากำหนดเอง">กำหนดเอง: ${formatNumber(num)} นาที ×</button>`
        : '';
      badgeSlot.querySelector('#btn-clear-custom-dur')?.addEventListener('click', () => {
        state.duration_minutes = '';
        const durInput = container.querySelector('#qc-duration');
        if (durInput) durInput.value = '';
        syncDurationUIInPlace();
      });
    }
  }

  function syncPinButtonInPlace() {
    const pinBtn = container.querySelector('#btn-qc-pin-location');
    if (!pinBtn) return;
    const pinInd = getPinIndicatorState();
    pinBtn.classList.toggle('is-pinned', pinInd.isHighlighted);
    pinBtn.setAttribute('aria-pressed', String(pinInd.isHighlighted));
    pinBtn.textContent = pinInd.label;
  }

  function bindLocationChipHandlers() {
    const chipsHost = container.querySelector('#qc-location-chips');
    if (!chipsHost) return;

    chipsHost.querySelectorAll('[data-pick-location]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const picked = btn.getAttribute('data-pick-location') || '';
        const current = state.location_name.trim();
        state.location_name = current.toLowerCase() === picked.toLowerCase() ? '' : picked;
        const locInput = container.querySelector('#qc-location');
        if (locInput) locInput.value = state.location_name;
        const clearBtn = container.querySelector('#btn-clear-qc-loc');
        if (clearBtn) clearBtn.style.display = state.location_name ? '' : 'none';
        syncPinButtonInPlace();
        chipsHost.innerHTML = renderLocationChipsHtml();
        bindLocationChipHandlers();
      });
    });

    chipsHost.querySelector('#btn-inline-save-loc')?.addEventListener('click', () => {
      const trimmed = state.location_name.trim();
      if (!trimmed) return;
      state.savingLoc = true;
      try {
        if (state.venue_type === 'gym') {
          const member = getSelectedMember();
          if (!member) return;
          const updated = localEngine.addMemberLocation(member.id, trimmed);
          const idx = activeMemberships.findIndex((m) => m.id === member.id);
          if (idx !== -1) activeMemberships[idx] = updated;
          showToast(`บันทึกสาขา '${trimmed}' เข้า ${member.name} แล้ว`, 'success');
        } else {
          const nextSaved = localEngine.addSavedLocation(trimmed);
          if (membership) membership.saved_locations = nextSaved;
          showToast(`บันทึกสถานที่ '${trimmed}' แล้ว`, 'success');
        }
      } catch (err) {
        showToast(err?.message || 'ไม่สามารถบันทึกสถานที่ได้', 'error');
      } finally {
        state.savingLoc = false;
        chipsHost.innerHTML = renderLocationChipsHtml();
        bindLocationChipHandlers();
      }
    });
  }

  function saveCurrentAsFavorite() {
    syncFormInputs();
    const label = String(state.favLabelDraft || '').trim();
    if (!label) {
      showToast('กรุณาตั้งชื่อทางลัดก่อนบันทึก', 'error');
      return;
    }
    const durationVal = state.duration_minutes ? Number(state.duration_minutes) : null;
    if (
      durationVal !== null &&
      (!Number.isFinite(durationVal) || !Number.isInteger(durationVal) || durationVal < 1 || durationVal > 1440)
    ) {
      showToast('ระยะเวลาต้องเป็นจำนวนเต็มระหว่าง 1 ถึง 1,440 นาที', 'error');
      return;
    }

    state.savingFav = true;
    try {
      const selectedMember = getSelectedMember();
      localEngine.saveFavorite({
        label,
        venue_type: state.venue_type,
        membership_id: state.venue_type === 'gym' ? selectedMember?.id ?? null : null,
        category: state.category,
        location_name: state.location_name.trim() || null,
        duration_minutes: durationVal,
        workout_tags: parseTagsInput(state.tags_raw),
        note: state.note.trim() || null,
      });
      state.favDrawerOpen = false;
      state.favLabelDraft = '';
      showToast('บันทึกทางลัดเรียบร้อย!', 'success');
      onRefresh();
    } catch (err) {
      showToast(err?.message || 'ไม่สามารถบันทึกทางลัดได้', 'error');
      state.savingFav = false;
      draw();
    }
  }

  function bindEvents() {
    container.querySelectorAll('[data-goto-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        onNavigate(btn.getAttribute('data-goto-tab'));
      });
    });

    container.querySelectorAll('[data-goto-add-member]').forEach((btn) => {
      btn.addEventListener('click', () => {
        onNavigate('stats', { openAddMembership: true });
      });
    });

    container.querySelectorAll('[data-hero-member]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextId = btn.getAttribute('data-hero-member');
        if (nextId === state.selectedHeroMembershipId) return;
        syncFormInputs();
        state.selectedHeroMembershipId = nextId;
        state.heroAnimKey += 1;
        saveUiPrefs({ selectedHeroMembershipId: nextId });
        if (state.venue_type === 'gym' && !state.detailsOpen && !state.location_name.trim()) {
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

    container.querySelector('#btn-disable-rest-home')?.addEventListener('click', () => {
      if (!membership) return;
      state.restUpdating = true;
      draw();
      try {
        localEngine.updateMembership({ rest_mode_until: null });
        showToast('ปิดโหมดพักผ่อนเรียบร้อยแล้ว พร้อมกลับมาลุยกันต่อ!', 'success');
        onRefresh();
      } catch (err) {
        showToast(err?.message || 'ไม่สามารถปิดโหมดพักผ่อนได้', 'error');
        state.restUpdating = false;
        draw();
      }
    });

    // Due & Overdue Plan Actions + Reminder Banner Actions
    container.querySelectorAll('[data-plan-checkin]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const planId = btn.getAttribute('data-plan-checkin');
        if (!planId) return;
        btn.disabled = true;
        try {
          const { checkin } = localEngine.checkinScheduledPlan(planId);
          const catLabel = CATEGORY_MAP[checkin.category]?.label || checkin.category;
          showToast(`✓ เช็กอินตามแผน (${catLabel}) เรียบร้อย! อัปเดตสถิติแล้ว`, 'success');
          onRefresh();
        } catch (err) {
          showToast(err?.message || 'ไม่สามารถเช็กอินตามแผนได้', 'error');
          btn.disabled = false;
        }
      });
    });

    container.querySelectorAll('[data-plan-edit-before]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const planId = btn.getAttribute('data-plan-edit-before');
        const target = dueAndOverduePlans.find((p) => p.id === planId);
        if (!target) return;
        const todayNow = getTodayISO(profile?.timezone);
        state.completingPlanId = target.id;
        state.completingPlanLabel = `${CATEGORY_MAP[target.category]?.label || target.category} (${formatThaiDate(target.plan_date, { includeWeekday: false })} ${target.plan_time} น.)`;
        state.venue_type = target.venue_type;
        if (target.venue_type === 'gym') {
          const validMember = activeMemberships.find((m) => m.id === target.membership_id);
          state.membership_id = validMember ? validMember.id : activeMemberships[0]?.id || null;
        } else {
          state.membership_id = null;
        }
        state.category = target.category;
        state.location_name = target.location_name || '';
        state.duration_minutes =
          target.duration_minutes !== null && target.duration_minutes !== undefined
            ? String(target.duration_minutes)
            : '';
        state.tags_raw = (target.workout_tags || []).join(', ');
        state.note = target.note || '';
        state.checkin_date = target.plan_date <= todayNow ? target.plan_date : todayNow;
        if (state.tags_raw || state.note) state.detailsOpen = true;
        state.prefillFlash = true;
        draw();
        const formEl = container.querySelector('#quick-checkin-form');
        formEl?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        setTimeout(() => {
          state.prefillFlash = false;
          container.querySelector('#quick-checkin-form')?.classList.remove('qc-prefill-flash');
        }, 480);
      });
    });

    container.querySelectorAll('[data-plan-reschedule]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const planId = btn.getAttribute('data-plan-reschedule');
        const target = dueAndOverduePlans.find((p) => p.id === planId);
        if (target) openReschedulePlanModal(target);
      });
    });

    container.querySelectorAll('[data-plan-skip]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const planId = btn.getAttribute('data-plan-skip');
        if (!planId) return;
        try {
          localEngine.updateScheduledPlan(planId, { status: 'skipped' });
          showToast('ข้ามแผนนี้เรียบร้อยแล้ว', 'info');
          onRefresh();
        } catch (err) {
          showToast(err?.message || 'ไม่สามารถข้ามแผนนี้ได้', 'error');
        }
      });
    });

    container.querySelectorAll('[data-plan-ics]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const planId = btn.getAttribute('data-plan-ics');
        if (!planId) return;
        try {
          localEngine.downloadScheduledPlanIcs(planId);
          showToast('ดาวน์โหลดไฟล์ปฏิทิน (.ics) สำหรับแผนนี้แล้ว!', 'success');
        } catch (err) {
          showToast(err?.message || 'ไม่สามารถสร้างไฟล์ .ics ได้', 'error');
        }
      });
    });

    container.querySelector('#btn-cancel-completing-plan')?.addEventListener('click', () => {
      state.completingPlanId = null;
      state.completingPlanLabel = '';
      state.checkin_date = getTodayISO(profile?.timezone);
      draw();
    });

    container.querySelector('#btn-recent-plan-ics')?.addEventListener('click', () => {
      if (!homeLastCreatedPlan) return;
      try {
        localEngine.downloadScheduledPlanIcs(homeLastCreatedPlan.id);
        showToast(`ดาวน์โหลด mygym-plan-${homeLastCreatedPlan.plan_date}.ics เรียบร้อย!`, 'success');
      } catch (err) {
        showToast(err?.message || 'ไม่สามารถดาวน์โหลดไฟล์ .ics ได้', 'error');
      }
    });

    container.querySelector('#btn-dismiss-recent-plan')?.addEventListener('click', () => {
      homeLastCreatedPlan = null;
      draw();
    });

    // Visible Quick Date Bar + Future Plan Mode Controls
    container.querySelector('#qc-date')?.addEventListener('change', (e) => {
      syncFormInputs();
      state.checkin_date = e.target.value || getTodayISO(profile?.timezone);
      draw();
    });

    container.querySelectorAll('[data-qc-quick-date]').forEach((btn) => {
      btn.addEventListener('click', () => {
        syncFormInputs();
        state.checkin_date = btn.getAttribute('data-qc-quick-date') || getTodayISO(profile?.timezone);
        draw();
      });
    });

    container.querySelector('#qc-plan-time')?.addEventListener('change', (e) => {
      state.plan_time = String(e.target.value || '18:00').slice(0, 5);
    });

    container.querySelectorAll('[data-qc-reminder-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        syncFormInputs();
        state.reminder_mode = btn.getAttribute('data-qc-reminder-mode') || 'both';
        draw();
      });
    });

    // Manage Favorites Modal
    container.querySelector('#btn-manage-favorites')?.addEventListener('click', () => {
      openManageFavoritesModal();
    });

    // Favorite Left Fill Button
    container.querySelectorAll('[data-fav-prefill]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const favId = btn.getAttribute('data-fav-prefill');
        const fav = (membership?.favorites || []).find((f) => f.id === favId);
        if (!fav) return;

        state.venue_type = fav.venue_type;
        if (fav.venue_type === 'gym') {
          const validMember = activeMemberships.find((m) => m.id === fav.membership_id);
          state.membership_id = validMember ? validMember.id : activeMemberships[0]?.id || null;
          if (state.membership_id) {
            saveUiPrefs({ lastMembershipId: state.membership_id });
          }
        } else {
          state.membership_id = null;
        }
        state.category = fav.category;
        state.location_name = fav.location_name || '';
        state.duration_minutes =
          fav.duration_minutes !== null && fav.duration_minutes !== undefined
            ? String(fav.duration_minutes)
            : '';
        state.tags_raw = (fav.workout_tags || []).join(', ');
        state.note = fav.note || '';
        state.selectedFavoriteId = fav.id;
        state.prefillFlash = true;
        if (state.tags_raw || state.note) {
          state.detailsOpen = true;
        }
        saveUiPrefs({
          lastVenue: state.venue_type,
          ...(state.venue_type === 'gym'
            ? { lastGymCat: state.category }
            : { lastNonGymCat: state.category }),
        });
        draw();
        announce(`เติมข้อมูลจากทางลัด ${fav.label} แล้ว`);
        setTimeout(() => {
          state.prefillFlash = false;
          container.querySelector('#quick-checkin-form')?.classList.remove('qc-prefill-flash');
        }, 480);
      });
    });

    // Favorite Right Instant Bolt Button (1-Tap Check-In)
    container.querySelectorAll('[data-fav-bolt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (state.boltSubmittingId) return;
        const favId = btn.getAttribute('data-fav-bolt');
        const fav = (membership?.favorites || []).find((f) => f.id === favId);
        if (!fav) return;

        state.boltSubmittingId = fav.id;
        draw();

        try {
          const validMember =
            fav.venue_type === 'gym'
              ? activeMemberships.find((m) => m.id === fav.membership_id) ||
                activeMemberships[0] ||
                null
              : null;

          localEngine.createCheckin({
            client_uuid: generateUUID(),
            checkin_date: getTodayISO(profile?.timezone),
            venue_type: fav.venue_type,
            membership_id: fav.venue_type === 'gym' ? validMember?.id ?? null : null,
            category: fav.category,
            location_name: fav.location_name || null,
            duration_minutes: fav.duration_minutes ?? null,
            workout_tags: fav.workout_tags || [],
            note: fav.note || null,
          });
          showToast(`⚡ เช็กอิน '${fav.label}' เรียบร้อย!`, 'success');
          onRefresh();
        } catch (err) {
          showToast(err?.message || 'ไม่สามารถเช็กอินจากทางลัดได้', 'error');
          state.boltSubmittingId = null;
          draw();
        }
      });
    });

    // Venue Switcher
    container.querySelectorAll('[data-select-venue]').forEach((btn) => {
      btn.addEventListener('click', () => {
        syncFormInputs();
        const nextVenue = btn.getAttribute('data-select-venue');
        state.venue_type = nextVenue;
        state.selectedFavoriteId = null;
        const p = loadUiPrefs();
        if (nextVenue === 'gym') {
          state.membership_id =
            activeMemberships.find((m) => m.id === state.membership_id)?.id ||
            activeMemberships.find((m) => m.id === p.lastMembershipId)?.id ||
            activeMemberships[0]?.id ||
            null;
          state.category = p.lastGymCat || 'weight_training';
        } else {
          state.membership_id = null;
          state.category = p.lastNonGymCat || 'running';
        }
        saveUiPrefs({ lastVenue: nextVenue });
        draw();
      });
    });

    // Member Selector Pills
    container.querySelectorAll('[data-select-member]').forEach((btn) => {
      btn.addEventListener('click', () => {
        syncFormInputs();
        const nextId = btn.getAttribute('data-select-member');
        state.membership_id = nextId;
        state.selectedFavoriteId = null;
        saveUiPrefs({ lastMembershipId: nextId });
        const picked = activeMemberships.find((m) => m.id === nextId);
        if (picked?.default_category && CATEGORY_MAP[picked.default_category]) {
          state.category = picked.default_category;
          saveUiPrefs({ lastGymCat: picked.default_category });
        }
        draw();
      });
    });

    // Category Chips
    container.querySelectorAll('[data-select-category]').forEach((btn) => {
      btn.addEventListener('click', () => {
        syncFormInputs();
        const cat = btn.getAttribute('data-select-category');
        state.category = cat;
        state.selectedFavoriteId = null;
        if (state.venue_type === 'gym') {
          saveUiPrefs({ lastGymCat: cat });
        } else {
          saveUiPrefs({ lastNonGymCat: cat });
        }
        draw();
      });
    });

    // Duration Presets (toggleable, synced seamlessly with #qc-duration)
    container.querySelectorAll('[data-quick-duration]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = btn.getAttribute('data-quick-duration') || '';
        state.duration_minutes = String(state.duration_minutes) === val ? '' : val;
        const durInput = container.querySelector('#qc-duration');
        if (durInput) durInput.value = state.duration_minutes;
        syncDurationUIInPlace();
      });
    });

    container.querySelector('#qc-duration')?.addEventListener('input', (e) => {
      state.duration_minutes = e.target.value;
      syncDurationUIInPlace();
    });

    container.querySelector('#btn-clear-custom-dur')?.addEventListener('click', () => {
      state.duration_minutes = '';
      const durInput = container.querySelector('#qc-duration');
      if (durInput) durInput.value = '';
      syncDurationUIInPlace();
    });

    // Location input + clear + pin picker + contextual chips
    container.querySelector('#qc-location')?.addEventListener('input', (e) => {
      state.location_name = e.target.value;
      const clearBtn = container.querySelector('#btn-clear-qc-loc');
      if (clearBtn) clearBtn.style.display = state.location_name ? '' : 'none';
      syncPinButtonInPlace();
      const chipsHost = container.querySelector('#qc-location-chips');
      if (chipsHost) {
        chipsHost.innerHTML = renderLocationChipsHtml();
        bindLocationChipHandlers();
      }
    });

    container.querySelector('#btn-clear-qc-loc')?.addEventListener('click', () => {
      state.location_name = '';
      const locInput = container.querySelector('#qc-location');
      if (locInput) {
        locInput.value = '';
        locInput.focus();
      }
      const clearBtn = container.querySelector('#btn-clear-qc-loc');
      if (clearBtn) clearBtn.style.display = 'none';
      syncPinButtonInPlace();
      const chipsHost = container.querySelector('#qc-location-chips');
      if (chipsHost) {
        chipsHost.innerHTML = renderLocationChipsHtml();
        bindLocationChipHandlers();
      }
    });

    container.querySelector('#btn-clear-qc-coords')?.addEventListener('click', () => {
      state.latitude = null;
      state.longitude = null;
      draw();
    });

    container.querySelector('#btn-qc-pin-location')?.addEventListener('click', () => {
      syncFormInputs();
      const matchedPin = findSavedPinByName(state.location_name);
      const initialLat = state.latitude ?? matchedPin?.latitude ?? null;
      const initialLng = state.longitude ?? matchedPin?.longitude ?? null;

      openLocationPinModal({
        title: 'ปักหมุด / แนบพิกัด GPS สำหรับเช็กอิน',
        initialName: state.location_name.trim(),
        initialLat,
        initialLng,
        initialAddress: matchedPin?.address || '',
        isExistingPin: Boolean(matchedPin),
        showSavePinCheckbox: true,
        defaultSaveToPins: true,
        nameRequired: false,
        onSave(pinData) {
          state.latitude = pinData.latitude;
          state.longitude = pinData.longitude;
          if (pinData.name) {
            state.location_name = pinData.name;
          }
          if (pinData.saveToPins && pinData.name) {
            try {
              localEngine.upsertLocationPin({
                name: pinData.name,
                latitude: pinData.latitude,
                longitude: pinData.longitude,
                address: pinData.address,
              });
              if (membership) {
                membership.location_pins = localEngine.listLocationPins();
              }
              showToast(`📍 ปักหมุดและแนบพิกัด '${pinData.name}' พร้อมเช็กอินแล้ว`, 'success');
            } catch (err) {
              showToast(err?.message || 'แนบพิกัดแล้ว แต่ไม่สามารถบันทึกหมุดเก็บไว้ได้', 'error');
            }
          } else {
            showToast(
              `📍 แนบพิกัด GPS${pinData.name ? ` '${pinData.name}'` : ''} พร้อมเช็กอินแล้ว`,
              'success'
            );
          }
          draw();
        },
        onDelete(nameToDelete) {
          try {
            localEngine.deleteLocationPin(nameToDelete);
            if (membership) {
              membership.location_pins = localEngine.listLocationPins();
            }
            state.latitude = null;
            state.longitude = null;
            showToast(`ลบหมุด '${nameToDelete}' เรียบร้อยแล้ว`, 'info');
            draw();
          } catch (err) {
            showToast(err?.message || 'ไม่สามารถลบหมุดได้', 'error');
          }
        },
      });
    });

    bindLocationChipHandlers();

    // Accordion
    container.querySelector('#toggle-checkin-details')?.addEventListener('click', () => {
      syncFormInputs();
      state.detailsOpen = !state.detailsOpen;
      draw();
    });

    // Save Favorite Drawer
    container.querySelector('#btn-toggle-fav-drawer')?.addEventListener('click', () => {
      syncFormInputs();
      state.favDrawerOpen = !state.favDrawerOpen;
      if (state.favDrawerOpen) {
        state.favLabelDraft = buildDefaultFavoriteLabel();
      }
      draw();
      if (state.favDrawerOpen) {
        const input = container.querySelector('#qc-fav-label');
        input?.focus();
        input?.select();
      }
    });

    container.querySelector('#btn-cancel-fav-save')?.addEventListener('click', () => {
      state.favDrawerOpen = false;
      draw();
    });

    container.querySelector('#btn-confirm-fav-save')?.addEventListener('click', () => {
      saveCurrentAsFavorite();
    });

    container.querySelector('#qc-fav-label')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        saveCurrentAsFavorite();
      }
    });

    // Heatmap tooltips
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

    // Main Quick Check-In / Future Plan / Complete Scheduled Plan Submit
    container.querySelector('#quick-checkin-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      syncFormInputs();

      const rawDur = String(state.duration_minutes || '').trim();
      const durationVal = rawDur ? Number(rawDur) : null;
      if (
        durationVal !== null &&
        (!Number.isFinite(durationVal) || durationVal <= 0 || durationVal > 1440)
      ) {
        showToast('ระยะเวลาต้องอยู่ระหว่าง 1 ถึง 1,440 นาที', 'error');
        return;
      }

      const todayNow = getTodayISO(profile?.timezone);
      const selectedDate = state.checkin_date || todayNow;
      const selectedMember = getSelectedMember();

      // Case 1: Completing an existing due/overdue scheduled plan with edited fields
      if (state.completingPlanId) {
        state.submitting = true;
        draw();
        try {
          const { checkin } = localEngine.checkinScheduledPlan(state.completingPlanId, {
            client_uuid: generateUUID(),
            checkin_date: selectedDate,
            venue_type: state.venue_type,
            membership_id: state.venue_type === 'gym' ? selectedMember?.id ?? null : null,
            category: state.category,
            location_name: state.location_name.trim() || null,
            workout_tags: parseTagsInput(state.tags_raw),
            duration_minutes: durationVal ? Math.round(durationVal) : null,
            note: state.note.trim() || null,
          });
          const catLabel = CATEGORY_MAP[checkin.category]?.label || checkin.category;
          showToast(`✓ เช็กอินตามแผน (${catLabel}) เรียบร้อย! อัปเดตสถิติแล้ว`, 'success');
          state.completingPlanId = null;
          state.completingPlanLabel = '';
          state.location_name = '';
          state.duration_minutes = '';
          state.tags_raw = '';
          state.note = '';
          state.detailsOpen = false;
          state.checkin_date = todayNow;
          onRefresh();
        } catch (err) {
          showToast(err?.message || 'ไม่สามารถเช็กอินตามแผนได้', 'error');
          state.submitting = false;
          draw();
        }
        return;
      }

      // Case 2: Auto-Future-Plan Mode (selectedDate > today) — does NOT count in ROI
      if (selectedDate > todayNow) {
        const timeVal = String(state.plan_time || '18:00').slice(0, 5);
        if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(timeVal)) {
          showToast('กรุณาระบุเวลาในรูปแบบ HH:MM (เช่น 18:00)', 'error');
          return;
        }
        state.submitting = true;
        draw();
        try {
          const createdPlan = localEngine.createScheduledPlan({
            plan_date: selectedDate,
            plan_time: timeVal,
            venue_type: state.venue_type,
            membership_id: state.venue_type === 'gym' ? selectedMember?.id ?? null : null,
            category: state.category,
            location_name: state.location_name.trim() || null,
            duration_minutes: durationVal ? Math.round(durationVal) : null,
            workout_tags: parseTagsInput(state.tags_raw),
            note: state.note.trim() || null,
            reminder_mode: state.reminder_mode || 'both',
          });
          homeLastCreatedPlan = createdPlan;
          const catLabel = CATEGORY_MAP[createdPlan.category]?.label || createdPlan.category;
          showToast(
            `📅 บันทึกแผนล่วงหน้า ${catLabel} วันที่ ${formatThaiDate(createdPlan.plan_date, { includeWeekday: false })} เวลา ${createdPlan.plan_time} น. แล้ว!`,
            'success',
            4800
          );
          state.location_name = '';
          state.duration_minutes = '';
          state.tags_raw = '';
          state.note = '';
          state.detailsOpen = false;
          state.checkin_date = todayNow;
          state.selectedFavoriteId = null;
          onRefresh();
        } catch (err) {
          showToast(err?.message || 'ไม่สามารถบันทึกแผนล่วงหน้าได้', 'error');
          state.submitting = false;
          draw();
        }
        return;
      }

      // Case 3: Standard Immediate / Backfill Check-In
      const payload = {
        client_uuid: generateUUID(),
        checkin_date: selectedDate,
        venue_type: state.venue_type,
        membership_id: state.venue_type === 'gym' ? selectedMember?.id ?? null : null,
        category: state.category,
        location_name: state.location_name.trim() || null,
        latitude: state.latitude,
        longitude: state.longitude,
        workout_tags: parseTagsInput(state.tags_raw),
        duration_minutes: durationVal ? Math.round(durationVal) : null,
        note: state.note.trim() || null,
      };

      state.submitting = true;
      draw();

      try {
        localEngine.createCheckin(payload);
        homeLastCreatedPlan = null;
        const catLabel = CATEGORY_MAP[payload.category]?.label || payload.category;
        showToast(
          payload.venue_type === 'gym'
            ? `เช็กอิน${selectedMember ? ` ${selectedMember.name}` : 'สมาชิกยิม'} (${catLabel}) เรียบร้อย! ต้นทุนต่อครั้งลดลงแล้ว`
            : `บันทึก${catLabel} นอกยิมเรียบร้อย!`,
          'success'
        );
        state.location_name = '';
        state.latitude = null;
        state.longitude = null;
        state.duration_minutes = '';
        state.tags_raw = '';
        state.note = '';
        state.detailsOpen = false;
        state.selectedFavoriteId = null;
        onRefresh();
      } catch (err) {
        showToast(err?.message || 'ไม่สามารถบันทึกการเช็กอินได้', 'error');
        state.submitting = false;
        draw();
      }
    });
  }

  draw();
}

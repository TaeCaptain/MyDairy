/**
 * Home Dashboard View (หน้าหลัก) — Standalone Offline-First Edition
 * - Smart Alerts & Rest Mode Banner
 * - 1-Year Gym Membership ROI Hero Card (or Non-Member Compact Card)
 * - 1-Click Quick Check-In Card (Dual Venue + 7 Categories + Optional Details + Idempotent UUID)
 * - Overall Weekly Goal Ring + Mon-Sun Dots + Weekly Streak Card
 * - Mini Activity Heatmap & Top Category Preview Card
 */

import { renderHeatmapHtml, renderWeeklyRingSvg } from '../charts.js';
import {
  CATEGORIES,
  CATEGORY_MAP,
  DURATION_PRESETS,
  PREFS_STORAGE_KEY,
  VENUES,
  WEEKDAYS,
} from '../constants.js';
import { localEngine } from '../local-engine.js';
import {
  addDaysISO,
  escapeHtml,
  formatCurrency,
  formatNumber,
  formatThaiDate,
  generateUUID,
  getTodayISO,
  getWeekStartMondayISO,
  iconSvg,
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

function renderRoiHeroCard(roi, overall, membership) {
  if (!roi?.is_gym_member) {
    return `
      <section class="card non-member-hero col-span-7" aria-labelledby="non-member-heading">
        <div>
          <span class="token-pill" data-venue="non_gym">
            ${iconSvg('icon-venue-non_gym', 'icon-sm')}
            <span>โหมดออกกำลังกายทั่วไป (ไม่เป็นสมาชิกยิม)</span>
          </span>
          <h2 id="non-member-heading" class="card-title" style="margin-top: 10px;">
            ติดตามความคุ้มค่าสมาชิกยิมรายปีได้ทุกเมื่อ
          </h2>
          <p class="card-subtitle" style="margin-top: 4px; max-width: 480px;">
            หากคุณสมัครสมาชิกฟิตเนส สามารถเปิดโหมดคำนวณต้นทุนต่อครั้ง (ROI) ได้ในหน้าสถิติ &amp; เมมเบอร์ โดยประวัติการออกกำลังกายทั้งหมดจะถูกเก็บไว้อย่างครบถ้วน
          </p>
        </div>
        <button type="button" class="btn btn-teal-outline" data-goto-tab="stats">
          ตั้งค่าสมาชิกยิม
        </button>
      </section>
    `;
  }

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

  return `
    <section class="card card-hero col-span-7" aria-labelledby="roi-hero-heading">
      <div class="card-header" style="margin-bottom: var(--space-3);">
        <div class="roi-top-meta">
          <span class="token-pill" data-venue="gym">
            ${iconSvg('icon-venue-gym', 'icon-sm')}
            <span>${escapeHtml(roi.gym_name || membership?.gym_name || 'สมาชิกยิม')}</span>
          </span>
          <span class="roi-days-pill tabular-nums">เหลือ ${formatNumber(roi.days_remaining)} วัน</span>
        </div>
        <button type="button" class="btn btn-ghost btn-sm" data-goto-tab="stats">ตั้งค่า</button>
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
          <div class="roi-stat-label">คาดการณ์สิ้นปี</div>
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
                ? `~${formatNumber(roi.projected_annual_visits, 0)} ครั้ง/ปี`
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

export function renderHomeView(container, ctx) {
  const { summary, membership, profile, onRefresh, onNavigate } = ctx;
  const prefs = loadUiPrefs();

  const state = {
    venue_type: membership?.is_gym_member === false ? 'non_gym' : prefs.lastVenue || 'gym',
    category:
      membership?.is_gym_member === false
        ? prefs.lastNonGymCat || 'running'
        : prefs.lastGymCat || 'weight_training',
    detailsOpen: false,
    location_name: '',
    duration_minutes: '',
    tags_raw: '',
    note: '',
    checkin_date: getTodayISO(profile?.timezone),
    submitting: false,
    dismissedAlerts: new Set(),
    restUpdating: false,
  };

  function draw() {
    const overall = summary.overall_stats;
    const roi = summary.membership_roi;
    const activeAlerts = (summary.smart_alerts || []).filter(
      (a) => !state.dismissedAlerts.has(a.id)
    );
    const activeCat = CATEGORY_MAP[state.category] || CATEGORIES[0];
    const isGym = state.venue_type === 'gym';
    const todayIso = getTodayISO(profile?.timezone);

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
          ${renderRoiHeroCard(roi, overall, membership)}

          <section class="card col-span-5" aria-labelledby="quick-checkin-heading">
            <div class="card-header" style="margin-bottom: var(--space-3);">
              <div>
                <h2 id="quick-checkin-heading" class="card-title">เช็กอินออกกำลังกาย</h2>
                <p class="card-subtitle">กดเลือกประเภทแล้วบันทึกได้ในคลิกเดียว</p>
              </div>
              <span class="text-xs text-muted">${escapeHtml(formatThaiDate(state.checkin_date, { includeWeekday: false }))}</span>
            </div>

            <form id="quick-checkin-form" class="form-stack">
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

              <div>
                <button
                  type="button"
                  class="accordion-trigger"
                  id="toggle-checkin-details"
                  aria-expanded="${state.detailsOpen}"
                >
                  <span>${state.detailsOpen ? '− ซ่อนรายละเอียดเพิ่มเติม' : '+ เพิ่มรายละเอียด (สถานที่ / ระยะเวลา / วันที่ / โน้ต)'}</span>
                </button>

                ${
                  state.detailsOpen
                    ? `
                  <div class="accordion-panel form-stack">
                    <div class="form-grid-2">
                      <div class="field">
                        <label class="field-label" for="qc-date">วันที่ออกกำลังกาย</label>
                        <input
                          id="qc-date"
                          name="checkin_date"
                          type="date"
                          class="input"
                          value="${escapeHtml(state.checkin_date)}"
                          max="${escapeHtml(addDaysISO(todayIso, 1))}"
                        />
                      </div>
                      <div class="field">
                        <label class="field-label" for="qc-duration">ระยะเวลา (นาที)</label>
                        <input
                          id="qc-duration"
                          name="duration_minutes"
                          type="number"
                          min="1"
                          max="1440"
                          class="input tabular-nums"
                          placeholder="เช่น 45"
                          value="${escapeHtml(state.duration_minutes)}"
                        />
                      </div>
                    </div>

                    <div class="quick-chips-row" aria-label="เลือกระยะเวลาด่วน">
                      ${DURATION_PRESETS.map(
                        (min) => `
                        <button type="button" class="mini-chip tabular-nums ${String(state.duration_minutes) === String(min) ? 'is-active' : ''}" data-quick-duration="${min}">
                          ${min} นาที
                        </button>
                      `
                      ).join('')}
                    </div>

                    <div class="field">
                      <label class="field-label" for="qc-location">สถานที่</label>
                      <input
                        id="qc-location"
                        name="location_name"
                        type="text"
                        maxlength="120"
                        class="input"
                        placeholder="${isGym ? escapeHtml(membership?.gym_name || 'เช่น ยิมสาขาหลัก') : 'เช่น สวนลุมพินี, Urban Playground'}"
                        value="${escapeHtml(state.location_name)}"
                      />
                      <div class="quick-chips-row">
                        ${(isGym && membership?.gym_name ? [membership.gym_name, ...activeCat.suggestions.slice(0, 2)] : activeCat.suggestions)
                          .map(
                            (loc) => `
                          <button type="button" class="mini-chip" data-quick-loc="${escapeHtml(loc)}">${escapeHtml(loc)}</button>
                        `
                          )
                          .join('')}
                      </div>
                    </div>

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

              <button
                type="submit"
                class="btn ${isGym ? 'btn-primary' : 'btn-accent'} btn-lg btn-block"
                ${state.submitting ? 'disabled' : ''}
              >
                ${
                  state.submitting
                    ? '<span class="spinner" aria-hidden="true"></span>'
                    : iconSvg('icon-check-circle', 'icon')
                }
                <span>${isGym ? 'เช็กอินวันนี้ (สมาชิกยิม)' : 'บันทึกการออกกำลังกายนอกยิม'}</span>
              </button>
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
    if (!form) return;
    const dateEl = form.querySelector('[name="checkin_date"]');
    if (dateEl) state.checkin_date = dateEl.value || state.checkin_date;
    const durEl = form.querySelector('[name="duration_minutes"]');
    if (durEl) state.duration_minutes = durEl.value;
    const locEl = form.querySelector('[name="location_name"]');
    if (locEl) state.location_name = locEl.value;
    const tagsEl = form.querySelector('[name="tags_raw"]');
    if (tagsEl) state.tags_raw = tagsEl.value;
    const noteEl = form.querySelector('[name="note"]');
    if (noteEl) state.note = noteEl.value;
  }

  function bindEvents() {
    container.querySelectorAll('[data-goto-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        onNavigate(btn.getAttribute('data-goto-tab'));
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
        localEngine.updateMembership({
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
          rest_mode_until: null,
        });
        showToast('ปิดโหมดพักผ่อนเรียบร้อยแล้ว พร้อมกลับมาลุยกันต่อ!', 'success');
        onRefresh();
      } catch (err) {
        showToast(err?.message || 'ไม่สามารถปิดโหมดพักผ่อนได้', 'error');
        state.restUpdating = false;
        draw();
      }
    });

    container.querySelectorAll('[data-select-venue]').forEach((btn) => {
      btn.addEventListener('click', () => {
        syncFormInputs();
        const nextVenue = btn.getAttribute('data-select-venue');
        state.venue_type = nextVenue;
        const p = loadUiPrefs();
        state.category =
          nextVenue === 'gym'
            ? p.lastGymCat || 'weight_training'
            : p.lastNonGymCat || 'running';
        saveUiPrefs({ lastVenue: nextVenue });
        draw();
      });
    });

    container.querySelectorAll('[data-select-category]').forEach((btn) => {
      btn.addEventListener('click', () => {
        syncFormInputs();
        const cat = btn.getAttribute('data-select-category');
        state.category = cat;
        if (state.venue_type === 'gym') {
          saveUiPrefs({ lastGymCat: cat });
        } else {
          saveUiPrefs({ lastNonGymCat: cat });
        }
        draw();
      });
    });

    container.querySelector('#toggle-checkin-details')?.addEventListener('click', () => {
      syncFormInputs();
      state.detailsOpen = !state.detailsOpen;
      draw();
    });

    container.querySelectorAll('[data-quick-duration]').forEach((btn) => {
      btn.addEventListener('click', () => {
        syncFormInputs();
        state.duration_minutes = btn.getAttribute('data-quick-duration');
        draw();
      });
    });

    container.querySelectorAll('[data-quick-loc]').forEach((btn) => {
      btn.addEventListener('click', () => {
        syncFormInputs();
        state.location_name = btn.getAttribute('data-quick-loc');
        draw();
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
        cell.addEventListener('click', show);
      });
    }

    container.querySelector('#quick-checkin-form')?.addEventListener('submit', (e) => {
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

      const payload = {
        client_uuid: generateUUID(),
        checkin_date: state.checkin_date || getTodayISO(profile?.timezone),
        venue_type: state.venue_type,
        category: state.category,
        location_name: state.location_name.trim() || null,
        workout_tags: parseTagsInput(state.tags_raw),
        duration_minutes: durationVal ? Math.round(durationVal) : null,
        note: state.note.trim() || null,
      };

      state.submitting = true;
      draw();

      try {
        localEngine.createCheckin(payload);
        const catLabel = CATEGORY_MAP[payload.category]?.label || payload.category;
        showToast(
          payload.venue_type === 'gym'
            ? `เช็กอินสมาชิกยิม (${catLabel}) เรียบร้อย! ต้นทุนต่อครั้งลดลงแล้ว`
            : `บันทึก${catLabel} นอกยิมเรียบร้อย!`,
          'success'
        );
        state.location_name = '';
        state.duration_minutes = '';
        state.tags_raw = '';
        state.note = '';
        state.detailsOpen = false;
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

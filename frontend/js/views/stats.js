/**
 * Stats & Membership View (สถิติ & เมมเบอร์)
 * - Inline SVG Cost-per-Visit Trend Chart (monthly_trend)
 * - Gym vs Non-Gym Split stacked bar + counts
 * - 7-Category Breakdown horizontal progress bars with gym/non-gym split
 * - Gym Membership Settings Form with live target visits preview (PUT /api/v1/membership)
 * - Profile Update (PATCH /api/v1/auth/me), Authenticated JSON/CSV Export, and Logout
 */

import { api } from '../api.js';
import { renderRoiTrendChartSvg } from '../charts.js';
import { CATEGORIES, CATEGORY_MAP, COMMON_TIMEZONES } from '../constants.js';
import {
  escapeHtml,
  formatCurrency,
  formatNumber,
  iconSvg,
  showToast,
} from '../utils.js';

const COMMON_CURRENCIES = ['THB', 'USD', 'SGD', 'EUR', 'GBP', 'JPY'];

export function renderStatsView(container, ctx) {
  const { summary, membership, user, onRefresh, onUserUpdated, onLogout } = ctx;

  const state = {
    is_gym_member: Boolean(membership?.is_gym_member),
    gym_name: membership?.gym_name || 'My Gym',
    total_cost: membership?.total_cost ?? 18000,
    currency: membership?.currency || 'THB',
    start_date: membership?.start_date || '',
    end_date: membership?.end_date || '',
    target_cost_per_visit:
      membership?.target_cost_per_visit !== null && membership?.target_cost_per_visit !== undefined
        ? String(membership.target_cost_per_visit)
        : '',
    savingMembership: false,
    savingProfile: false,
    exportingJson: false,
    exportingCsv: false,
  };

  function computeLiveTargetHint() {
    const cost = Number(state.total_cost);
    const target = Number(state.target_cost_per_visit);
    if (!state.is_gym_member) {
      return 'ปิดโหมดสมาชิกยิมอยู่ — หน้าหลักจะแสดงโหมดออกกำลังกายทั่วไป';
    }
    if (cost > 0 && target > 0) {
      const visitsNeeded = Math.ceil(cost / target);
      const perWeek = (visitsNeeded / 52).toFixed(1);
      return `ต้องเข้ายิมอย่างน้อย ${formatNumber(visitsNeeded)} ครั้ง/ปี (~${perWeek} ครั้ง/สัปดาห์) เพื่อให้ได้ต้นทุนไม่เกิน ${formatCurrency(target, state.currency, 0)}/ครั้ง`;
    }
    return 'ใส่ "เป้าหมายต้นทุนต่อครั้ง" เพื่อดูจำนวนครั้งที่ต้องเข้ายิมต่อปีแบบเรียลไทม์';
  }

  function draw() {
    const overall = summary.overall_stats;
    const roi = summary.membership_roi;
    const total = overall.total_workouts || 0;
    const gymPct = total > 0 ? Math.round((overall.gym_workouts / total) * 100) : 0;
    const nonGymPct = total > 0 ? 100 - gymPct : 0;

    // Ensure all 7 categories are visible in breakdown (sorted by count desc, preserving order)
    const breakdownMap = new Map(
      (summary.category_breakdown || []).map((item) => [item.category, item])
    );
    const fullCategories = CATEGORIES.map((cat) => {
      const found = breakdownMap.get(cat.key);
      return (
        found || {
          category: cat.key,
          total_count: 0,
          gym_count: 0,
          non_gym_count: 0,
          percentage: 0,
        }
      );
    }).sort((a, b) => b.total_count - a.total_count);

    const hasCustomTz =
      user?.timezone && !COMMON_TIMEZONES.some((tz) => tz.value === user.timezone);
    const currencyOptions = [...COMMON_CURRENCIES];
    if (membership?.currency && !currencyOptions.includes(membership.currency)) {
      currencyOptions.unshift(membership.currency);
    }
    if (state.currency && !currencyOptions.includes(state.currency)) {
      currencyOptions.unshift(state.currency);
    }

    container.innerHTML = `
      <div class="page-header">
        <div>
          <h1 class="page-title">สถิติ &amp; ตั้งค่าสมาชิกยิม</h1>
          <p class="page-subtitle">วิเคราะห์ต้นทุนเมมเบอร์ แยกสัดส่วนกีฬา ตั้งค่าสัญญา และสำรองข้อมูล</p>
        </div>
      </div>

      <div class="stack">
        <!-- Cost-per-Visit Trend Chart -->
        <section class="card" aria-labelledby="roi-trend-heading">
          <div class="card-header">
            <div>
              <h2 id="roi-trend-heading" class="card-title">แนวโน้มต้นทุนเฉลี่ยต่อครั้ง (Gym ROI Trend)</h2>
              <p class="card-subtitle">
                ${
                  roi.is_gym_member
                    ? `ต้นทุนสะสมรายเดือนของ ${escapeHtml(roi.gym_name)} (ยิ่งเข้ายิมสม่ำเสมอ กราฟยิ่งลดลง)`
                    : 'เปิดโหมดสมาชิกยิมด้านล่างเพื่อติดตามกราฟต้นทุนต่อครั้ง'
                }
              </p>
            </div>
            ${
              roi.is_gym_member && roi.current_cost_per_visit !== null
                ? `<span class="token-pill tabular-nums" data-venue="gym">ปัจจุบัน ${escapeHtml(formatCurrency(roi.current_cost_per_visit, roi.currency, 0))}/ครั้ง</span>`
                : ''
            }
          </div>

          ${
            roi.is_gym_member
              ? renderRoiTrendChartSvg(summary.monthly_trend, roi.target_cost_per_visit, roi.currency)
              : `
            <div class="empty-state">
              <p class="empty-state-title">กำลังใช้งานโหมดออกกำลังกายทั่วไป</p>
              <p class="empty-state-desc">หากต้องการดูกราฟต้นทุนต่อครั้งของสมาชิกยิม สามารถเปิดใช้งานได้ในฟอร์มตั้งค่าสมาชิกยิมด้านล่าง</p>
            </div>
          `
          }
        </section>

        <div class="bento-2col">
          <!-- Gym vs Non-Gym Split Card -->
          <section class="card" aria-labelledby="venue-split-heading">
            <div class="card-header">
              <div>
                <h2 id="venue-split-heading" class="card-title">สัดส่วนสถานที่ออกกำลังกาย</h2>
                <p class="card-subtitle tabular-nums">บันทึกทั้งหมด ${formatNumber(total)} ครั้ง</p>
              </div>
            </div>

            <div class="split-bar" role="img" aria-label="สัดส่วนในยิม ${gymPct}% และนอกยิม ${nonGymPct}%">
              <div class="split-seg-gym" style="width: ${total > 0 ? gymPct : 0}%;"></div>
              <div class="split-seg-non-gym" style="width: ${total > 0 ? nonGymPct : 0}%;"></div>
            </div>

            <div class="split-summary-grid">
              <div class="split-stat-card">
                <span class="token-pill" data-venue="gym">
                  ${iconSvg('icon-venue-gym', 'icon-sm')}
                  <span>สมาชิกยิม</span>
                </span>
                <div class="tabular-nums" style="font-size: var(--text-2xl); font-weight: var(--weight-bold); margin-top: 8px;">
                  ${formatNumber(overall.gym_workouts)} <span class="text-xs text-muted">ครั้ง</span>
                </div>
                <div class="text-xs text-muted tabular-nums">${gymPct}% ของทั้งหมด</div>
              </div>

              <div class="split-stat-card">
                <span class="token-pill" data-venue="non_gym">
                  ${iconSvg('icon-venue-non_gym', 'icon-sm')}
                  <span>นอกยิม / ทั่วไป</span>
                </span>
                <div class="tabular-nums" style="font-size: var(--text-2xl); font-weight: var(--weight-bold); margin-top: 8px;">
                  ${formatNumber(overall.non_gym_workouts)} <span class="text-xs text-muted">ครั้ง</span>
                </div>
                <div class="text-xs text-muted tabular-nums">${nonGymPct}% ของทั้งหมด</div>
              </div>
            </div>
          </section>

          <!-- 7-Category Breakdown Card -->
          <section class="card" aria-labelledby="cat-breakdown-heading">
            <div class="card-header">
              <div>
                <h2 id="cat-breakdown-heading" class="card-title">สถิติแยกตามประเภทกีฬา (7 ประเภท)</h2>
                <p class="card-subtitle">เปรียบเทียบความถี่พร้อมจำนวนครั้งในยิมและนอกยิม</p>
              </div>
            </div>

            <div class="cat-bar-list">
              ${fullCategories
                .map((item) => {
                  const cat = CATEGORY_MAP[item.category] || {
                    key: item.category,
                    label: item.category,
                    icon: 'icon-outdoor_sport',
                  };
                  return `
                    <div class="cat-bar-row" data-category="${escapeHtml(item.category)}">
                      <div class="cat-bar-top">
                        <span class="cat-bar-name">
                          ${iconSvg(cat.icon, 'icon-sm')}
                          <span>${escapeHtml(cat.label)}</span>
                        </span>
                        <span class="tabular-nums text-muted">
                          <strong>${formatNumber(item.total_count)}</strong> ครั้ง (${Math.round(item.percentage)}%)
                          ${
                            item.total_count > 0
                              ? ` • ยิม ${item.gym_count} / นอกยิม ${item.non_gym_count}`
                              : ''
                          }
                        </span>
                      </div>
                      <div class="cat-bar-track">
                        <div class="cat-bar-fill" style="width: ${Math.min(100, item.percentage)}%;"></div>
                      </div>
                    </div>
                  `;
                })
                .join('')}
            </div>
          </section>
        </div>

        <!-- Gym Membership Settings Form -->
        <section class="card" aria-labelledby="membership-settings-heading">
          <div class="card-header">
            <div>
              <h2 id="membership-settings-heading" class="card-title">ตั้งค่าสมาชิกยิมรายปี (ROI Mode)</h2>
              <p class="card-subtitle">ปรับค่าสมาชิก รอบสัญญา และเป้าหมายต้นทุนต่อครั้ง หรือปิดหากไม่ได้เป็นสมาชิกยิม</p>
            </div>
          </div>

          <form id="membership-form" class="form-stack">
            <div class="switch-row">
              <div>
                <div style="font-weight: var(--weight-semibold); font-size: var(--text-sm);">เปิดใช้งานการติดตามสมาชิกยิม (ROI Mode)</div>
                <div class="text-xs text-muted">ปิดได้ทุกเมื่อโดยไม่ลบประวัติการออกกำลังกายเดิม</div>
              </div>
              <button
                type="button"
                role="switch"
                id="toggle-gym-member"
                class="toggle-switch"
                aria-checked="${state.is_gym_member}"
                aria-label="เปิดหรือปิดโหมดสมาชิกยิม"
              >
                <span class="toggle-switch-knob"></span>
              </button>
            </div>

            <div class="form-grid-2">
              <div class="field">
                <label class="field-label" for="ms-gym-name">ชื่อฟิตเนส / ยิม</label>
                <input
                  id="ms-gym-name"
                  name="gym_name"
                  type="text"
                  maxlength="120"
                  required
                  class="input"
                  value="${escapeHtml(state.gym_name)}"
                  ${!state.is_gym_member ? 'disabled' : ''}
                />
              </div>

              <div class="form-grid-2">
                <div class="field">
                  <label class="field-label" for="ms-total-cost">ค่าสมาชิกรวมตลอดสัญญา</label>
                  <input
                    id="ms-total-cost"
                    name="total_cost"
                    type="number"
                    min="0"
                    step="any"
                    required
                    class="input tabular-nums"
                    value="${escapeHtml(state.total_cost)}"
                    ${!state.is_gym_member ? 'disabled' : ''}
                  />
                </div>
                <div class="field">
                  <label class="field-label" for="ms-currency">สกุลเงิน</label>
                  <select id="ms-currency" name="currency" class="select" ${!state.is_gym_member ? 'disabled' : ''}>
                    ${currencyOptions
                      .map(
                        (cur) =>
                          `<option value="${escapeHtml(cur)}" ${state.currency === cur ? 'selected' : ''}>${escapeHtml(cur)}</option>`
                      )
                      .join('')}
                  </select>
                </div>
              </div>
            </div>

            <div class="form-grid-2">
              <div class="field">
                <label class="field-label" for="ms-start-date">วันเริ่มสัญญา</label>
                <input
                  id="ms-start-date"
                  name="start_date"
                  type="date"
                  required
                  class="input"
                  value="${escapeHtml(state.start_date)}"
                  ${!state.is_gym_member ? 'disabled' : ''}
                />
              </div>
              <div class="field">
                <label class="field-label" for="ms-end-date">วันสิ้นสุดสัญญา</label>
                <input
                  id="ms-end-date"
                  name="end_date"
                  type="date"
                  required
                  class="input"
                  value="${escapeHtml(state.end_date)}"
                  ${!state.is_gym_member ? 'disabled' : ''}
                />
              </div>
            </div>

            <div class="field">
              <label class="field-label" for="ms-target-cost">เป้าหมายต้นทุนต่อครั้ง (ไม่บังคับ)</label>
              <input
                id="ms-target-cost"
                name="target_cost_per_visit"
                type="number"
                min="1"
                step="any"
                class="input tabular-nums"
                placeholder="เช่น 120"
                value="${escapeHtml(state.target_cost_per_visit)}"
                ${!state.is_gym_member ? 'disabled' : ''}
              />
              <span class="field-hint tabular-nums" id="ms-live-hint">${escapeHtml(computeLiveTargetHint())}</span>
            </div>

            <div>
              <button type="submit" class="btn btn-primary" ${state.savingMembership ? 'disabled' : ''}>
                ${state.savingMembership ? '<span class="spinner" aria-hidden="true"></span>' : ''}
                <span>บันทึกการตั้งค่าสมาชิก</span>
              </button>
            </div>
          </form>
        </section>

        <!-- Profile, Backup Export & Account -->
        <div class="bento-2col">
          <section class="card" aria-labelledby="profile-settings-heading">
            <div class="card-header">
              <div>
                <h2 id="profile-settings-heading" class="card-title">โปรไฟล์ผู้ใช้</h2>
                <p class="card-subtitle">${escapeHtml(user?.email || '')}</p>
              </div>
            </div>

            <form id="profile-form" class="form-stack">
              <div class="field">
                <label class="field-label" for="pf-display-name">ชื่อที่แสดง</label>
                <input
                  id="pf-display-name"
                  name="display_name"
                  type="text"
                  maxlength="100"
                  required
                  class="input"
                  value="${escapeHtml(user?.display_name || '')}"
                />
              </div>

              <div class="field">
                <label class="field-label" for="pf-timezone">เขตเวลา (Timezone)</label>
                <select id="pf-timezone" name="timezone" class="select">
                  ${
                    hasCustomTz
                      ? `<option value="${escapeHtml(user.timezone)}" selected>${escapeHtml(user.timezone)}</option>`
                      : ''
                  }
                  ${COMMON_TIMEZONES.map(
                    (tz) => `
                    <option value="${escapeHtml(tz.value)}" ${user?.timezone === tz.value ? 'selected' : ''}>
                      ${escapeHtml(tz.label)}
                    </option>
                  `
                  ).join('')}
                </select>
              </div>

              <button type="submit" class="btn btn-secondary" ${state.savingProfile ? 'disabled' : ''}>
                ${state.savingProfile ? '<span class="spinner" aria-hidden="true"></span>' : ''}
                <span>อัปเดตโปรไฟล์</span>
              </button>
            </form>
          </section>

          <section class="card" aria-labelledby="export-account-heading">
            <div class="card-header">
              <div>
                <h2 id="export-account-heading" class="card-title">สำรองข้อมูล &amp; บัญชี</h2>
                <p class="card-subtitle">ส่งออกประวัติทั้งหมดเป็นไฟล์ JSON หรือ CSV ที่เปิดใน Excel ได้ทันที</p>
              </div>
            </div>

            <div class="stack">
              <div class="row-inline">
                <button type="button" class="btn btn-secondary" id="btn-export-json" ${state.exportingJson ? 'disabled' : ''}>
                  ${
                    state.exportingJson
                      ? '<span class="spinner" aria-hidden="true"></span>'
                      : iconSvg('icon-download', 'icon-sm')
                  }
                  <span>ส่งออก JSON</span>
                </button>
                <button type="button" class="btn btn-secondary" id="btn-export-csv" ${state.exportingCsv ? 'disabled' : ''}>
                  ${
                    state.exportingCsv
                      ? '<span class="spinner" aria-hidden="true"></span>'
                      : iconSvg('icon-download', 'icon-sm')
                  }
                  <span>ส่งออก CSV (Excel)</span>
                </button>
              </div>

              <div class="divider"></div>

              <div class="row-between">
                <div>
                  <div style="font-weight: var(--weight-semibold); font-size: var(--text-sm);">ออกจากระบบ</div>
                  <div class="text-xs text-muted">ข้อมูลของคุณจะยังคงปลอดภัยบนคลาวด์</div>
                </div>
                <button type="button" class="btn btn-danger-outline btn-sm" id="btn-logout-stats">
                  ${iconSvg('icon-logout', 'icon-sm')}
                  <span>ออกจากระบบ</span>
                </button>
              </div>
            </div>
          </section>
        </div>
      </div>
    `;

    bindEvents();
  }

  function syncMembershipInputs() {
    const form = container.querySelector('#membership-form');
    if (!form) return;
    state.gym_name = form.querySelector('[name="gym_name"]')?.value ?? state.gym_name;
    state.total_cost = form.querySelector('[name="total_cost"]')?.value ?? state.total_cost;
    state.currency = form.querySelector('[name="currency"]')?.value ?? state.currency;
    state.start_date = form.querySelector('[name="start_date"]')?.value ?? state.start_date;
    state.end_date = form.querySelector('[name="end_date"]')?.value ?? state.end_date;
    state.target_cost_per_visit =
      form.querySelector('[name="target_cost_per_visit"]')?.value ?? state.target_cost_per_visit;
  }

  function bindEvents() {
    container.querySelector('#toggle-gym-member')?.addEventListener('click', () => {
      syncMembershipInputs();
      state.is_gym_member = !state.is_gym_member;
      draw();
    });

    const updateLiveHint = () => {
      syncMembershipInputs();
      const hintEl = container.querySelector('#ms-live-hint');
      if (hintEl) hintEl.textContent = computeLiveTargetHint();
    };
    container.querySelector('#ms-total-cost')?.addEventListener('input', updateLiveHint);
    container.querySelector('#ms-target-cost')?.addEventListener('input', updateLiveHint);
    container.querySelector('#ms-currency')?.addEventListener('change', updateLiveHint);

    container.querySelector('#membership-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      syncMembershipInputs();

      const totalCostNum = Number(state.total_cost);
      const targetRaw = String(state.target_cost_per_visit || '').trim();
      const targetNum = targetRaw ? Number(targetRaw) : null;

      if (!Number.isFinite(totalCostNum) || totalCostNum < 0) {
        showToast('ค่าสมาชิกต้องเป็นตัวเลขตั้งแต่ 0 ขึ้นไป', 'error');
        return;
      }
      if (targetNum !== null && (!Number.isFinite(targetNum) || targetNum <= 0)) {
        showToast('เป้าหมายต้นทุนต่อครั้งต้องมากกว่า 0', 'error');
        return;
      }
      if (state.end_date < state.start_date) {
        showToast('วันสิ้นสุดสัญญาต้องไม่ก่อนวันเริ่มสัญญา', 'error');
        return;
      }

      state.savingMembership = true;
      draw();

      try {
        await api.membership.update({
          is_gym_member: state.is_gym_member,
          gym_name: String(state.gym_name || 'My Gym').trim() || 'My Gym',
          total_cost: totalCostNum,
          currency: String(state.currency || 'THB').trim() || 'THB',
          start_date: state.start_date,
          end_date: state.end_date,
          target_cost_per_visit: targetNum,
          weekly_goal_days: membership.weekly_goal_days,
          planned_sessions: membership.planned_sessions || [],
          inactivity_alert_days: membership.inactivity_alert_days,
          rest_mode_until: membership.rest_mode_until,
        });
        showToast('บันทึกการตั้งค่าสมาชิกยิมเรียบร้อย!', 'success');
        await onRefresh();
      } catch (err) {
        showToast(err?.message || 'ไม่สามารถบันทึกการตั้งค่าสมาชิกได้', 'error');
        state.savingMembership = false;
        draw();
      }
    });

    container.querySelector('#profile-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.currentTarget);
      const displayName = String(fd.get('display_name') || '').trim();
      const timezone = String(fd.get('timezone') || 'Asia/Bangkok');
      if (!displayName) {
        showToast('กรุณากรอกชื่อที่แสดง', 'error');
        return;
      }

      state.savingProfile = true;
      draw();
      try {
        const updatedUser = await api.auth.updateMe({
          display_name: displayName,
          timezone,
        });
        showToast('อัปเดตโปรไฟล์เรียบร้อย!', 'success');
        onUserUpdated(updatedUser);
        await onRefresh();
      } catch (err) {
        showToast(err?.message || 'ไม่สามารถอัปเดตโปรไฟล์ได้', 'error');
        state.savingProfile = false;
        draw();
      }
    });

    container.querySelector('#btn-export-json')?.addEventListener('click', async () => {
      state.exportingJson = true;
      draw();
      try {
        await api.exportData.downloadJson();
        showToast('ดาวน์โหลดไฟล์สำรอง JSON เรียบร้อย!', 'success');
      } catch (err) {
        showToast(err?.message || 'ไม่สามารถส่งออกไฟล์ JSON ได้', 'error');
      } finally {
        state.exportingJson = false;
        draw();
      }
    });

    container.querySelector('#btn-export-csv')?.addEventListener('click', async () => {
      state.exportingCsv = true;
      draw();
      try {
        await api.exportData.downloadCsv();
        showToast('ดาวน์โหลดไฟล์ CSV เรียบร้อย!', 'success');
      } catch (err) {
        showToast(err?.message || 'ไม่สามารถส่งออกไฟล์ CSV ได้', 'error');
      } finally {
        state.exportingCsv = false;
        draw();
      }
    });

    container.querySelector('#btn-logout-stats')?.addEventListener('click', () => {
      onLogout();
    });
  }

  draw();
}

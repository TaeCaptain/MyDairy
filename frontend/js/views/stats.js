/**
 * Stats & Membership View (สถิติ & เมมเบอร์) — v2
 * - Member-switchable Inline SVG Cost-per-Visit Trend Chart (memberships_roi[i].monthly_trend)
 * - Gym vs Non-Gym Split stacked bar + counts
 * - 7-Category Breakdown horizontal progress bars with gym/non-gym split
 * - Multi-Membership Manager (Active & Archived comparison cards + Add/Edit Modal with Branches Tag Editor + Delete Confirmation)
 * - Saved Non-Gym Locations Manager ("สถานที่นอกยิมที่บันทึกไว้" via PUT /api/v1/membership)
 * - Profile Update (PATCH /api/v1/auth/me), Authenticated JSON/CSV Export, and Logout
 */

import { api } from '../api.js';
import { renderRoiTrendChartSvg } from '../charts.js';
import { CATEGORIES, CATEGORY_MAP, COMMON_CURRENCIES, COMMON_TIMEZONES } from '../constants.js';
import {
  filterMapLocations,
  findLocationPin,
  getSavedMapStyle,
  mountStatsWorkoutMap,
  openLocationPinModal,
  removeLocationPin,
  saveMapStyle,
  upsertLocationPin,
} from '../map.js';
import {
  addDaysISO,
  buildMembershipUpdatePayload,
  closeModal,
  escapeHtml,
  formatCurrency,
  formatNumber,
  formatThaiDate,
  getTodayISO,
  iconSvg,
  openModal,
  parseISODate,
  showToast,
} from '../utils.js';

function computeTargetVisitsHint({ totalCost, targetCost, currency, startDate, endDate }) {
  const cost = Number(totalCost);
  const target = Number(targetCost);
  if (cost > 0 && target > 0) {
    const visitsNeeded = Math.ceil(cost / target);
    let weeks = 52;
    const s = parseISODate(startDate);
    const e = parseISODate(endDate);
    if (s && e && e >= s) {
      const days = Math.max(1, Math.round((e - s) / 86400000) + 1);
      weeks = Math.max(1, days / 7);
    }
    const perWeek = (visitsNeeded / weeks).toFixed(1);
    return `ต้องเข้ายิมอย่างน้อย ${formatNumber(visitsNeeded)} ครั้ง (~${perWeek} ครั้ง/สัปดาห์) เพื่อให้ได้ต้นทุนไม่เกิน ${formatCurrency(target, currency, 0)}/ครั้ง`;
  }
  return 'ใส่ "เป้าหมายต้นทุนต่อครั้ง" เพื่อดูจำนวนครั้งที่ต้องเข้ายิมแบบเรียลไทม์';
}

export function renderStatsView(container, ctx) {
  const {
    summary,
    membership,
    memberships = [],
    user,
    consumePendingAction,
    onRefresh,
    onUserUpdated,
    onLogout,
  } = ctx;

  const allMemberships =
    memberships.length > 0 ? memberships : membership?.memberships || [];
  const membershipsRoi = Array.isArray(summary?.memberships_roi)
    ? summary.memberships_roi
    : [];
  const roiById = new Map(membershipsRoi.map((r) => [r.membership_id, r]));

  const defaultChartMemberId =
    membershipsRoi.find((r) => r.is_active)?.membership_id ||
    membershipsRoi[0]?.membership_id ||
    null;

  const state = {
    selectedChartMemberId: defaultChartMemberId,
    memberFilter: 'active', // 'active' | 'archived' | 'all'
    mapVenueFilter: 'all', // 'all' | 'gym' | 'non_gym'
    mapCategoryFilter: '',
    mapMembershipFilter: '',
    mapStyle: getSavedMapStyle(),
    savingLocation: false,
    savingProfile: false,
    exportingJson: false,
    exportingCsv: false,
  };

  let activeWorkoutMap = null;

  function destroyWorkoutMap() {
    if (activeWorkoutMap) {
      activeWorkoutMap.destroy();
      activeWorkoutMap = null;
    }
  }

  async function saveLocationPin(pinData, previousName = null) {
    const existingPins = Array.isArray(membership?.location_pins)
      ? membership.location_pins
      : [];
    const nextPins = upsertLocationPin(existingPins, pinData, previousName);
    await api.membership.update(
      buildMembershipUpdatePayload(membership, { location_pins: nextPins })
    );
    showToast(`ปักหมุด '${pinData.name}' เรียบร้อยแล้ว`, 'success');
    await onRefresh();
  }

  async function deleteLocationPinByName(name) {
    const existingPins = Array.isArray(membership?.location_pins)
      ? membership.location_pins
      : [];
    const nextPins = removeLocationPin(existingPins, name);
    await api.membership.update(
      buildMembershipUpdatePayload(membership, { location_pins: nextPins })
    );
    showToast(`ลบหมุด '${name}' เรียบร้อยแล้ว`, 'info');
    await onRefresh();
  }

  function openPinModalForPlace({ name = '', latitude = null, longitude = null, address = null } = {}) {
    const savedPin = findLocationPin(membership?.location_pins, name);
    const hasSavedPin = Boolean(savedPin);
    const resolvedLat = latitude !== null && latitude !== undefined ? latitude : savedPin?.latitude ?? null;
    const resolvedLng = longitude !== null && longitude !== undefined ? longitude : savedPin?.longitude ?? null;
    const resolvedAddress = address || savedPin?.address || null;
    const prevName = savedPin?.name || null;

    openLocationPinModal({
      title: hasSavedPin ? `แก้ไขหมุด — ${savedPin.name}` : name ? `ปักหมุด — ${name}` : 'ปักหมุดสถานที่ออกกำลังกาย',
      initialName: savedPin?.name || name || '',
      initialLat: resolvedLat,
      initialLng: resolvedLng,
      initialAddress: resolvedAddress,
      allowDelete: hasSavedPin,
      onSave: async (pin) => {
        await saveLocationPin(pin, prevName);
      },
      onDelete: hasSavedPin
        ? async (targetName) => {
            await deleteLocationPinByName(targetName || prevName);
          }
        : null,
    });
  }

  // If there are no active memberships but archived ones exist, show 'all' by default
  if (
    allMemberships.length > 0 &&
    !allMemberships.some((m) => m.is_active)
  ) {
    state.memberFilter = 'all';
  }

  function openMemberModal(existing = null) {
    const isEdit = Boolean(existing);
    const todayIso = getTodayISO(user?.timezone);
    const defaultEndIso = addDaysISO(todayIso, 364);

    let isActive = isEdit ? Boolean(existing.is_active) : true;
    let locations = isEdit && Array.isArray(existing.locations) ? [...existing.locations] : [];

    const initialCurrency = existing?.currency || 'THB';
    const currencyOptions = [...COMMON_CURRENCIES];
    if (initialCurrency && !currencyOptions.includes(initialCurrency)) {
      currencyOptions.unshift(initialCurrency);
    }

    const initialCost = existing?.total_cost ?? 18000;
    const initialStart = existing?.start_date || todayIso;
    const initialEnd = existing?.end_date || defaultEndIso;
    const initialTarget =
      existing?.target_cost_per_visit !== null && existing?.target_cost_per_visit !== undefined
        ? String(existing.target_cost_per_visit)
        : '';
    const initialDefaultCat = existing?.default_category || '';

    openModal({
      title: isEdit ? `แก้ไขสมาชิก — ${existing.name}` : 'เพิ่มสมาชิกยิมใหม่',
      bodyHtml: `
        <form id="member-modal-form" class="form-stack">
          <div class="field">
            <label class="field-label" for="mm-name">ชื่อสมาชิก / ฟิตเนส</label>
            <input
              id="mm-name"
              name="name"
              type="text"
              maxlength="120"
              required
              class="input"
              placeholder="เช่น Fitness First 1 ปี, Stonegoat Climbing"
              value="${escapeHtml(existing?.name || '')}"
            />
          </div>

          <div class="form-grid-2">
            <div class="field">
              <label class="field-label" for="mm-total-cost">ค่าสมาชิกทั้งหมด</label>
              <input
                id="mm-total-cost"
                name="total_cost"
                type="number"
                min="0"
                step="any"
                required
                class="input tabular-nums"
                value="${escapeHtml(initialCost)}"
              />
            </div>
            <div class="field">
              <label class="field-label" for="mm-currency">สกุลเงิน</label>
              <select id="mm-currency" name="currency" class="select">
                ${currencyOptions
                  .map(
                    (cur) =>
                      `<option value="${escapeHtml(cur)}" ${initialCurrency === cur ? 'selected' : ''}>${escapeHtml(cur)}</option>`
                  )
                  .join('')}
              </select>
            </div>
          </div>

          <div class="form-grid-2">
            <div class="field">
              <label class="field-label" for="mm-start-date">วันเริ่มสัญญา</label>
              <input
                id="mm-start-date"
                name="start_date"
                type="date"
                required
                class="input"
                value="${escapeHtml(initialStart)}"
              />
            </div>
            <div class="field">
              <label class="field-label" for="mm-end-date">วันสิ้นสุดสัญญา</label>
              <input
                id="mm-end-date"
                name="end_date"
                type="date"
                required
                class="input"
                value="${escapeHtml(initialEnd)}"
              />
            </div>
          </div>

          <div class="form-grid-2">
            <div class="field">
              <label class="field-label" for="mm-target-cost">เป้าหมายต้นทุน/ครั้ง (ไม่บังคับ)</label>
              <input
                id="mm-target-cost"
                name="target_cost_per_visit"
                type="number"
                min="1"
                step="any"
                class="input tabular-nums"
                placeholder="เช่น 200"
                value="${escapeHtml(initialTarget)}"
              />
            </div>
            <div class="field">
              <label class="field-label" for="mm-default-cat">ประเภทกีฬาเริ่มต้น</label>
              <select id="mm-default-cat" name="default_category" class="select">
                <option value="" ${!initialDefaultCat ? 'selected' : ''}>ไม่ระบุ</option>
                ${CATEGORIES.map(
                  (cat) => `
                  <option value="${escapeHtml(cat.key)}" ${initialDefaultCat === cat.key ? 'selected' : ''}>
                    ${escapeHtml(cat.label)}
                  </option>
                `
                ).join('')}
              </select>
            </div>
          </div>

          <div class="target-hint-box tabular-nums" id="mm-live-hint">
            ${escapeHtml(
              computeTargetVisitsHint({
                totalCost: initialCost,
                targetCost: initialTarget,
                currency: initialCurrency,
                startDate: initialStart,
                endDate: initialEnd,
              })
            )}
          </div>

          <div class="field">
            <label class="field-label" for="mm-branch-input">สาขา / สถานที่ของสมาชิกนี้</label>
            <div class="inline-add-row">
              <input
                id="mm-branch-input"
                type="text"
                maxlength="120"
                class="input"
                placeholder="เช่น สาขาพระราม 9, อโศก, สยาม"
              />
              <button type="button" class="btn btn-secondary" id="mm-branch-add-btn">+ เพิ่ม</button>
            </div>
            <div class="removable-chips-wrap" id="mm-branches-list"></div>
          </div>

          <div class="switch-row">
            <div>
              <div style="font-weight: var(--weight-semibold); font-size: var(--text-sm);">สถานะสมาชิก (ใช้งานอยู่)</div>
              <div class="text-xs text-muted">ปิดเพื่อเก็บถาวร (Archive) — ซ่อนจากหน้าเช็กอินแต่เก็บประวัติไว้ครบ</div>
            </div>
            <button
              type="button"
              role="switch"
              id="mm-active-switch"
              class="toggle-switch"
              aria-checked="${isActive}"
              aria-label="สถานะการใช้งานสมาชิก"
            >
              <span class="toggle-switch-knob"></span>
            </button>
          </div>

          <div class="modal-footer">
            <button type="button" class="btn btn-secondary" data-modal-cancel>ยกเลิก</button>
            <button type="submit" class="btn btn-primary" id="mm-submit-btn">บันทึกสมาชิก</button>
          </div>
        </form>
      `,
      onMount(panel) {
        panel.querySelector('[data-modal-cancel]')?.addEventListener('click', closeModal);

        const costInput = panel.querySelector('#mm-total-cost');
        const targetInput = panel.querySelector('#mm-target-cost');
        const curSelect = panel.querySelector('#mm-currency');
        const startInput = panel.querySelector('#mm-start-date');
        const endInput = panel.querySelector('#mm-end-date');
        const hintEl = panel.querySelector('#mm-live-hint');

        const updateHint = () => {
          if (!hintEl) return;
          hintEl.textContent = computeTargetVisitsHint({
            totalCost: costInput?.value,
            targetCost: targetInput?.value,
            currency: curSelect?.value || 'THB',
            startDate: startInput?.value,
            endDate: endInput?.value,
          });
        };

        costInput?.addEventListener('input', updateHint);
        targetInput?.addEventListener('input', updateHint);
        curSelect?.addEventListener('change', updateHint);
        startInput?.addEventListener('change', updateHint);
        endInput?.addEventListener('change', updateHint);

        // Inline Branches Tag Editor
        const branchInput = panel.querySelector('#mm-branch-input');
        const branchAddBtn = panel.querySelector('#mm-branch-add-btn');
        const branchesListEl = panel.querySelector('#mm-branches-list');

        const renderBranchChips = () => {
          if (!branchesListEl) return;
          if (locations.length === 0) {
            branchesListEl.innerHTML = `<span class="text-xs text-muted">ยังไม่มีสาขา — พิมพ์ชื่อสาขาด้านบนแล้วกด "+ เพิ่ม"</span>`;
            return;
          }
          branchesListEl.innerHTML = locations
            .map(
              (loc, idx) => `
              <span class="chip-removable" data-venue="gym">
                <span>${escapeHtml(loc)}</span>
                <button
                  type="button"
                  class="chip-remove-x"
                  data-remove-branch-idx="${idx}"
                  aria-label="ลบสาขา ${escapeHtml(loc)}"
                >×</button>
              </span>
            `
            )
            .join('');

          branchesListEl.querySelectorAll('[data-remove-branch-idx]').forEach((btn) => {
            btn.addEventListener('click', () => {
              const idx = Number(btn.getAttribute('data-remove-branch-idx'));
              locations = locations.filter((_, i) => i !== idx);
              renderBranchChips();
            });
          });
        };

        const addBranchFromInput = () => {
          const val = String(branchInput?.value || '').trim();
          if (!val) return;
          if (locations.length >= 50) {
            showToast('เพิ่มสาขาได้สูงสุด 50 รายการต่อสมาชิก', 'error');
            return;
          }
          if (locations.some((l) => l.toLowerCase() === val.toLowerCase())) {
            showToast('มีชื่อสาขานี้อยู่แล้ว', 'info');
            if (branchInput) branchInput.value = '';
            return;
          }
          locations.push(val.slice(0, 120));
          if (branchInput) {
            branchInput.value = '';
            branchInput.focus();
          }
          renderBranchChips();
        };

        branchAddBtn?.addEventListener('click', addBranchFromInput);
        branchInput?.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            addBranchFromInput();
          }
        });
        renderBranchChips();

        // Active / Archive Toggle Switch
        const activeSwitch = panel.querySelector('#mm-active-switch');
        activeSwitch?.addEventListener('click', () => {
          isActive = !isActive;
          activeSwitch.setAttribute('aria-checked', String(isActive));
        });

        // Submit Form
        panel.querySelector('#member-modal-form')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          // Also include any pending text left in the branch input if user forgot to click "+ เพิ่ม"
          const pendingBranch = String(branchInput?.value || '').trim();
          if (
            pendingBranch &&
            locations.length < 50 &&
            !locations.some((l) => l.toLowerCase() === pendingBranch.toLowerCase())
          ) {
            locations.push(pendingBranch.slice(0, 120));
          }

          const fd = new FormData(e.currentTarget);
          const name = String(fd.get('name') || '').trim();
          const totalCost = Number(fd.get('total_cost'));
          const currency = String(fd.get('currency') || 'THB').trim() || 'THB';
          const startDate = String(fd.get('start_date') || '');
          const endDate = String(fd.get('end_date') || '');
          const targetRaw = String(fd.get('target_cost_per_visit') || '').trim();
          const targetCost = targetRaw ? Number(targetRaw) : null;
          const defaultCat = String(fd.get('default_category') || '').trim() || null;

          if (!name) {
            showToast('กรุณากรอกชื่อสมาชิก / ฟิตเนส', 'error');
            return;
          }
          if (!Number.isFinite(totalCost) || totalCost < 0) {
            showToast('ค่าสมาชิกต้องเป็นตัวเลขตั้งแต่ 0 ขึ้นไป', 'error');
            return;
          }
          if (targetCost !== null && (!Number.isFinite(targetCost) || targetCost <= 0)) {
            showToast('เป้าหมายต้นทุนต่อครั้งต้องมากกว่า 0', 'error');
            return;
          }
          if (!startDate || !endDate || endDate < startDate) {
            showToast('วันสิ้นสุดสัญญาต้องไม่ก่อนวันเริ่มสัญญา', 'error');
            return;
          }

          const payload = {
            name,
            total_cost: totalCost,
            currency,
            start_date: startDate,
            end_date: endDate,
            target_cost_per_visit: targetCost,
            default_category: defaultCat,
            locations,
            is_active: isActive,
          };

          const submitBtn = panel.querySelector('#mm-submit-btn');
          if (submitBtn) submitBtn.disabled = true;
          try {
            if (isEdit) {
              await api.memberships.update(existing.id, payload);
              showToast(`อัปเดตสมาชิก '${name}' เรียบร้อย!`, 'success');
            } else {
              await api.memberships.create(payload);
              showToast(`เพิ่มสมาชิก '${name}' เรียบร้อย!`, 'success');
            }
            closeModal();
            await onRefresh();
          } catch (err) {
            showToast(err?.message || 'ไม่สามารถบันทึกสมาชิกได้', 'error');
            if (submitBtn) submitBtn.disabled = false;
          }
        });
      },
    });
  }

  function openDeleteMemberModal(member) {
    openModal({
      title: 'ยืนยันการลบสมาชิกยิม',
      bodyHtml: `
        <p class="text-sm text-secondary" style="margin: 0;">
          คุณต้องการลบสัญญา <strong>${escapeHtml(member.name)}</strong> ใช่หรือไม่?
          การ์ดสมาชิกนี้จะถูกลบออก แต่ประวัติการเช็กอินเดิมทั้งหมดจะยังคงถูกเก็บไว้อย่างปลอดภัยในปฏิทิน
        </p>
        <div class="modal-footer">
          <button type="button" class="btn btn-secondary" data-modal-cancel>ยกเลิก</button>
          <button type="button" class="btn btn-danger-outline" id="btn-confirm-del-member">ลบสมาชิกนี้</button>
        </div>
      `,
      onMount(panel) {
        panel.querySelector('[data-modal-cancel]')?.addEventListener('click', closeModal);
        panel.querySelector('#btn-confirm-del-member')?.addEventListener('click', async (e) => {
          const btn = e.currentTarget;
          btn.disabled = true;
          try {
            await api.memberships.remove(member.id);
            closeModal();
            showToast(`ลบสมาชิก '${member.name}' เรียบร้อยแล้ว`, 'success');
            await onRefresh();
          } catch (err) {
            showToast(err?.message || 'ไม่สามารถลบสมาชิกได้', 'error');
            btn.disabled = false;
          }
        });
      },
    });
  }

  function renderMemberCardHtml(member) {
    const roi = roiById.get(member.membership_id || member.id);
    const currency = member.currency || 'THB';
    const visits = roi?.gym_visits_in_period ?? 0;
    const costPerVisit = roi?.current_cost_per_visit ?? null;
    const targetVisits = roi?.target_visits_needed ?? null;
    const daysRemaining = roi?.days_remaining ?? 0;
    const progressPct =
      roi?.visit_progress_pct !== null && roi?.visit_progress_pct !== undefined
        ? Math.min(100, Math.max(0, Number(roi.visit_progress_pct)))
        : Math.min(100, Math.max(0, Number(roi?.time_progress_pct || 0)));
    const onTarget =
      member.target_cost_per_visit &&
      costPerVisit !== null &&
      costPerVisit <= member.target_cost_per_visit;
    const defaultCat = member.default_category ? CATEGORY_MAP[member.default_category] : null;
    const branches = Array.isArray(member.locations) ? member.locations : [];

    return `
      <article class="member-card ${member.is_active ? '' : 'is-archived'}">
        <div class="member-card-top">
          <div class="member-card-heading">
            <h3 class="member-card-title">${escapeHtml(member.name)}</h3>
            <div class="member-card-badges">
              <span class="member-status-badge ${member.is_active ? 'is-active' : 'is-archived'}">
                ${member.is_active ? 'ใช้งานอยู่' : 'เก็บถาวร'}
              </span>
              ${
                defaultCat
                  ? `<span class="token-pill" data-category="${escapeHtml(defaultCat.key)}" style="padding: 1px 7px; font-size: 11px;">
                      ${iconSvg(defaultCat.icon, 'icon-sm')}
                      <span>${escapeHtml(defaultCat.shortLabel)}</span>
                    </span>`
                  : ''
              }
            </div>
          </div>

          <div class="member-card-actions">
            <button type="button" class="btn btn-ghost btn-sm" data-edit-member="${escapeHtml(member.id)}" aria-label="แก้ไข ${escapeHtml(member.name)}">
              ${iconSvg('icon-edit', 'icon-sm')}
              <span>แก้ไข</span>
            </button>
            <button type="button" class="btn btn-ghost btn-sm" style="color: var(--status-danger-fg);" data-delete-member="${escapeHtml(member.id)}" aria-label="ลบ ${escapeHtml(member.name)}">
              ลบ
            </button>
          </div>
        </div>

        <div class="member-kpi-row tabular-nums">
          <div class="roi-stat-item">
            <div class="roi-stat-label">ต้นทุน/ครั้ง</div>
            <div class="roi-stat-value ${onTarget ? 'text-success' : ''}">
              ${costPerVisit !== null ? escapeHtml(formatCurrency(costPerVisit, currency, 0)) : 'ยังไม่มี'}
            </div>
            <div class="roi-stat-sub">
              ${member.target_cost_per_visit ? `เป้า ${escapeHtml(formatCurrency(member.target_cost_per_visit, currency, 0))}` : 'ยังไม่ตั้งเป้า'}
            </div>
          </div>

          <div class="roi-stat-item">
            <div class="roi-stat-label">เข้ายิมแล้ว</div>
            <div class="roi-stat-value">${formatNumber(visits)} ครั้ง</div>
            <div class="roi-stat-sub">
              ${targetVisits ? `/ ${formatNumber(targetVisits)} เป้า` : 'ในรอบสัญญา'}
            </div>
          </div>

          <div class="roi-stat-item">
            <div class="roi-stat-label">คงเหลือ</div>
            <div class="roi-stat-value ${daysRemaining === 0 ? 'text-muted' : ''}">
              ${daysRemaining > 0 ? `${formatNumber(daysRemaining)} วัน` : 'สิ้นสุดแล้ว'}
            </div>
            <div class="roi-stat-sub">
              ${Math.round(progressPct)}%
            </div>
          </div>
        </div>

        <div>
          <div class="progress-track member-progress-track" role="progressbar" aria-valuenow="${Math.round(progressPct)}" aria-valuemin="0" aria-valuemax="100">
            <div class="progress-fill" style="width: ${progressPct.toFixed(1)}%;"></div>
          </div>
          <div class="progress-captions tabular-nums">
            <span>
              ${escapeHtml(formatThaiDate(member.start_date, { includeWeekday: false }))} – ${escapeHtml(formatThaiDate(member.end_date, { includeWeekday: false }))}
            </span>
            <strong>${escapeHtml(formatCurrency(member.total_cost, currency, 0))}</strong>
          </div>
        </div>

        <div class="member-branches-row">
          <span class="text-xs text-muted" style="font-weight: var(--weight-semibold);">สาขา/สถานที่:</span>
          ${
            branches.length > 0
              ? branches
                  .map((b) => {
                    const pinned = Boolean(findLocationPin(membership?.location_pins, b));
                    return `
                      <button
                        type="button"
                        class="branch-tag branch-pin-tag ${pinned ? 'is-pinned' : ''}"
                        data-pin-place="${escapeHtml(b)}"
                        title="${pinned ? `แก้ไขหมุดของ ${escapeHtml(b)}` : `ปักหมุดพิกัดของ ${escapeHtml(b)}`}"
                      >
                        <span class="pin-indicator" aria-hidden="true">${pinned ? '📍' : '📌'}</span>
                        <span>${escapeHtml(b)}</span>
                      </button>
                    `;
                  })
                  .join('')
              : `<span class="text-xs text-muted">ยังไม่ได้เพิ่มสาขา</span>`
          }
        </div>
      </article>
    `;
  }

  function draw() {
    destroyWorkoutMap();

    const overall = summary.overall_stats;
    const total = overall.total_workouts || 0;
    const gymPct = total > 0 ? Math.round((overall.gym_workouts / total) * 100) : 0;
    const nonGymPct = total > 0 ? 100 - gymPct : 0;

    const mapLocations = Array.isArray(summary?.map_locations) ? summary.map_locations : [];
    const unpinnedLocations = Array.isArray(summary?.unpinned_locations)
      ? summary.unpinned_locations
      : [];
    const filteredMapLocations = filterMapLocations(mapLocations, {
      venue: state.mapVenueFilter,
      category: state.mapCategoryFilter,
      membershipId: state.mapMembershipFilter,
    });
    const hasMapFilterActive =
      state.mapVenueFilter !== 'all' ||
      Boolean(state.mapCategoryFilter) ||
      Boolean(state.mapMembershipFilter);

    const selectedChartRoi =
      membershipsRoi.find((r) => r.membership_id === state.selectedChartMemberId) ||
      membershipsRoi[0] ||
      null;

    // Ensure all 7 categories are visible in breakdown (sorted by count desc)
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

    const activeCount = allMemberships.filter((m) => m.is_active).length;
    const archivedCount = allMemberships.length - activeCount;
    const visibleMemberships = allMemberships.filter((m) => {
      if (state.memberFilter === 'active') return m.is_active;
      if (state.memberFilter === 'archived') return !m.is_active;
      return true;
    });

    const savedNonGymLocations = Array.isArray(membership?.saved_locations)
      ? membership.saved_locations
      : [];

    const hasCustomTz =
      user?.timezone && !COMMON_TIMEZONES.some((tz) => tz.value === user.timezone);

    container.innerHTML = `
      <div class="page-header">
        <div>
          <h1 class="page-title">สถิติ &amp; จัดการสมาชิกยิม</h1>
          <p class="page-subtitle">วิเคราะห์ต้นทุนแต่ละสมาชิก แยกสัดส่วนกีฬา จัดการสาขา/สถานที่ และสำรองข้อมูล</p>
        </div>
      </div>

      <div class="stack">
        <!-- Interactive Workout Locations Map (v2.2) -->
        <section class="card" id="workout-map-card" aria-labelledby="workout-map-heading">
          <div class="card-header workout-map-header">
            <div>
              <div class="row-inline">
                <h2 id="workout-map-heading" class="card-title">🗺️ แผนที่สถานที่ออกกำลังกาย</h2>
                <span class="token-pill tabular-nums" data-venue="gym">
                  ${formatNumber(filteredMapLocations.length)}${hasMapFilterActive ? ` / ${formatNumber(mapLocations.length)}` : ''} หมุด
                </span>
              </div>
              <p class="card-subtitle">สำรวจพิกัดยิมและสถานที่ออกกำลังกายทั้งหมด พร้อมจำนวนครั้งที่เช็กอิน</p>
            </div>

            <div class="workout-map-header-actions">
              <div class="map-style-toggle" role="group" aria-label="เลือกสไตล์แผนที่">
                <button
                  type="button"
                  class="map-style-btn ${state.mapStyle === 'clean' ? 'is-active' : ''}"
                  data-map-style="clean"
                  aria-pressed="${state.mapStyle === 'clean'}"
                >Clean Light</button>
                <button
                  type="button"
                  class="map-style-btn ${state.mapStyle === 'osm' ? 'is-active' : ''}"
                  data-map-style="osm"
                  aria-pressed="${state.mapStyle === 'osm'}"
                >OSM มาตรฐาน</button>
              </div>
              <button type="button" class="btn btn-secondary btn-sm" id="btn-map-add-pin" style="min-height: 36px;">
                <span aria-hidden="true">📍</span>
                <span>ปักหมุดใหม่</span>
              </button>
            </div>
          </div>

          <div class="map-filter-bar" role="region" aria-label="ตัวกรองแผนที่สถานที่ออกกำลังกาย">
            <div class="pill-group map-venue-pills" role="group" aria-label="กรองตามสถานที่">
              <button
                type="button"
                class="filter-pill ${state.mapVenueFilter === 'all' ? 'is-active' : ''}"
                data-map-venue="all"
              >ทั้งหมด</button>
              <button
                type="button"
                class="filter-pill ${state.mapVenueFilter === 'gym' ? 'is-active' : ''}"
                data-map-venue="gym"
              >ในยิม</button>
              <button
                type="button"
                class="filter-pill ${state.mapVenueFilter === 'non_gym' ? 'is-active' : ''}"
                data-map-venue="non_gym"
              >นอกยิม</button>
            </div>

            <div class="map-filter-selects">
              <label for="map-filter-category" class="sr-only">กรองตามประเภทกีฬา</label>
              <select id="map-filter-category" class="select">
                <option value="">ทุกประเภทกีฬา</option>
                ${CATEGORIES.map(
                  (cat) => `
                  <option value="${escapeHtml(cat.key)}" ${state.mapCategoryFilter === cat.key ? 'selected' : ''}>
                    ${escapeHtml(cat.label)}
                  </option>
                `
                ).join('')}
              </select>

              ${
                allMemberships.length > 0
                  ? `
                <label for="map-filter-member" class="sr-only">กรองตามสมาชิกยิม</label>
                <select id="map-filter-member" class="select">
                  <option value="">ทุกสมาชิก</option>
                  ${allMemberships
                    .map(
                      (m) => `
                    <option value="${escapeHtml(m.id)}" ${state.mapMembershipFilter === m.id ? 'selected' : ''}>
                      ${escapeHtml(m.name)}
                    </option>
                  `
                    )
                    .join('')}
                </select>
              `
                  : ''
              }
            </div>
          </div>

          <div class="workout-map-stage">
            <div id="stats-workout-map" class="workout-map-canvas" role="region" aria-label="แผนที่แสดงหมุดสถานที่ออกกำลังกาย"></div>
            <div id="stats-workout-map-offline" class="map-offline-wrap" hidden></div>
          </div>

          <div class="map-legend-row">
            <span class="map-legend-item"><span class="map-legend-dot is-gym"></span>ในยิม</span>
            <span class="map-legend-item"><span class="map-legend-dot is-non-gym"></span>นอกยิม</span>
            <span class="map-legend-item"><span class="map-legend-dot is-both"></span>ทั้งสองแบบ</span>
            <span class="map-legend-item"><span class="map-legend-dot is-empty"></span>หมุดที่บันทึกไว้ (0 ครั้ง)</span>
          </div>

          ${
            mapLocations.length === 0
              ? `
            <div class="map-empty-hint" role="status">
              <span>ยังไม่มีสถานที่ที่ปักหมุดบนแผนที่ — กดปุ่มด้านล่างหรือแตะชื่อสถานที่ที่ยังไม่ปักหมุดเพื่อเริ่มต้น</span>
            </div>
          `
              : filteredMapLocations.length === 0
                ? `
            <div class="map-empty-hint" role="status">
              <span>ไม่พบหมุดที่ตรงกับตัวกรองที่เลือก</span>
              <button type="button" class="btn-link-sm" id="btn-map-reset-filters">ล้างตัวกรอง</button>
            </div>
          `
                : ''
          }

          ${
            unpinnedLocations.length > 0
              ? `
            <div class="unpinned-strip" aria-label="สถานที่จากประวัติที่ยังไม่ได้ปักหมุด">
              <div class="unpinned-strip-head">
                <strong class="unpinned-strip-title">📍 สถานที่จากประวัติที่ยังไม่ได้ปักหมุด</strong>
                <span class="text-xs text-muted">แตะเพื่อปักหมุดให้แสดงบนแผนที่ทันที</span>
              </div>
              <div class="unpinned-chips-wrap">
                ${unpinnedLocations
                  .map(
                    (loc) => `
                  <button
                    type="button"
                    class="unpinned-chip tabular-nums"
                    data-unpinned-place="${escapeHtml(loc.name)}"
                  >
                    <span aria-hidden="true">📍</span>
                    <span>ปักหมุด ${escapeHtml(loc.name)} (${formatNumber(loc.total_visits)} ครั้ง)</span>
                  </button>
                `
                  )
                  .join('')}
              </div>
            </div>
          `
              : ''
          }
        </section>

        <!-- Member-Switchable Cost-per-Visit Trend Chart -->
        <section class="card" aria-labelledby="roi-trend-heading">
          <div class="card-header">
            <div>
              <h2 id="roi-trend-heading" class="card-title">แนวโน้มต้นทุนเฉลี่ยต่อครั้ง (Gym ROI Trend)</h2>
              <p class="card-subtitle">
                ${
                  selectedChartRoi
                    ? `ต้นทุนสะสมรายเดือนของ ${escapeHtml(selectedChartRoi.name)} (ยิ่งเข้ายิมสม่ำเสมอ กราฟยิ่งลดลง)`
                    : 'เพิ่มสมาชิกยิมด้านล่างเพื่อติดตามกราฟต้นทุนต่อครั้ง'
                }
              </p>
            </div>
            ${
              selectedChartRoi && selectedChartRoi.current_cost_per_visit !== null
                ? `<span class="token-pill tabular-nums" data-venue="gym">ปัจจุบัน ${escapeHtml(formatCurrency(selectedChartRoi.current_cost_per_visit, selectedChartRoi.currency, 0))}/ครั้ง</span>`
                : ''
            }
          </div>

          ${
            membershipsRoi.length > 1
              ? `
            <div class="h-scroll-strip member-switcher-strip" role="tablist" aria-label="เลือกสมาชิกเพื่อดูกราฟ ROI">
              ${membershipsRoi
                .map((m) => {
                  const isSelected = m.membership_id === selectedChartRoi?.membership_id;
                  return `
                    <button
                      type="button"
                      role="tab"
                      aria-selected="${isSelected}"
                      class="member-switch-pill ${isSelected ? 'is-active' : ''}"
                      data-chart-member-id="${escapeHtml(m.membership_id)}"
                    >
                      ${iconSvg('icon-venue-gym', 'icon-sm')}
                      <span>${escapeHtml(m.name)}${m.is_active ? '' : ' (เก็บถาวร)'}</span>
                    </button>
                  `;
                })
                .join('')}
            </div>
          `
              : ''
          }

          ${
            selectedChartRoi
              ? renderRoiTrendChartSvg(
                  selectedChartRoi.monthly_trend,
                  selectedChartRoi.target_cost_per_visit,
                  selectedChartRoi.currency
                )
              : `
            <div class="empty-state">
              <p class="empty-state-title">ยังไม่มีสมาชิกยิมสำหรับแสดงกราฟ</p>
              <p class="empty-state-desc">กด "+ เพิ่ม Member" ด้านล่างเพื่อเริ่มติดตามต้นทุนเฉลี่ยต่อครั้ง</p>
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

        <!-- Multi-Membership Manager -->
        <section class="card" id="memberships-section" aria-labelledby="memberships-heading">
          <div class="card-header">
            <div>
              <div class="row-inline">
                <h2 id="memberships-heading" class="card-title">สมาชิกยิมทั้งหมด</h2>
                <span class="token-pill tabular-nums" data-venue="gym">${formatNumber(allMemberships.length)} ใบ</span>
              </div>
              <p class="card-subtitle">เปรียบเทียบความคุ้มค่าของสมาชิกแต่ละแห่ง พร้อมจัดการสาขาและสถานะสัญญา</p>
            </div>
            <button type="button" class="btn btn-primary btn-sm" id="btn-add-member" style="min-height: 40px;">
              ${iconSvg('icon-plus', 'icon-sm')}
              <span>เพิ่ม Member</span>
            </button>
          </div>

          ${
            archivedCount > 0
              ? `
            <div class="pill-group" style="margin-bottom: var(--space-4);" role="group" aria-label="กรองสถานะสมาชิก">
              <button type="button" class="filter-pill ${state.memberFilter === 'active' ? 'is-active' : ''}" data-member-filter="active">
                กำลังใช้งาน (${formatNumber(activeCount)})
              </button>
              <button type="button" class="filter-pill ${state.memberFilter === 'archived' ? 'is-active' : ''}" data-member-filter="archived">
                เก็บถาวร (${formatNumber(archivedCount)})
              </button>
              <button type="button" class="filter-pill ${state.memberFilter === 'all' ? 'is-active' : ''}" data-member-filter="all">
                ทั้งหมด (${formatNumber(allMemberships.length)})
              </button>
            </div>
          `
              : ''
          }

          ${
            allMemberships.length === 0
              ? `
            <div class="empty-state">
              <div class="empty-state-icon">${iconSvg('icon-venue-gym', 'icon-lg')}</div>
              <p class="empty-state-title">ยังไม่มีสมาชิกยิมที่บันทึกไว้</p>
              <p class="empty-state-desc">เพิ่มสมาชิกฟิตเนส ยิมปีนผา หรือสตูดิโอโยคะ เพื่อคำนวณต้นทุนต่อครั้ง (ROI) และเก็บสาขาที่ไปประจำ</p>
              <button type="button" class="btn btn-primary btn-sm" id="btn-add-first-member">+ เพิ่ม Member แรก</button>
            </div>
          `
              : visibleMemberships.length === 0
                ? `
            <div class="empty-state" style="padding: var(--space-5) var(--space-4);">
              <p class="empty-state-title">ไม่มีสมาชิกในหมวดนี้</p>
              <p class="empty-state-desc">ลองสลับตัวกรองด้านบน หรือเพิ่มสมาชิกใหม่ได้เลย</p>
            </div>
          `
                : `
            <div class="members-grid">
              ${visibleMemberships.map((m) => renderMemberCardHtml(m)).join('')}
            </div>
          `
          }
        </section>

        <!-- Saved Non-Gym Locations Manager -->
        <section class="card" id="saved-locations-card" aria-labelledby="saved-locations-heading">
          <div class="card-header">
            <div>
              <h2 id="saved-locations-heading" class="card-title">สถานที่นอกยิมที่บันทึกไว้</h2>
              <p class="card-subtitle">สถานที่ออกกำลังกายนอกยิมที่จะแสดงเป็นปุ่มเลือกด่วนตอนเช็กอินและวางแผน (ส่วนสาขายิมจัดการได้ในการ์ดสมาชิกแต่ละใบ)</p>
            </div>
          </div>

          <div class="form-stack">
            <div class="inline-add-row">
              <label for="new-saved-location" class="sr-only">เพิ่มสถานที่นอกยิมใหม่</label>
              <input
                id="new-saved-location"
                type="text"
                maxlength="120"
                class="input"
                placeholder="เช่น สวนลุมพินี, สวนเบญจกิติ, Urban Playground"
              />
              <button
                type="button"
                class="btn btn-secondary"
                id="btn-add-saved-location"
                ${state.savingLocation ? 'disabled' : ''}
              >
                ${state.savingLocation ? '<span class="spinner" aria-hidden="true"></span>' : iconSvg('icon-plus', 'icon-sm')}
                <span>เพิ่มสถานที่</span>
              </button>
            </div>

            ${
              savedNonGymLocations.length === 0
                ? `<p class="text-xs text-muted" style="margin: 0;">ยังไม่มีสถานที่นอกยิมที่บันทึกไว้ — พิมพ์ชื่อสถานที่ด้านบนเพื่อเพิ่ม</p>`
                : `
              <div class="removable-chips-wrap">
                ${savedNonGymLocations
                  .map((loc) => {
                    const pinned = Boolean(findLocationPin(membership?.location_pins, loc));
                    return `
                    <span class="chip-removable ${pinned ? 'is-pinned-chip' : ''}" data-venue="non_gym">
                      <button
                        type="button"
                        class="chip-pin-btn ${pinned ? 'is-pinned' : ''}"
                        data-pin-place="${escapeHtml(loc)}"
                        aria-label="${pinned ? `แก้ไขหมุดของ ${escapeHtml(loc)}` : `ปักหมุดพิกัดของ ${escapeHtml(loc)}`}"
                        title="${pinned ? `แก้ไขหมุดของ ${escapeHtml(loc)}` : `ปักหมุดพิกัดของ ${escapeHtml(loc)}`}"
                      >${pinned ? '📍' : '📌'}</button>
                      <span>${escapeHtml(loc)}</span>
                      <button
                        type="button"
                        class="chip-remove-x"
                        data-remove-saved-loc="${escapeHtml(loc)}"
                        aria-label="ลบสถานที่ ${escapeHtml(loc)}"
                        ${state.savingLocation ? 'disabled' : ''}
                      >×</button>
                    </span>
                  `;
                  })
                  .join('')}
              </div>
            `
            }
          </div>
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

  async function persistSavedLocations(nextList, successMsg) {
    state.savingLocation = true;
    draw();
    try {
      await api.membership.update(
        buildMembershipUpdatePayload(membership, { saved_locations: nextList })
      );
      showToast(successMsg, 'success');
      await onRefresh();
    } catch (err) {
      showToast(err?.message || 'ไม่สามารถอัปเดตสถานที่ได้', 'error');
      state.savingLocation = false;
      draw();
    }
  }

  function bindEvents() {
    // Mount Workout Locations Map
    const mapContainerEl = container.querySelector('#stats-workout-map');
    const offlineFallbackEl = container.querySelector('#stats-workout-map-offline');
    if (mapContainerEl) {
      activeWorkoutMap = mountStatsWorkoutMap(mapContainerEl, {
        mapLocations: Array.isArray(summary?.map_locations) ? summary.map_locations : [],
        memberships: allMemberships,
        filters: {
          venue: state.mapVenueFilter,
          category: state.mapCategoryFilter,
          membershipId: state.mapMembershipFilter,
        },
        styleKey: state.mapStyle,
        offlineFallbackEl,
        onEditPin: (loc) => {
          openPinModalForPlace({
            name: loc.name,
            latitude: loc.latitude,
            longitude: loc.longitude,
            address: loc.address,
          });
        },
      });
    }

    // Map Style Toggle (Clean Light / OSM)
    container.querySelectorAll('[data-map-style]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextStyle = btn.getAttribute('data-map-style');
        if (!nextStyle || nextStyle === state.mapStyle) return;
        state.mapStyle = saveMapStyle(nextStyle);
        container.querySelectorAll('[data-map-style]').forEach((b) => {
          const active = b.getAttribute('data-map-style') === state.mapStyle;
          b.classList.toggle('is-active', active);
          b.setAttribute('aria-pressed', String(active));
        });
        activeWorkoutMap?.setStyle(state.mapStyle);
      });
    });

    // Map Filters
    container.querySelectorAll('[data-map-venue]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextVenue = btn.getAttribute('data-map-venue') || 'all';
        if (nextVenue === state.mapVenueFilter) return;
        state.mapVenueFilter = nextVenue;
        draw();
      });
    });

    container.querySelector('#map-filter-category')?.addEventListener('change', (e) => {
      state.mapCategoryFilter = e.target.value || '';
      draw();
    });

    container.querySelector('#map-filter-member')?.addEventListener('change', (e) => {
      state.mapMembershipFilter = e.target.value || '';
      draw();
    });

    container.querySelector('#btn-map-reset-filters')?.addEventListener('click', () => {
      state.mapVenueFilter = 'all';
      state.mapCategoryFilter = '';
      state.mapMembershipFilter = '';
      draw();
    });

    container.querySelector('#btn-map-add-pin')?.addEventListener('click', () => {
      openPinModalForPlace({});
    });

    // 1-Tap Unpinned Location Strip
    container.querySelectorAll('[data-unpinned-place]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const placeName = btn.getAttribute('data-unpinned-place') || '';
        if (placeName) openPinModalForPlace({ name: placeName });
      });
    });

    // Member Branch Tags & Saved Outdoor Location Pin Triggers
    container.querySelectorAll('[data-pin-place]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const placeName = btn.getAttribute('data-pin-place') || '';
        if (placeName) openPinModalForPlace({ name: placeName });
      });
    });

    // ROI Trend Chart Member Switcher
    container.querySelectorAll('[data-chart-member-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextId = btn.getAttribute('data-chart-member-id');
        if (!nextId || nextId === state.selectedChartMemberId) return;
        state.selectedChartMemberId = nextId;
        draw();
      });
    });

    // Multi-Membership Manager buttons
    const openAdd = () => openMemberModal(null);
    container.querySelector('#btn-add-member')?.addEventListener('click', openAdd);
    container.querySelector('#btn-add-first-member')?.addEventListener('click', openAdd);

    container.querySelectorAll('[data-member-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.memberFilter = btn.getAttribute('data-member-filter');
        draw();
      });
    });

    container.querySelectorAll('[data-edit-member]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-edit-member');
        const target = allMemberships.find((m) => m.id === id);
        if (target) openMemberModal(target);
      });
    });

    container.querySelectorAll('[data-delete-member]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-delete-member');
        const target = allMemberships.find((m) => m.id === id);
        if (target) openDeleteMemberModal(target);
      });
    });

    // Saved Non-Gym Locations Manager
    const handleAddSavedLocation = () => {
      const input = container.querySelector('#new-saved-location');
      const val = String(input?.value || '').trim();
      if (!val) return;
      const current = Array.isArray(membership?.saved_locations)
        ? membership.saved_locations
        : [];
      if (current.length >= 50) {
        showToast('บันทึกสถานที่นอกยิมได้สูงสุด 50 รายการ', 'error');
        return;
      }
      if (current.some((l) => l.toLowerCase() === val.toLowerCase())) {
        showToast('มีสถานที่นี้อยู่แล้ว', 'info');
        if (input) input.value = '';
        return;
      }
      persistSavedLocations(
        [...current, val.slice(0, 120)],
        `เพิ่มสถานที่ '${val}' เรียบร้อยแล้ว`
      );
    };

    container
      .querySelector('#btn-add-saved-location')
      ?.addEventListener('click', handleAddSavedLocation);

    container.querySelector('#new-saved-location')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleAddSavedLocation();
      }
    });

    container.querySelectorAll('[data-remove-saved-loc]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.getAttribute('data-remove-saved-loc');
        const current = Array.isArray(membership?.saved_locations)
          ? membership.saved_locations
          : [];
        const nextList = current.filter((l) => l !== target);
        persistSavedLocations(nextList, `ลบสถานที่ '${target}' เรียบร้อยแล้ว`);
      });
    });

    // Profile Update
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

    // Export JSON / CSV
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

  const pending = typeof consumePendingAction === 'function' ? consumePendingAction() : null;
  if (pending?.openAddMember) {
    openMemberModal(null);
  }

  return () => {
    destroyWorkoutMap();
  };
}

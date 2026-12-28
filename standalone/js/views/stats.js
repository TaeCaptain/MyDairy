/**
 * Stats & Membership View (สถิติ & เมมเบอร์) — Standalone Offline-First v2 Edition
 * - Per-Member ROI Trend Chart with Member Switcher pills
 * - Gym vs Non-Gym Split & 7-Category Breakdown
 * - Multi-Member Management Section: Comparison Cards, Filter (Active / Archived / All), Add/Edit Modal with Inline Branches Tag Editor & Active/Archive Toggle, Safe Delete Modal
 * - Non-Gym Saved Locations Manager ("สถานที่นอกยิมที่บันทึกไว้")
 * - Local Profile Update + Offline Backup v2 (Export JSON v2, Import & Merge/Replace v1 & v2 JSON with 10MB guard, Export CSV, Safe Reset)
 */

import { renderRoiTrendChartSvg } from '../charts.js';
import { CATEGORIES, CATEGORY_MAP, COMMON_TIMEZONES } from '../constants.js';
import { localEngine } from '../local-engine.js';
import { mountStatsWorkoutMap, openLocationPinModal } from '../map.js';
import {
  addDaysISO,
  closeModal,
  escapeHtml,
  formatCurrency,
  formatNumber,
  formatThaiDate,
  getTodayISO,
  iconSvg,
  openModal,
  showToast,
} from '../utils.js';

const COMMON_CURRENCIES = ['THB', 'USD', 'SGD', 'EUR', 'GBP', 'JPY'];
let activeStatsMapController = null;

export function renderStatsView(container, ctx) {
  const { summary, membership, profile, pendingAction, onRefresh } = ctx;
  const membershipsRoi = summary.memberships_roi || [];
  const allMemberships = ctx.memberships || membership?.memberships || [];
  const todayIso = getTodayISO(profile?.timezone);
  const locationPins = membership?.location_pins || [];
  const pinByLowerName = new Map(
    locationPins.map((p) => [String(p.name || '').trim().toLowerCase(), p])
  );

  function cleanupActiveMap() {
    if (activeStatsMapController) {
      activeStatsMapController.destroy();
      activeStatsMapController = null;
    }
  }

  function openPinModalForLocation(locName = '', fallbackLoc = null) {
    const cleanName = String(locName || '').trim();
    const existingPin = cleanName ? pinByLowerName.get(cleanName.toLowerCase()) || null : null;
    const initialLat =
      existingPin?.latitude ??
      (typeof fallbackLoc?.latitude === 'number' ? fallbackLoc.latitude : null);
    const initialLng =
      existingPin?.longitude ??
      (typeof fallbackLoc?.longitude === 'number' ? fallbackLoc.longitude : null);
    const initialAddress = existingPin?.address ?? fallbackLoc?.address ?? '';

    openLocationPinModal({
      initialName: existingPin?.name || cleanName,
      initialLat,
      initialLng,
      initialAddress,
      isExistingPin: Boolean(existingPin),
      nameRequired: true,
      onSave(pinData) {
        try {
          localEngine.upsertLocationPin({
            name: pinData.name,
            latitude: pinData.latitude,
            longitude: pinData.longitude,
            address: pinData.address,
          });
          showToast(`📍 ปักหมุด '${pinData.name}' เรียบร้อยแล้ว!`, 'success');
          onRefresh();
        } catch (err) {
          showToast(err?.message || 'ไม่สามารถบันทึกหมุดสถานที่ได้', 'error');
        }
      },
      onDelete(nameToDelete) {
        try {
          localEngine.deleteLocationPin(nameToDelete);
          showToast(`ลบหมุด '${nameToDelete}' เรียบร้อยแล้ว`, 'info');
          onRefresh();
        } catch (err) {
          showToast(err?.message || 'ไม่สามารถลบหมุดสถานที่ได้', 'error');
        }
      },
    });
  }

  const state = {
    selectedChartMemberId:
      membershipsRoi.find((r) => r.is_active)?.membership_id ||
      membershipsRoi[0]?.membership_id ||
      null,
    memberFilter: 'all', // 'all' | 'active' | 'archived'
    importMode: 'merge', // 'merge' | 'replace'
    importing: false,
    savingProfile: false,
  };

  function readFileAsText(file) {
    if (typeof file.text === 'function') {
      return file.text();
    }
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('ไม่สามารถอ่านไฟล์ที่เลือกได้'));
      reader.readAsText(file, 'utf-8');
    });
  }

  function computeTargetHint(totalCostRaw, targetRaw, currency, startDate, endDate) {
    const cost = Number(totalCostRaw);
    const target = Number(targetRaw);
    if (cost > 0 && target > 0) {
      const visitsNeeded = Math.ceil(cost / target);
      let weeks = 52;
      if (startDate && endDate && endDate >= startDate) {
        const s = new Date(startDate + 'T00:00:00Z');
        const e = new Date(endDate + 'T00:00:00Z');
        const days = Math.max(1, Math.round((e - s) / 86400000) + 1);
        weeks = Math.max(days / 7, 1);
      }
      const perWeek = (visitsNeeded / weeks).toFixed(1);
      return `ต้องเข้ายิมอย่างน้อย ${formatNumber(visitsNeeded)} ครั้ง (~${perWeek} ครั้ง/สัปดาห์) เพื่อให้ได้ต้นทุนไม่เกิน ${formatCurrency(target, currency || 'THB', 0)}/ครั้ง`;
    }
    return 'ใส่ "เป้าหมายต้นทุนต่อครั้ง" เพื่อดูจำนวนครั้งที่ต้องเข้ายิมแบบเรียลไทม์';
  }

  function openMembershipModal(existing = null) {
    const isEdit = Boolean(existing);
    const initial = existing
      ? {
          name: existing.name,
          total_cost: existing.total_cost,
          currency: existing.currency || 'THB',
          start_date: existing.start_date,
          end_date: existing.end_date,
          target_cost_per_visit:
            existing.target_cost_per_visit !== null && existing.target_cost_per_visit !== undefined
              ? String(existing.target_cost_per_visit)
              : '',
          default_category: existing.default_category || '',
          locations: [...(existing.locations || [])],
          is_active: Boolean(existing.is_active),
        }
      : {
          name: '',
          total_cost: 18000,
          currency: 'THB',
          start_date: todayIso,
          end_date: addDaysISO(todayIso, 365),
          target_cost_per_visit: '150',
          default_category: '',
          locations: [],
          is_active: true,
        };

    const modalState = {
      locations: [...initial.locations],
      is_active: initial.is_active,
    };

    const currencyOptions = [...COMMON_CURRENCIES];
    if (initial.currency && !currencyOptions.includes(initial.currency)) {
      currencyOptions.unshift(initial.currency);
    }

    openModal({
      title: isEdit ? `แก้ไขสมาชิก — ${existing.name}` : 'เพิ่มสมาชิกยิมใหม่',
      bodyHtml: `
        <form id="member-crud-form" class="form-stack">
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
              value="${escapeHtml(initial.name)}"
            />
          </div>

          <div class="form-grid-2">
            <div class="field">
              <label class="field-label" for="mm-cost">ค่าสมาชิกทั้งหมด</label>
              <input
                id="mm-cost"
                name="total_cost"
                type="number"
                min="0"
                step="any"
                required
                class="input tabular-nums"
                value="${escapeHtml(initial.total_cost)}"
              />
            </div>
            <div class="field">
              <label class="field-label" for="mm-currency">สกุลเงิน</label>
              <select id="mm-currency" name="currency" class="select">
                ${currencyOptions
                  .map(
                    (cur) =>
                      `<option value="${escapeHtml(cur)}" ${initial.currency === cur ? 'selected' : ''}>${escapeHtml(cur)}</option>`
                  )
                  .join('')}
              </select>
            </div>
          </div>

          <div class="form-grid-2">
            <div class="field">
              <label class="field-label" for="mm-start">วันเริ่มสัญญา</label>
              <input id="mm-start" name="start_date" type="date" required class="input" value="${escapeHtml(initial.start_date)}" />
            </div>
            <div class="field">
              <label class="field-label" for="mm-end">วันสิ้นสุดสัญญา</label>
              <input id="mm-end" name="end_date" type="date" required class="input" value="${escapeHtml(initial.end_date)}" />
            </div>
          </div>

          <div class="form-grid-2">
            <div class="field">
              <label class="field-label" for="mm-target">เป้าหมายต้นทุน/ครั้ง (ไม่บังคับ)</label>
              <input
                id="mm-target"
                name="target_cost_per_visit"
                type="number"
                min="1"
                step="any"
                class="input tabular-nums"
                placeholder="เช่น 150"
                value="${escapeHtml(initial.target_cost_per_visit)}"
              />
            </div>
            <div class="field">
              <label class="field-label" for="mm-default-cat">ประเภทกีฬาเริ่มต้น</label>
              <select id="mm-default-cat" name="default_category" class="select">
                <option value="" ${!initial.default_category ? 'selected' : ''}>ไม่ระบุ</option>
                ${CATEGORIES.map(
                  (cat) => `
                  <option value="${escapeHtml(cat.key)}" ${initial.default_category === cat.key ? 'selected' : ''}>
                    ${escapeHtml(cat.label)}
                  </option>
                `
                ).join('')}
              </select>
            </div>
          </div>

          <div class="roi-target-hint-box tabular-nums" id="mm-live-hint">
            ${escapeHtml(
              computeTargetHint(
                initial.total_cost,
                initial.target_cost_per_visit,
                initial.currency,
                initial.start_date,
                initial.end_date
              )
            )}
          </div>

          <!-- Branches / Locations Tag Editor -->
          <div class="field">
            <label class="field-label" for="mm-branch-input">สาขา / สถานที่ของสมาชิกนี้</label>
            <div class="inline-add-row">
              <input
                id="mm-branch-input"
                type="text"
                maxlength="120"
                class="input"
                placeholder="เช่น พระราม 9, อโศก, สยาม"
              />
              <button type="button" class="btn btn-secondary" id="mm-add-branch-btn">+ เพิ่ม</button>
            </div>
            <div class="removable-chips-wrap" id="mm-branches-list"></div>
          </div>

          <!-- Active / Archive Toggle -->
          <div class="switch-row">
            <div>
              <div style="font-weight: var(--weight-semibold); font-size: var(--text-sm);">สถานะสมาชิก (ใช้งานอยู่)</div>
              <div class="text-xs text-muted">ปิดเพื่อเก็บถาวร (Archive) — ซ่อนจากหน้าเช็กอินแต่เก็บประวัติไว้ครบ</div>
            </div>
            <button
              type="button"
              role="switch"
              id="mm-toggle-active"
              class="toggle-switch"
              aria-checked="${modalState.is_active}"
              aria-label="สถานะใช้งานสมาชิกยิม"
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

        const costEl = panel.querySelector('#mm-cost');
        const targetEl = panel.querySelector('#mm-target');
        const curEl = panel.querySelector('#mm-currency');
        const startEl = panel.querySelector('#mm-start');
        const endEl = panel.querySelector('#mm-end');
        const hintEl = panel.querySelector('#mm-live-hint');

        const updateHint = () => {
          if (!hintEl) return;
          hintEl.textContent = computeTargetHint(
            costEl?.value,
            targetEl?.value,
            curEl?.value,
            startEl?.value,
            endEl?.value
          );
        };
        [costEl, targetEl, startEl, endEl].forEach((el) =>
          el?.addEventListener('input', updateHint)
        );
        curEl?.addEventListener('change', updateHint);

        // Branches Tag Editor
        const branchInput = panel.querySelector('#mm-branch-input');
        const addBranchBtn = panel.querySelector('#mm-add-branch-btn');
        const branchesHost = panel.querySelector('#mm-branches-list');

        const renderBranches = () => {
          if (!branchesHost) return;
          if (modalState.locations.length === 0) {
            branchesHost.innerHTML = `<span class="text-xs text-muted">ยังไม่ได้เพิ่มสาขา — พิมพ์ชื่อสาขาด้านบนแล้วกด "+ เพิ่ม"</span>`;
            return;
          }
          branchesHost.innerHTML = modalState.locations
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

          branchesHost.querySelectorAll('[data-remove-branch-idx]').forEach((btn) => {
            btn.addEventListener('click', () => {
              const idx = Number(btn.getAttribute('data-remove-branch-idx'));
              modalState.locations.splice(idx, 1);
              renderBranches();
            });
          });
        };

        const addBranch = () => {
          const val = String(branchInput?.value || '').trim();
          if (!val) return;
          if (val.length > 120) {
            showToast('ชื่อสาขาต้องไม่เกิน 120 ตัวอักษร', 'error');
            return;
          }
          if (modalState.locations.some((l) => l.toLowerCase() === val.toLowerCase())) {
            if (branchInput) branchInput.value = '';
            return;
          }
          if (modalState.locations.length >= 50) {
            showToast('เพิ่มสาขาได้สูงสุด 50 แห่งต่อสมาชิก', 'error');
            return;
          }
          modalState.locations.push(val);
          if (branchInput) {
            branchInput.value = '';
            branchInput.focus();
          }
          renderBranches();
        };

        addBranchBtn?.addEventListener('click', addBranch);
        branchInput?.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            addBranch();
          }
        });
        renderBranches();

        // Active toggle
        const toggleActiveBtn = panel.querySelector('#mm-toggle-active');
        toggleActiveBtn?.addEventListener('click', () => {
          modalState.is_active = !modalState.is_active;
          toggleActiveBtn.setAttribute('aria-checked', String(modalState.is_active));
        });

        // Submit form
        panel.querySelector('#member-crud-form')?.addEventListener('submit', (e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          const submitBtn = panel.querySelector('#mm-submit-btn');

          // Include any unsaved text sitting in branch input so users don't lose it
          const pendingBranch = String(branchInput?.value || '').trim();
          if (
            pendingBranch &&
            pendingBranch.length <= 120 &&
            modalState.locations.length < 50 &&
            !modalState.locations.some((l) => l.toLowerCase() === pendingBranch.toLowerCase())
          ) {
            modalState.locations.push(pendingBranch);
          }

          const name = String(fd.get('name') || '').trim();
          const totalCost = Number(fd.get('total_cost'));
          const currency = String(fd.get('currency') || 'THB').trim();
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
          if (endDate < startDate) {
            showToast('วันสิ้นสุดสัญญาต้องไม่ก่อนวันเริ่มสัญญา', 'error');
            return;
          }

          if (submitBtn) submitBtn.disabled = true;
          try {
            const payload = {
              name,
              total_cost: totalCost,
              currency,
              start_date: startDate,
              end_date: endDate,
              target_cost_per_visit: targetCost,
              default_category: defaultCat,
              locations: modalState.locations,
              is_active: modalState.is_active,
            };

            if (isEdit) {
              localEngine.updateMembershipItem(existing.id, payload);
              showToast(`อัปเดตสมาชิก '${name}' เรียบร้อย!`, 'success');
            } else {
              localEngine.createMembership(payload);
              showToast(`เพิ่มสมาชิก '${name}' เรียบร้อย!`, 'success');
            }
            closeModal();
            onRefresh();
          } catch (err) {
            showToast(err?.message || 'ไม่สามารถบันทึกข้อมูลสมาชิกได้', 'error');
            if (submitBtn) submitBtn.disabled = false;
          }
        });
      },
    });
  }

  function openDeleteMembershipModal(member) {
    openModal({
      title: 'ยืนยันการลบสมาชิกยิม',
      bodyHtml: `
        <div class="stack">
          <p class="text-sm text-secondary" style="margin: 0;">
            คุณต้องการลบการ์ดสัญญา <strong>${escapeHtml(member.name)}</strong> ใช่หรือไม่?
          </p>
          <div class="alert-banner severity-info" role="status">
            <div class="alert-body">
              <p class="alert-title">ประวัติการออกกำลังกายจะไม่ถูกลบ</p>
              <p class="alert-message">บันทึกการเช็กอินเดิมทั้งหมดของคุณยังคงถูกเก็บไว้ในปฏิทินและสถิติอย่างปลอดภัย (หรือเลือก "แก้ไข → ปิดสถานะใช้งาน" เพื่อเก็บถาวรแทนการลบ)</p>
            </div>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-secondary" data-modal-cancel>ยกเลิก</button>
            <button type="button" class="btn btn-danger-outline" id="btn-confirm-del-member">ลบสมาชิกนี้</button>
          </div>
        </div>
      `,
      onMount(panel) {
        panel.querySelector('[data-modal-cancel]')?.addEventListener('click', closeModal);
        panel.querySelector('#btn-confirm-del-member')?.addEventListener('click', (e) => {
          e.currentTarget.disabled = true;
          try {
            localEngine.deleteMembershipItem(member.id);
            closeModal();
            showToast(`ลบสมาชิก '${member.name}' เรียบร้อยแล้ว`, 'success');
            onRefresh();
          } catch (err) {
            showToast(err?.message || 'ไม่สามารถลบสมาชิกได้', 'error');
            e.currentTarget.disabled = false;
          }
        });
      },
    });
  }

  function openResetConfirmModal() {
    openModal({
      title: 'ยืนยันการล้างข้อมูลในเครื่อง',
      bodyHtml: `
        <div class="stack">
          <p class="text-sm text-secondary" style="margin: 0;">
            การดำเนินการนี้จะลบประวัติการออกกำลังกาย สมาชิกยิมทุกใบ ทางลัดเช็กอิน สถานที่ที่บันทึกไว้ และตารางประจำสัปดาห์ทั้งหมดในเครื่องนี้ แล้วรีเซ็ตกลับเป็นค่าตั้งต้น
          </p>
          <div class="alert-banner severity-warning" role="status">
            <div class="alert-body">
              <p class="alert-title">แนะนำให้สำรองข้อมูลก่อนล้าง</p>
              <p class="alert-message">หากยังไม่ได้เก็บสำรอง กรุณากด "สำรองข้อมูลลงไฟล์ (Export JSON v2)" ลง iCloud Drive ก่อนล้างข้อมูล</p>
            </div>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-secondary" data-modal-cancel>ยกเลิก</button>
            <button type="button" class="btn btn-danger-outline" id="btn-confirm-reset-all">ยืนยันล้างข้อมูลทั้งหมด</button>
          </div>
        </div>
      `,
      onMount(panel) {
        panel.querySelector('[data-modal-cancel]')?.addEventListener('click', closeModal);
        panel.querySelector('#btn-confirm-reset-all')?.addEventListener('click', () => {
          try {
            localEngine.resetAllData();
            closeModal();
            showToast('ล้างข้อมูลในเครื่องและรีเซ็ตค่าเริ่มต้นเรียบร้อยแล้ว', 'info');
            onRefresh();
          } catch (err) {
            showToast(err?.message || 'ไม่สามารถล้างข้อมูลได้', 'error');
          }
        });
      },
    });
  }

  function renderMemberComparisonCard(mRoi) {
    const currency = mRoi.currency || 'THB';
    const hasVisits = mRoi.gym_visits_in_period > 0 && mRoi.current_cost_per_visit !== null;
    const isOnTarget =
      hasVisits &&
      mRoi.target_cost_per_visit !== null &&
      mRoi.current_cost_per_visit <= mRoi.target_cost_per_visit;
    const progressPct =
      mRoi.visit_progress_pct !== null && mRoi.visit_progress_pct !== undefined
        ? Math.min(100, Math.max(0, Number(mRoi.visit_progress_pct)))
        : Math.min(100, Math.max(0, Number(mRoi.time_progress_pct || 0)));
    const defaultCat = mRoi.default_category ? CATEGORY_MAP[mRoi.default_category] : null;
    const branches = mRoi.locations || [];

    return `
      <article class="member-card ${mRoi.is_active ? '' : 'is-archived'}">
        <div class="member-card-top">
          <div class="member-card-heading">
            <h3 class="member-card-title">${escapeHtml(mRoi.name)}</h3>
            <div class="member-card-badges">
              <span class="member-status-badge ${mRoi.is_active ? 'is-active' : 'is-archived'}">
                ${mRoi.is_active ? 'ใช้งานอยู่' : 'เก็บถาวร'}
              </span>
              ${
                defaultCat
                  ? `<span class="token-pill" data-category="${escapeHtml(defaultCat.key)}" style="padding: 1px 7px; font-size: 11px;">
                      ${escapeHtml(defaultCat.shortLabel)}
                    </span>`
                  : ''
              }
            </div>
          </div>

          <div class="member-card-actions">
            <button type="button" class="btn btn-ghost btn-sm" style="min-height: 40px;" data-edit-member="${escapeHtml(mRoi.membership_id)}">แก้ไข</button>
            <button type="button" class="btn btn-ghost btn-sm" style="min-height: 40px; color: var(--status-danger-fg);" data-delete-member="${escapeHtml(mRoi.membership_id)}">ลบ</button>
          </div>
        </div>

        <div class="member-kpi-row tabular-nums">
          <div>
            <div class="member-kpi-label">ต้นทุน/ครั้ง</div>
            <div class="member-kpi-value ${isOnTarget ? 'is-on-target' : ''}">
              ${hasVisits ? escapeHtml(formatCurrency(mRoi.current_cost_per_visit, currency, 0)) : 'ยังไม่มี'}
            </div>
            <div class="member-kpi-sub">
              ${mRoi.target_cost_per_visit ? `เป้า ${escapeHtml(formatCurrency(mRoi.target_cost_per_visit, currency, 0))}` : 'ยังไม่ตั้งเป้า'}
            </div>
          </div>

          <div>
            <div class="member-kpi-label">เข้ายิมแล้ว</div>
            <div class="member-kpi-value">${formatNumber(mRoi.gym_visits_in_period)} ครั้ง</div>
            <div class="member-kpi-sub">
              ${mRoi.target_visits_needed ? `/ ${formatNumber(mRoi.target_visits_needed)} เป้า` : 'ในรอบสัญญา'}
            </div>
          </div>

          <div>
            <div class="member-kpi-label">คงเหลือ</div>
            <div class="member-kpi-value">
              ${mRoi.days_remaining > 0 ? `${formatNumber(mRoi.days_remaining)} วัน` : 'สิ้นสุดแล้ว'}
            </div>
            <div class="member-kpi-sub">เวลา ${Math.round(mRoi.time_progress_pct || 0)}%</div>
          </div>
        </div>

        <div>
          <div class="progress-track" style="height: 7px;" role="progressbar" aria-valuenow="${Math.round(progressPct)}" aria-valuemin="0" aria-valuemax="100">
            <div class="progress-fill" style="width: ${progressPct.toFixed(1)}%;"></div>
          </div>
          <div class="text-xs text-muted tabular-nums" style="margin-top: 6px;">
            ${escapeHtml(formatThaiDate(mRoi.start_date, { includeWeekday: false }))} – ${escapeHtml(formatThaiDate(mRoi.end_date, { includeWeekday: false }))} • ${escapeHtml(formatCurrency(mRoi.total_cost, currency, 0))}
          </div>
        </div>

        <div class="member-branches-row">
          <span class="text-xs text-muted">สาขา/สถานที่:</span>
          ${
            branches.length > 0
              ? branches
                  .map((b) => {
                    const isPinned = pinByLowerName.has(String(b).trim().toLowerCase());
                    return `
                      <span class="branch-tag branch-tag-with-pin">
                        <span>${escapeHtml(b)}</span>
                        <button
                          type="button"
                          class="chip-pin-btn ${isPinned ? 'is-pinned' : ''}"
                          data-pin-location="${escapeHtml(b)}"
                          title="${isPinned ? 'แก้ไขหมุดบนแผนที่' : 'ปักหมุดบนแผนที่'}"
                          aria-label="${isPinned ? 'แก้ไขหมุด' : 'ปักหมุด'} ${escapeHtml(b)}"
                        >📍</button>
                      </span>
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
    cleanupActiveMap();
    const overall = summary.overall_stats;
    const total = overall.total_workouts || 0;
    const gymPct = total > 0 ? Math.round((overall.gym_workouts / total) * 100) : 0;
    const nonGymPct = total > 0 ? 100 - gymPct : 0;
    const mapLocations = summary.map_locations || [];
    const unpinnedLocations = summary.unpinned_locations || [];

    const selectedChartRoi =
      membershipsRoi.find((r) => r.membership_id === state.selectedChartMemberId) ||
      membershipsRoi.find((r) => r.is_active) ||
      membershipsRoi[0] ||
      null;

    const activeCount = membershipsRoi.filter((m) => m.is_active).length;
    const archivedCount = membershipsRoi.length - activeCount;

    const visibleMembersRoi = membershipsRoi.filter((m) => {
      if (state.memberFilter === 'active') return m.is_active;
      if (state.memberFilter === 'archived') return !m.is_active;
      return true;
    });

    const savedNonGymLocations = membership?.saved_locations || [];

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
      profile?.timezone && !COMMON_TIMEZONES.some((tz) => tz.value === profile.timezone);

    container.innerHTML = `
      <div class="page-header">
        <div>
          <h1 class="page-title">สถิติ &amp; จัดการสมาชิกยิม</h1>
          <p class="page-subtitle">เปรียบเทียบความคุ้มค่าสมาชิกหลายใบ จัดการสาขา สถานที่นอกยิม และสำรองข้อมูล v2</p>
        </div>
      </div>

      <div class="stack">
        <!-- 1. Per-Member ROI Trend Chart -->
        <section class="card" aria-labelledby="roi-trend-heading">
          <div class="card-header" style="margin-bottom: var(--space-3);">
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
            <div class="h-scroll-strip member-switcher-strip" role="tablist" aria-label="เลือกสมาชิกเพื่อแสดงกราฟ ROI">
              ${membershipsRoi
                .map((m) => {
                  const sel = selectedChartRoi && m.membership_id === selectedChartRoi.membership_id;
                  return `
                    <button
                      type="button"
                      role="tab"
                      aria-selected="${sel}"
                      class="member-switch-pill ${sel ? 'is-active' : ''}"
                      data-chart-member="${escapeHtml(m.membership_id)}"
                    >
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
              <p class="empty-state-title">ยังไม่มีสมาชิกยิมในระบบ</p>
              <p class="empty-state-desc">เพิ่มสมาชิกฟิตเนส คลับปีนผา หรือสระว่ายน้ำ เพื่อติดตามกราฟต้นทุนต่อครั้ง</p>
              <button type="button" class="btn btn-primary btn-sm" id="btn-empty-chart-add-member">
                ${iconSvg('icon-plus', 'icon-sm')}
                <span>เพิ่มสมาชิกแรก</span>
              </button>
            </div>
          `
          }
        </section>

        <!-- 1.5. Interactive Workout Locations Map (v2.2) -->
        <section class="card workout-map-card" id="workout-map-card" aria-labelledby="workout-map-heading">
          <div class="card-header" style="margin-bottom: var(--space-3);">
            <div>
              <div class="row-inline" style="flex-wrap: wrap;">
                <h2 id="workout-map-heading" class="card-title">🗺️ แผนที่สถานที่ออกกำลังกาย (Workout Map)</h2>
                <span class="token-pill tabular-nums" data-venue="gym">ปักหมุด ${formatNumber(mapLocations.length)} แห่ง</span>
              </div>
              <p class="card-subtitle">สำรวจทุกยิมและสถานที่ออกกำลังกายของคุณ พร้อมจำนวนครั้งและลิงก์นำทาง Apple / Google Maps</p>
            </div>
            <button type="button" class="btn btn-teal-outline btn-sm" id="btn-add-location-pin">
              <span>📍 ปักหมุดสถานที่</span>
            </button>
          </div>

          <div id="stats-workout-map-host"></div>

          ${
            unpinnedLocations.length > 0
              ? `
            <div class="unpinned-strip-box">
              <div class="unpinned-strip-header">
                <span class="text-xs" style="font-weight: var(--weight-semibold); color: var(--ink-primary);">
                  📍 สถานที่จากประวัติที่ยังไม่ได้ปักหมุด (${formatNumber(unpinnedLocations.length)})
                </span>
                <span class="text-xs text-muted">แตะเพื่อปักหมุด — ประวัติเดิมชื่อเดียวกันจะขึ้นแผนที่ทันที</span>
              </div>
              <div class="unpinned-chips-wrap">
                ${unpinnedLocations
                  .map(
                    (u) => `
                  <button
                    type="button"
                    class="unpinned-chip-btn"
                    data-pin-location="${escapeHtml(u.name)}"
                  >
                    <span>📍 ${escapeHtml(u.name)}</span>
                    <span class="unpinned-chip-count tabular-nums">${formatNumber(u.total_visits)} ครั้ง</span>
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

        <!-- 2. Gym vs Non-Gym Split & 7-Category Breakdown -->
        <div class="bento-2col">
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

        <!-- 3. Multi-Member Comparison & Management Section -->
        <section class="card" id="memberships-section" aria-labelledby="memberships-heading">
          <div class="card-header">
            <div>
              <div class="row-inline">
                <h2 id="memberships-heading" class="card-title">สมาชิกยิมทั้งหมด</h2>
                <span class="token-pill tabular-nums" data-venue="gym">${formatNumber(membershipsRoi.length)} ใบ</span>
              </div>
              <p class="card-subtitle">เปรียบเทียบความคุ้มค่าแต่ละใบ จัดการสาขา และเก็บถาวรสัญญาที่หมดอายุแล้ว</p>
            </div>
            <button type="button" class="btn btn-primary btn-sm" style="min-height: 40px;" id="btn-add-membership">
              ${iconSvg('icon-plus', 'icon-sm')}
              <span>เพิ่มสมาชิกใหม่</span>
            </button>
          </div>

          ${
            archivedCount > 0
              ? `
            <div class="pill-group" role="group" aria-label="กรองสถานะสมาชิก" style="margin-bottom: var(--space-4);">
              <button type="button" class="filter-pill ${state.memberFilter === 'active' ? 'is-active' : ''}" data-member-filter="active">กำลังใช้งาน (${formatNumber(activeCount)})</button>
              <button type="button" class="filter-pill ${state.memberFilter === 'archived' ? 'is-active' : ''}" data-member-filter="archived">เก็บถาวร (${formatNumber(archivedCount)})</button>
              <button type="button" class="filter-pill ${state.memberFilter === 'all' ? 'is-active' : ''}" data-member-filter="all">ทั้งหมด (${formatNumber(membershipsRoi.length)})</button>
            </div>
          `
              : ''
          }

          ${
            visibleMembersRoi.length === 0
              ? `
            <div class="empty-state">
              <div class="empty-state-icon">${iconSvg('icon-venue-gym', 'icon-lg')}</div>
              <p class="empty-state-title">${
                membershipsRoi.length === 0
                  ? 'ยังไม่มีสมาชิกยิมที่บันทึกไว้'
                  : 'ไม่พบสมาชิกในหมวดนี้'
              }</p>
              <p class="empty-state-desc">เพิ่มสมาชิกฟิตเนส คลับปีนผา หรือคลาสออกกำลังกาย เพื่อติดตามต้นทุนต่อครั้งแยกแต่ละใบ</p>
              <button type="button" class="btn btn-primary btn-sm" id="btn-empty-add-member">
                ${iconSvg('icon-plus', 'icon-sm')}
                <span>เพิ่มสมาชิกแรก</span>
              </button>
            </div>
          `
              : `
            <div class="members-grid">
              ${visibleMembersRoi.map((mRoi) => renderMemberComparisonCard(mRoi)).join('')}
            </div>
          `
          }
        </section>

        <!-- 4. Non-Gym Saved Locations Manager -->
        <section class="card" id="saved-locations-card" aria-labelledby="saved-locations-heading">
          <div class="card-header">
            <div>
              <h2 id="saved-locations-heading" class="card-title">สถานที่นอกยิมที่บันทึกไว้</h2>
              <p class="card-subtitle">สถานที่ออกกำลังกายนอกยิมที่จะแสดงเป็นปุ่มเลือกด่วนตอนเช็กอินและวางแผน (ส่วนสาขายิมจัดการได้ในการ์ดสมาชิกแต่ละใบ)</p>
            </div>
          </div>

          <form id="saved-location-add-form" class="inline-add-row">
            <label for="new-saved-location" class="sr-only">ชื่อสถานที่นอกยิมใหม่</label>
            <input
              id="new-saved-location"
              type="text"
              maxlength="120"
              class="input"
              placeholder="เช่น สวนลุมพินี, สวนเบญจกิติ, Urban Playground"
            />
            <button type="submit" class="btn btn-secondary">+ เพิ่มสถานที่</button>
          </form>

          <div class="removable-chips-wrap" id="saved-locations-list">
            ${
              savedNonGymLocations.length === 0
                ? `<p class="text-xs text-muted" style="margin: 4px 0 0;">ยังไม่มีสถานที่นอกยิมที่บันทึกไว้ — พิมพ์ชื่อสถานที่ด้านบนเพื่อเพิ่ม</p>`
                : savedNonGymLocations
                    .map((loc) => {
                      const isPinned = pinByLowerName.has(String(loc).trim().toLowerCase());
                      return `
                  <span class="chip-removable" data-venue="non_gym">
                    ${iconSvg('icon-pin', 'icon-sm')}
                    <span>${escapeHtml(loc)}</span>
                    <button
                      type="button"
                      class="chip-pin-btn ${isPinned ? 'is-pinned' : ''}"
                      data-pin-location="${escapeHtml(loc)}"
                      title="${isPinned ? 'แก้ไขหมุดบนแผนที่' : 'ปักหมุดบนแผนที่'}"
                      aria-label="${isPinned ? 'แก้ไขหมุด' : 'ปักหมุด'} ${escapeHtml(loc)}"
                    >📍</button>
                    <button
                      type="button"
                      class="chip-remove-x"
                      data-remove-saved-loc="${escapeHtml(loc)}"
                      aria-label="ลบสถานที่ ${escapeHtml(loc)}"
                    >×</button>
                  </span>
                `;
                    })
                    .join('')
            }
          </div>
        </section>

        <!-- 5. Profile & Offline Backup v2 / Portability -->
        <div class="bento-2col">
          <section class="card" aria-labelledby="profile-settings-heading">
            <div class="card-header">
              <div>
                <h2 id="profile-settings-heading" class="card-title">โปรไฟล์ผู้ใช้</h2>
                <p class="card-subtitle">บันทึกอยู่ในอุปกรณ์นี้ (ไม่ต้องล็อกอิน)</p>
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
                  value="${escapeHtml(profile?.display_name || 'My Gym Diary')}"
                />
              </div>

              <div class="field">
                <label class="field-label" for="pf-timezone">เขตเวลา (Timezone)</label>
                <select id="pf-timezone" name="timezone" class="select">
                  ${
                    hasCustomTz
                      ? `<option value="${escapeHtml(profile.timezone)}" selected>${escapeHtml(profile.timezone)}</option>`
                      : ''
                  }
                  ${COMMON_TIMEZONES.map(
                    (tz) => `
                    <option value="${escapeHtml(tz.value)}" ${profile?.timezone === tz.value ? 'selected' : ''}>
                      ${escapeHtml(tz.label)}
                    </option>
                  `
                  ).join('')}
                </select>
              </div>

              <button type="submit" class="btn btn-secondary" ${state.savingProfile ? 'disabled' : ''}>
                <span>อัปเดตโปรไฟล์</span>
              </button>
            </form>
          </section>

          <section class="card" aria-labelledby="backup-data-heading">
            <div class="card-header">
              <div>
                <h2 id="backup-data-heading" class="card-title">สำรอง &amp; ย้ายข้อมูลข้ามเครื่อง (v2)</h2>
                <p class="card-subtitle">ข้อมูลเก็บในเครื่อง 100% — สำรองสมาชิกทุกใบ ทางลัด สถานที่ และประวัติเช็กอินผ่านไฟล์ JSON</p>
              </div>
            </div>

            <div class="stack">
              <!-- 1. Export JSON v2 -->
              <div class="backup-section-box">
                <div>
                  <div style="font-weight: var(--weight-semibold); font-size: var(--text-sm);">สำรองข้อมูลลงไฟล์ (Export JSON v2)</div>
                  <div class="text-xs text-muted">รวมสมาชิกทุกใบ ทางลัดเช็กอิน สถานที่ที่บันทึกไว้ และประวัติทั้งหมด เซฟลง iCloud Drive ได้ทันที</div>
                </div>
                <div>
                  <button type="button" class="btn btn-primary btn-sm" id="btn-export-json">
                    ${iconSvg('icon-download', 'icon-sm')}
                    <span>สำรองข้อมูลลงไฟล์ (Export JSON)</span>
                  </button>
                </div>
              </div>

              <!-- 2. Import & Merge JSON (Supports v1 & v2) -->
              <div class="backup-section-box">
                <div>
                  <div style="font-weight: var(--weight-semibold); font-size: var(--text-sm);">นำเข้าและรวมข้อมูล (รองรับไฟล์สำรอง v1 &amp; v2)</div>
                  <div class="text-xs text-muted">เลือกไฟล์สำรอง .json จาก iCloud Drive หรือเครื่องอื่นเพื่อนำเข้าหรืออัปเกรดข้อมูลอัตโนมัติ</div>
                </div>

                <div class="import-mode-group" role="radiogroup" aria-label="รูปแบบการนำเข้าไฟล์สำรอง JSON">
                  <label class="import-mode-option">
                    <input
                      type="radio"
                      name="import-mode"
                      value="merge"
                      ${state.importMode === 'merge' ? 'checked' : ''}
                    />
                    <div>
                      <div style="font-weight: var(--weight-semibold);">รวมรายการใหม่ไม่ให้ซ้ำ (Merge — แนะนำ)</div>
                      <div class="text-xs text-muted">เก็บประวัติเดิมทั้งหมดไว้ และรวมสมาชิก ทางลัด สถานที่ และเช็กอินใหม่จากไฟล์สำรอง</div>
                    </div>
                  </label>

                  <label class="import-mode-option">
                    <input
                      type="radio"
                      name="import-mode"
                      value="replace"
                      ${state.importMode === 'replace' ? 'checked' : ''}
                    />
                    <div>
                      <div style="font-weight: var(--weight-semibold);">เขียนทับข้อมูลทั้งหมด (Replace)</div>
                      <div class="text-xs text-muted">แทนที่ข้อมูลในเครื่องนี้ทั้งหมดด้วยข้อมูลจากไฟล์สำรอง</div>
                    </div>
                  </label>
                </div>

                <div>
                  <input
                    id="input-import-json"
                    type="file"
                    accept=".json,application/json"
                    class="file-input-hidden"
                    aria-label="เลือกไฟล์สำรอง JSON เพื่อนำเข้า"
                  />
                  <button type="button" class="btn btn-teal-outline btn-sm" id="btn-trigger-import-json" ${state.importing ? 'disabled' : ''}>
                    ${state.importing ? '<span class="spinner" aria-hidden="true"></span>' : iconSvg('icon-calendar-plus', 'icon-sm')}
                    <span>เลือกไฟล์ .json เพื่อนำเข้า</span>
                  </button>
                </div>
              </div>

              <!-- 3. Export CSV -->
              <div class="row-between">
                <div>
                  <div style="font-weight: var(--weight-semibold); font-size: var(--text-sm);">ส่งออกตาราง (Export CSV)</div>
                  <div class="text-xs text-muted">รวมคอลัมน์ชื่อสมาชิกยิม เปิดดูใน Excel หรือ Apple Numbers รองรับภาษาไทยสมบูรณ์</div>
                </div>
                <button type="button" class="btn btn-secondary btn-sm" id="btn-export-csv">
                  ${iconSvg('icon-download', 'icon-sm')}
                  <span>ส่งออก CSV</span>
                </button>
              </div>

              <div class="divider" style="margin: var(--space-1) 0;"></div>

              <!-- 4. Safe Reset -->
              <div class="row-between">
                <div>
                  <div style="font-weight: var(--weight-semibold); font-size: var(--text-sm);">ล้างข้อมูลในเครื่อง</div>
                  <div class="text-xs text-muted">ลบประวัติและรีเซ็ตการตั้งค่าทั้งหมดกลับเป็นค่าเริ่มต้น</div>
                </div>
                <button type="button" class="btn btn-danger-outline btn-sm" id="btn-reset-local-data">
                  ล้างข้อมูลในเครื่อง
                </button>
              </div>
            </div>
          </section>
        </div>
      </div>
    `;

    bindEvents();
  }

  function bindEvents() {
    // Interactive Workout Map (v2.2)
    const mapHost = container.querySelector('#stats-workout-map-host');
    if (mapHost) {
      activeStatsMapController = mountStatsWorkoutMap(mapHost, {
        mapLocations: summary.map_locations || [],
        unpinnedLocations: summary.unpinned_locations || [],
        memberships: allMemberships,
        onEditPin(loc) {
          const isGpsOnly = String(loc.key || '').startsWith('gps:');
          openPinModalForLocation(isGpsOnly ? '' : loc.name, loc);
        },
      });
    }

    container.querySelector('#btn-add-location-pin')?.addEventListener('click', () => {
      openPinModalForLocation('');
    });

    container.querySelectorAll('[data-pin-location]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const locName = btn.getAttribute('data-pin-location') || '';
        openPinModalForLocation(locName);
      });
    });

    // Chart Member Switcher
    container.querySelectorAll('[data-chart-member]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.selectedChartMemberId = btn.getAttribute('data-chart-member');
        draw();
      });
    });

    // Member Status Filter
    container.querySelectorAll('[data-member-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.memberFilter = btn.getAttribute('data-member-filter') || 'all';
        draw();
      });
    });

    // Add / Edit / Delete Member
    const openNewMember = () => openMembershipModal(null);
    container.querySelector('#btn-add-membership')?.addEventListener('click', openNewMember);
    container.querySelector('#btn-empty-add-member')?.addEventListener('click', openNewMember);
    container.querySelector('#btn-empty-chart-add-member')?.addEventListener('click', openNewMember);

    container.querySelectorAll('[data-edit-member]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-edit-member');
        const target = allMemberships.find((m) => m.id === id);
        if (target) openMembershipModal(target);
      });
    });

    container.querySelectorAll('[data-delete-member]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-delete-member');
        const target = allMemberships.find((m) => m.id === id);
        if (target) openDeleteMembershipModal(target);
      });
    });

    // Non-Gym Saved Locations Manager
    container.querySelector('#saved-location-add-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const input = container.querySelector('#new-saved-location');
      const name = String(input?.value || '').trim();
      if (!name) {
        showToast('กรุณากรอกชื่อสถานที่ก่อนเพิ่ม', 'error');
        return;
      }
      try {
        localEngine.addSavedLocation(name);
        if (input) input.value = '';
        showToast(`บันทึกสถานที่ '${name}' เรียบร้อย!`, 'success');
        onRefresh();
      } catch (err) {
        showToast(err?.message || 'ไม่สามารถเพิ่มสถานที่ได้', 'error');
      }
    });

    container.querySelectorAll('[data-remove-saved-loc]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const loc = btn.getAttribute('data-remove-saved-loc') || '';
        try {
          localEngine.removeSavedLocation(loc);
          showToast(`ลบสถานที่ '${loc}' เรียบร้อย`, 'success');
          onRefresh();
        } catch (err) {
          showToast(err?.message || 'ไม่สามารถลบสถานที่ได้', 'error');
        }
      });
    });

    // Profile Update
    container.querySelector('#profile-form')?.addEventListener('submit', (e) => {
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
        localEngine.updateProfile({
          display_name: displayName,
          timezone,
        });
        showToast('อัปเดตโปรไฟล์เรียบร้อย!', 'success');
        onRefresh();
      } catch (err) {
        showToast(err?.message || 'ไม่สามารถอัปเดตโปรไฟล์ได้', 'error');
        state.savingProfile = false;
        draw();
      }
    });

    // Backup Export / Import / CSV / Reset
    container.querySelector('#btn-export-json')?.addEventListener('click', () => {
      try {
        localEngine.downloadBackupJson();
        showToast('ดาวน์โหลดไฟล์สำรอง JSON (v2) เรียบร้อย! สามารถเซฟลง iCloud Drive ได้ทันที', 'success');
      } catch (err) {
        showToast(err?.message || 'ไม่สามารถส่งออกไฟล์ JSON ได้', 'error');
      }
    });

    container.querySelectorAll('input[name="import-mode"]').forEach((radio) => {
      radio.addEventListener('change', (e) => {
        state.importMode = e.target.value === 'replace' ? 'replace' : 'merge';
      });
    });

    const fileInput = container.querySelector('#input-import-json');
    container.querySelector('#btn-trigger-import-json')?.addEventListener('click', () => {
      fileInput?.click();
    });

    fileInput?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;

      const MAX_IMPORT_FILE_BYTES = 10 * 1024 * 1024;
      if (typeof file.size === 'number' && file.size > MAX_IMPORT_FILE_BYTES) {
        showToast('ไฟล์สำรองมีขนาดใหญ่เกิน 10 MB กรุณาเลือกไฟล์ขนาดไม่เกิน 10 MB', 'error', 5000);
        e.target.value = '';
        return;
      }

      state.importing = true;
      draw();

      try {
        const text = await readFileAsText(file);
        const result = localEngine.importBackupJson(text, { mode: state.importMode });
        const modeLabel = state.importMode === 'replace' ? 'แทนที่ข้อมูลทั้งหมด' : 'รวมข้อมูลสำเร็จ';
        const parts = [`เช็กอิน ${formatNumber(result.addedCount)} รายการ`];
        if (result.membershipsImported > 0) {
          parts.push(`สมาชิก ${formatNumber(result.membershipsImported)} ใบ`);
        }
        if (result.favoritesImported > 0) {
          parts.push(`ทางลัด ${formatNumber(result.favoritesImported)} รายการ`);
        }
        if (result.scheduledPlansImported > 0) {
          parts.push(`แผนล่วงหน้า ${formatNumber(result.scheduledPlansImported)} รายการ`);
        }
        if (result.locationPinsImported > 0) {
          parts.push(`หมุดสถานที่ ${formatNumber(result.locationPinsImported)} แห่ง`);
        }
        const skipSuffix =
          result.skippedCount > 0
            ? ` (ข้ามซ้ำ ${formatNumber(result.skippedCount)})`
            : '';
        showToast(`${modeLabel}: นำเข้า ${parts.join(', ')}${skipSuffix}`, 'success', 5500);
        onRefresh();
      } catch (err) {
        showToast(err?.message || 'ไฟล์สำรองไม่ถูกต้อง กรุณาตรวจสอบไฟล์ JSON', 'error', 5000);
        state.importing = false;
        draw();
      } finally {
        const currentInput = container.querySelector('#input-import-json');
        if (currentInput) currentInput.value = '';
      }
    });

    container.querySelector('#btn-export-csv')?.addEventListener('click', () => {
      try {
        localEngine.downloadCheckinsCsv();
        showToast('ดาวน์โหลดไฟล์ CSV เรียบร้อย! เปิดใน Excel / Apple Numbers ได้ทันที', 'success');
      } catch (err) {
        showToast(err?.message || 'ไม่สามารถส่งออกไฟล์ CSV ได้', 'error');
      }
    });

    container.querySelector('#btn-reset-local-data')?.addEventListener('click', () => {
      openResetConfirmModal();
    });
  }

  draw();

  if (pendingAction?.openAddMembership) {
    openMembershipModal(null);
  }

  return cleanupActiveMap;
}

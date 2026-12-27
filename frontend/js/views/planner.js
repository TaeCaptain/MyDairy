/**
 * Planner & Alerts View (ตาราง & เตือน)
 * - Weekly Planned Sessions Manager (Add / Edit / Delete -> PUT /api/v1/membership)
 * - Weekly Goal Days (1-7) & Inactivity Alert Threshold (1-30)
 * - Rest / Vacation Mode (rest_mode_until date picker + quick "พัก 7 วัน" / "ยกเลิกโหมดพัก")
 * - Browser Notification Opt-in + Test Notification + iOS Safari Add-to-Home-Screen notice
 * - Calendar Sync: Authenticated .ics Blob download + Google Calendar Quick-Add links
 */

import { api } from '../api.js';
import { CATEGORIES, CATEGORY_MAP, VENUES, WEEKDAYS } from '../constants.js';
import {
  getNotificationPermission,
  isIOSDevice,
  isStandalonePWA,
  requestNotificationPermission,
  sendTestNotification,
} from '../notifications.js';
import {
  addDaysISO,
  closeModal,
  escapeHtml,
  formatThaiDate,
  generateUUID,
  getTodayISO,
  iconSvg,
  openModal,
  showToast,
} from '../utils.js';

function buildMembershipPayload(membership, overrides = {}) {
  return {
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
    rest_mode_until: membership.rest_mode_until,
    ...overrides,
  };
}

export function renderPlannerView(container, ctx) {
  const { membership, summary, user, onRefresh } = ctx;
  const todayIso = getTodayISO(user?.timezone);

  const state = {
    savingGoals: false,
    savingRest: false,
    downloadingIcs: false,
    googleLinks: null,
    loadingGoogleLinks: true,
    notifPermission: getNotificationPermission(),
  };

  async function persistMembership(overrides, successMsg) {
    const payload = buildMembershipPayload(membership, overrides);
    await api.membership.update(payload);
    if (successMsg) showToast(successMsg, 'success');
    await onRefresh();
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
            <label class="field-label" for="ps-location">สถานที่ (ไม่บังคับ)</label>
            <input id="ps-location" name="location" type="text" maxlength="120" class="input" placeholder="เช่น Fitness First, สวนลุมพินี, Urban Playground" value="${escapeHtml(initial.location || '')}" />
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
          <p class="page-subtitle">วางแผนวันออกกำลังกายประจำสัปดาห์ ตั้งโหมดพัก และซิงก์ลงปฏิทินมือถือ</p>
        </div>
        <button type="button" class="btn btn-primary btn-sm" id="btn-add-session">+ เพิ่มตารางประจำ</button>
      </div>

      <div class="stack">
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

        <!-- Notifications & Calendar Sync Card -->
        <section class="card" aria-labelledby="sync-card-heading">
          <div class="card-header">
            <div>
              <h2 id="sync-card-heading" class="card-title">การแจ้งเตือน &amp; ซิงก์ปฏิทิน</h2>
              <p class="card-subtitle">เชื่อมต่อตารางออกกำลังกายเข้ากับ Apple Calendar, Google Calendar หรือ Outlook</p>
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
                <div class="text-xs text-muted">รองรับ Apple Calendar, Google Calendar และ Outlook (ตั้งเกิดซ้ำรายสัปดาห์ให้อัตโนมัติ)</div>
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
    const openNew = () => openSessionModal(null);
    container.querySelector('#btn-add-session')?.addEventListener('click', openNew);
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

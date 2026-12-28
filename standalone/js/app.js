/**
 * MyGym Diary — Standalone Offline-First SPA Entrypoint (v2.1)
 * Zero-Login: boots directly into #home using localEngine (localStorage).
 * Includes Scheduled Future Workout Plans & Smart Reminder Polling (boot, visibilitychange, 30s interval).
 */

import { NAV_TABS } from './constants.js';
import { localEngine } from './local-engine.js';
import {
  dispatchDueBrowserNotifications,
  evaluateScheduledPlanReminders,
} from './notifications.js';
import {
  escapeHtml,
  getBrandIconSrc,
  getInitials,
  iconSvg,
  showToast,
} from './utils.js';
import { renderCalendarView } from './views/calendar.js';
import { renderHomeView } from './views/home.js';
import { renderPlannerView } from './views/planner.js';
import { renderStatsView } from './views/stats.js';

const VALID_TABS = new Set(NAV_TABS.map((t) => t.id));
let activeViewCleanup = null;

const appState = {
  profile: null,
  membership: null,
  memberships: [],
  summary: null,
  checkins: [],
  scheduledPlans: [],
  reminders: null,
  activeTab: getTabFromHash(),
  pendingAction: null,
};

function getTabFromHash() {
  const hash = (window.location.hash || '').replace(/^#\/?/, '').trim();
  return VALID_TABS.has(hash) ? hash : 'home';
}

function getReminderSignature(rem) {
  if (!rem) return '';
  const due = (rem.dueAndOverduePlans || []).map((p) => `${p.id}:${p.urgency}`).join(',');
  const nb = (rem.nightBeforePlans || []).map((p) => p.id).join(',');
  const sd = (rem.sameDayAlertPlans || []).map((p) => `${p.id}:${p.minutes_until <= 0 ? 1 : 0}`).join(',');
  return `${rem.today}|${due}|${nb}|${sd}`;
}

function isUserActivelyEditing() {
  const modalRoot = document.getElementById('modal-root');
  if (modalRoot && modalRoot.children.length > 0) return true;
  const active = document.activeElement;
  if (!active) return false;
  const tag = active.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

function evaluateAndDispatchReminders({ allowRerender = false } = {}) {
  const prevSig = getReminderSignature(appState.reminders);
  const nextRem = evaluateScheduledPlanReminders(
    appState.scheduledPlans,
    appState.membership,
    appState.profile?.timezone
  );
  appState.reminders = nextRem;
  dispatchDueBrowserNotifications(nextRem);

  if (allowRerender && getReminderSignature(nextRem) !== prevSig && !isUserActivelyEditing()) {
    renderApp();
  }
}

function setTab(tabId, action = null) {
  if (!VALID_TABS.has(tabId)) return;
  appState.activeTab = tabId;
  appState.pendingAction = action;
  if (window.location.hash !== `#${tabId}`) {
    try {
      history.replaceState(null, '', `#${tabId}`);
    } catch {
      window.location.hash = `#${tabId}`;
    }
  }
  renderApp();
  window.scrollTo({ top: 0, behavior: 'instant' });
}

function refreshData() {
  try {
    appState.profile = localEngine.getProfile();
    appState.membership = localEngine.getMembership();
    appState.memberships = localEngine.listMemberships();
    appState.checkins = localEngine.listCheckins();
    appState.scheduledPlans = localEngine.listScheduledPlans();
    appState.summary = localEngine.getAnalyticsSummary();
    evaluateAndDispatchReminders({ allowRerender: false });
  } catch (err) {
    showToast(err?.message || 'ไม่สามารถโหลดข้อมูลจากเครื่องได้', 'error');
  }
  renderApp();
}

function renderApp() {
  const root = document.getElementById('app');
  if (!root || !appState.summary) return;

  if (typeof activeViewCleanup === 'function') {
    try {
      activeViewCleanup();
    } catch {
      // Ignore view teardown errors
    }
    activeViewCleanup = null;
  }

  const brandSrc = escapeHtml(getBrandIconSrc());
  const displayName = appState.profile?.display_name || 'My Gym Diary';
  const initials = getInitials(displayName);

  root.innerHTML = `
    <div class="app-shell">
      <!-- Desktop Left Sidebar Rail -->
      <aside class="desktop-sidebar" aria-label="แถบนำทางด้านข้าง">
        <div class="sidebar-header">
          <img src="${brandSrc}" alt="" class="brand-mark" width="32" height="32" />
          <div>
            <span class="brand-name">MyGym Diary</span>
            <span class="sidebar-brand-sub">Offline-First Gym ROI</span>
          </div>
        </div>

        <nav class="sidebar-nav" aria-label="เมนูหลัก">
          ${NAV_TABS.map(
            (tab) => `
            <button
              type="button"
              class="sidebar-nav-item"
              data-nav-tab="${tab.id}"
              ${appState.activeTab === tab.id ? 'aria-current="page"' : ''}
            >
              ${iconSvg(tab.icon, 'icon')}
              <span>${escapeHtml(tab.label)}</span>
            </button>
          `
          ).join('')}
        </nav>

        <div class="sidebar-footer">
          <div>
            <span class="local-status-badge" role="status">
              <span class="local-status-dot" aria-hidden="true"></span>
              <span>บันทึกในเครื่อง (ออฟไลน์พร้อมใช้)</span>
            </span>
          </div>
          <div class="sidebar-user">
            <span class="user-avatar" aria-hidden="true">${escapeHtml(initials)}</span>
            <div class="sidebar-user-meta">
              <div class="sidebar-user-name">${escapeHtml(displayName)}</div>
              <div class="sidebar-user-email">${escapeHtml(appState.profile?.timezone || 'Asia/Bangkok')}</div>
            </div>
          </div>
        </div>
      </aside>

      <!-- Mobile Sticky Topbar -->
      <header class="mobile-topbar">
        <div class="brand-lockup">
          <img src="${brandSrc}" alt="" class="brand-mark" width="30" height="30" />
          <span class="brand-name">MyGym Diary</span>
        </div>
        <div class="topbar-right">
          <span class="local-status-badge local-status-badge-compact" role="status" title="บันทึกในเครื่อง (ออฟไลน์พร้อมใช้)">
            <span class="local-status-dot" aria-hidden="true"></span>
            <span class="local-status-full">บันทึกในเครื่อง (ออฟไลน์พร้อมใช้)</span>
            <span class="local-status-short">ออฟไลน์พร้อมใช้</span>
          </span>
          <button type="button" class="user-chip-btn" id="btn-mobile-profile" aria-label="ไปที่หน้าโปรไฟล์และตั้งค่า">
            <span class="user-avatar" aria-hidden="true">${escapeHtml(initials)}</span>
            <span class="user-chip-name">${escapeHtml(displayName)}</span>
          </button>
        </div>
      </header>

      <!-- Main Active View Container -->
      <main id="main-view" class="app-main"></main>

      <!-- Mobile Fixed Bottom Tab Bar -->
      <nav class="bottom-nav" aria-label="เมนูหลักมือถือ">
        ${NAV_TABS.map(
          (tab) => `
          <button
            type="button"
            class="bottom-nav-item"
            data-nav-tab="${tab.id}"
            ${appState.activeTab === tab.id ? 'aria-current="page"' : ''}
          >
            ${iconSvg(tab.icon, 'icon')}
            <span>${escapeHtml(tab.shortLabel)}</span>
          </button>
        `
        ).join('')}
      </nav>
    </div>
  `;

  root.querySelectorAll('[data-nav-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      setTab(btn.getAttribute('data-nav-tab'));
    });
  });

  root.querySelector('#btn-mobile-profile')?.addEventListener('click', () => {
    setTab('stats');
  });

  const mainEl = root.querySelector('#main-view');
  if (!mainEl) return;

  const pendingAction = appState.pendingAction;
  appState.pendingAction = null;

  const viewCtx = {
    profile: appState.profile,
    membership: appState.membership,
    memberships: appState.memberships,
    summary: appState.summary,
    checkins: appState.checkins,
    scheduledPlans: appState.scheduledPlans,
    reminders: appState.reminders,
    pendingAction,
    getActiveTab: () => appState.activeTab,
    onRefresh: () => refreshData(),
    onNavigate: (tab, action = null) => setTab(tab, action),
  };

  if (appState.activeTab === 'home') {
    activeViewCleanup = renderHomeView(mainEl, viewCtx) || null;
  } else if (appState.activeTab === 'calendar') {
    activeViewCleanup = renderCalendarView(mainEl, viewCtx) || null;
  } else if (appState.activeTab === 'planner') {
    activeViewCleanup = renderPlannerView(mainEl, viewCtx) || null;
  } else if (appState.activeTab === 'stats') {
    activeViewCleanup = renderStatsView(mainEl, viewCtx) || null;
  }
}

function registerServiceWorker() {
  if (
    'serviceWorker' in navigator &&
    window.location.protocol !== 'file:' &&
    !window.__MYGYM_PORTABLE__
  ) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => {
        // Non-blocking if SW registration fails in private browsing
      });
    });
  }
}

function bootstrap() {
  registerServiceWorker();

  window.addEventListener('hashchange', () => {
    const nextTab = getTabFromHash();
    if (nextTab !== appState.activeTab) {
      appState.activeTab = nextTab;
      renderApp();
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      appState.scheduledPlans = localEngine.listScheduledPlans();
      evaluateAndDispatchReminders({ allowRerender: true });
    }
  });

  setInterval(() => {
    if (!document.hidden) {
      evaluateAndDispatchReminders({ allowRerender: true });
    }
  }, 30000);

  refreshData();
}

bootstrap();

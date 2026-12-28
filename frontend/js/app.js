/**
 * MyGym Diary — Main SPA Entrypoint & Coordinated State Controller
 */

import { api, getStoredToken, setStoredToken, setUnauthorizedHandler } from './api.js';
import { NAV_TABS } from './constants.js';
import {
  dispatchDueBrowserNotifications,
  evaluateScheduledPlanReminders,
} from './notifications.js';
import { closeModal, escapeHtml, getInitials, iconSvg, showToast } from './utils.js';
import { renderAuthView } from './views/auth.js';
import { renderCalendarView } from './views/calendar.js';
import { renderHomeView } from './views/home.js';
import { renderPlannerView } from './views/planner.js';
import { renderStatsView } from './views/stats.js';

const VALID_TABS = new Set(NAV_TABS.map((t) => t.id));

const appState = {
  user: null,
  membership: null,
  memberships: [],
  summary: null,
  checkins: [],
  scheduledPlans: [],
  activeTab: getTabFromHash(),
  pendingAction: null,
  loading: false,
  syncing: false,
  loadError: null,
  bootError: null,
  bootRetrying: false,
};

const REMINDER_POLL_INTERVAL_MS = 30000;
let reminderTimerId = null;
let reminderVisibilityBound = false;
let lastReminderSignature = '';
let activeViewCleanup = null;

function runActiveViewCleanup() {
  if (typeof activeViewCleanup === 'function') {
    const fn = activeViewCleanup;
    activeViewCleanup = null;
    try {
      fn();
    } catch {
      // Ignore cleanup errors on already-detached views
    }
  }
}

function buildReminderSignature(evaluation) {
  const dueSig = evaluation.dueAndOverduePlans
    .map((p) => `${p.id}:${p.state}:${p.plan_date}:${p.plan_time}`)
    .join(',');
  const nightSig = evaluation.nightBeforePlans
    .map((p) => `${p.id}:${p.plan_date}:${p.plan_time}`)
    .join(',');
  const sameDaySig = evaluation.sameDayAlertPlans
    .map((p) => `${p.id}:${p.plan_date}:${p.plan_time}`)
    .join(',');
  return `${dueSig}|${nightSig}|${sameDaySig}`;
}

function runReminderCheck({ notifyHomeOnChange = false } = {}) {
  if (!appState.user || !appState.membership) return;
  const tz = appState.user.timezone;
  const evaluation = evaluateScheduledPlanReminders(
    appState.scheduledPlans,
    appState.membership,
    tz
  );
  dispatchDueBrowserNotifications(appState.scheduledPlans, appState.membership, tz);

  const nextSig = buildReminderSignature(evaluation);
  const changed = nextSig !== lastReminderSignature;
  lastReminderSignature = nextSig;

  if (changed && notifyHomeOnChange && appState.activeTab === 'home') {
    window.dispatchEvent(new CustomEvent('mygym:reminders-updated'));
  }
}

function handleReminderVisibilityChange() {
  if (document.visibilityState === 'visible' && appState.user) {
    runReminderCheck({ notifyHomeOnChange: true });
  }
}

function startReminderScheduler() {
  stopReminderScheduler();
  if (!appState.user) return;
  runReminderCheck({ notifyHomeOnChange: false });
  reminderTimerId = window.setInterval(() => {
    runReminderCheck({ notifyHomeOnChange: true });
  }, REMINDER_POLL_INTERVAL_MS);
  if (!reminderVisibilityBound) {
    document.addEventListener('visibilitychange', handleReminderVisibilityChange);
    reminderVisibilityBound = true;
  }
}

function stopReminderScheduler() {
  if (reminderTimerId !== null) {
    window.clearInterval(reminderTimerId);
    reminderTimerId = null;
  }
  if (reminderVisibilityBound) {
    document.removeEventListener('visibilitychange', handleReminderVisibilityChange);
    reminderVisibilityBound = false;
  }
  lastReminderSignature = '';
}

function getTabFromHash() {
  const hash = (window.location.hash || '').replace(/^#\/?/, '').trim();
  return VALID_TABS.has(hash) ? hash : 'home';
}

function setTab(tabId, actionOptions = null) {
  if (!VALID_TABS.has(tabId)) return;
  appState.activeTab = tabId;
  appState.pendingAction = actionOptions || null;
  if (window.location.hash !== `#${tabId}`) {
    history.replaceState(null, '', `#${tabId}`);
  }
  renderApp();
  window.scrollTo({ top: 0, behavior: 'instant' });
}

function handleLogout({ silent = false } = {}) {
  runActiveViewCleanup();
  stopReminderScheduler();
  closeModal();
  setStoredToken(null);
  appState.user = null;
  appState.membership = null;
  appState.memberships = [];
  appState.summary = null;
  appState.checkins = [];
  appState.scheduledPlans = [];
  appState.pendingAction = null;
  appState.loadError = null;
  appState.bootError = null;
  appState.bootRetrying = false;
  appState.activeTab = 'home';
  if (!silent) {
    showToast('ออกจากระบบเรียบร้อยแล้ว', 'info');
  }
  renderApp();
}

setUnauthorizedHandler(() => {
  if (appState.user) {
    handleLogout({ silent: true });
    showToast('เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่อีกครั้ง', 'error');
  }
});

async function fetchAllData({ initial = false } = {}) {
  if (initial) {
    appState.loading = true;
    appState.loadError = null;
    renderApp();
  } else {
    appState.syncing = true;
    updateSyncIndicators();
  }

  try {
    const [summary, membership, memberships, checkins, scheduledPlans] = await Promise.all([
      api.analytics.summary(),
      api.membership.get(),
      api.memberships.list(),
      api.checkins.list(),
      api.plans.list().catch(() => []),
    ]);
    appState.summary = summary;
    appState.membership = membership;
    appState.memberships = Array.isArray(memberships)
      ? memberships
      : membership?.memberships || [];
    appState.checkins = checkins;
    appState.scheduledPlans = Array.isArray(scheduledPlans) ? scheduledPlans : [];
    appState.loadError = null;
    startReminderScheduler();
  } catch (err) {
    if (err?.status === 401) {
      return;
    }
    appState.loadError = err?.message || 'ไม่สามารถโหลดข้อมูลได้ กรุณาลองใหม่อีกครั้ง';
    showToast(appState.loadError, 'error');
  } finally {
    appState.loading = false;
    appState.syncing = false;
    renderApp();
  }
}

function updateSyncIndicators() {
  document.querySelectorAll('[data-sync-badge]').forEach((badge) => {
    badge.classList.toggle('is-syncing', appState.syncing);
    const label = badge.querySelector('[data-sync-label]');
    if (label) {
      label.textContent = appState.syncing ? 'กำลังซิงก์...' : 'ซิงก์แล้ว';
    }
  });
}

function renderSkeletons() {
  return `
    <div class="stack" aria-busy="true" aria-label="กำลังโหลดข้อมูล">
      <div class="skeleton" style="height: 36px; width: 220px;"></div>
      <div class="bento-2col">
        <div class="card"><div class="skeleton" style="height: 220px;"></div></div>
        <div class="card"><div class="skeleton" style="height: 220px;"></div></div>
      </div>
      <div class="card"><div class="skeleton" style="height: 150px;"></div></div>
    </div>
  `;
}

function renderLoadErrorCard() {
  return `
    <section class="card">
      <div class="empty-state">
        <p class="empty-state-title">ไม่สามารถโหลดข้อมูลได้</p>
        <p class="empty-state-desc">${escapeHtml(appState.loadError || 'กรุณาตรวจสอบการเชื่อมต่ออินเทอร์เน็ตแล้วลองใหม่อีกครั้ง')}</p>
        <button type="button" class="btn btn-primary" id="btn-retry-load">ลองใหม่อีกครั้ง</button>
      </div>
    </section>
  `;
}

function renderApp() {
  runActiveViewCleanup();
  const root = document.getElementById('app');
  if (!root) return;

  if (!appState.user) {
    if (appState.bootError && getStoredToken()) {
      root.innerHTML = `
        <div class="auth-page">
          <section class="auth-card" aria-labelledby="offline-boot-title">
            <div class="auth-header">
              <img src="/icons/icon.svg" alt="" width="48" height="48" class="auth-logo" />
              <h1 id="offline-boot-title" class="page-title" style="margin-top: 12px;">ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้</h1>
              <p class="page-subtitle" style="margin-top: 6px;">${escapeHtml(appState.bootError)}</p>
            </div>
            <div class="stack">
              <button type="button" class="btn btn-primary btn-block" id="btn-retry-boot" ${appState.bootRetrying ? 'disabled' : ''}>
                ${appState.bootRetrying ? '<span class="spinner" aria-hidden="true"></span>' : ''}
                <span>${appState.bootRetrying ? 'กำลังเชื่อมต่อ...' : 'ลองใหม่อีกครั้ง'}</span>
              </button>
              <button type="button" class="btn btn-ghost btn-sm btn-block" id="btn-boot-logout" ${appState.bootRetrying ? 'disabled' : ''}>
                ออกจากระบบและกลับไปหน้าเข้าสู่ระบบ
              </button>
            </div>
          </section>
        </div>
      `;
      root.querySelector('#btn-retry-boot')?.addEventListener('click', () => {
        bootSession();
      });
      root.querySelector('#btn-boot-logout')?.addEventListener('click', () => {
        handleLogout();
      });
      return;
    }

    renderAuthView(root, {
      onAuthenticated: async (user) => {
        appState.bootError = null;
        appState.bootRetrying = false;
        appState.user = user;
        await fetchAllData({ initial: true });
      },
    });
    return;
  }

  const initials = getInitials(appState.user.display_name);
  const syncText = appState.syncing ? 'กำลังซิงก์...' : 'ซิงก์แล้ว';
  const syncClass = appState.syncing ? 'is-syncing' : '';

  root.innerHTML = `
    <div class="app-shell">
      <!-- Desktop Left Sidebar Rail -->
      <aside class="desktop-sidebar" aria-label="แถบนำทางด้านข้าง">
        <div class="sidebar-header">
          <img src="/icons/icon.svg" alt="" class="brand-mark" width="32" height="32" />
          <div>
            <span class="brand-name">MyGym Diary</span>
            <span class="sidebar-brand-sub">Gym ROI &amp; Fitness PWA</span>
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
            <span class="sync-badge ${syncClass}" data-sync-badge>
              <span class="sync-dot" aria-hidden="true"></span>
              <span data-sync-label>${syncText}</span>
            </span>
          </div>
          <div class="sidebar-user">
            <span class="user-avatar" aria-hidden="true">${escapeHtml(initials)}</span>
            <div class="sidebar-user-meta">
              <div class="sidebar-user-name">${escapeHtml(appState.user.display_name)}</div>
              <div class="sidebar-user-email">${escapeHtml(appState.user.email)}</div>
            </div>
          </div>
          <button type="button" class="btn btn-ghost btn-sm btn-block" id="btn-sidebar-logout" style="justify-content: flex-start;">
            ${iconSvg('icon-logout', 'icon-sm')}
            <span>ออกจากระบบ</span>
          </button>
        </div>
      </aside>

      <!-- Mobile Sticky Topbar -->
      <header class="mobile-topbar">
        <div class="brand-lockup">
          <img src="/icons/icon.svg" alt="" class="brand-mark" width="30" height="30" />
          <span class="brand-name">MyGym Diary</span>
        </div>
        <div class="topbar-right">
          <span class="sync-badge ${syncClass}" data-sync-badge>
            <span class="sync-dot" aria-hidden="true"></span>
            <span data-sync-label>${syncText}</span>
          </span>
          <button type="button" class="user-chip-btn" id="btn-mobile-profile" aria-label="ไปที่หน้าโปรไฟล์และตั้งค่า">
            <span class="user-avatar" aria-hidden="true">${escapeHtml(initials)}</span>
            <span class="user-chip-name">${escapeHtml(appState.user.display_name)}</span>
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

  root.querySelector('#btn-sidebar-logout')?.addEventListener('click', () => {
    handleLogout();
  });

  const mainEl = root.querySelector('#main-view');
  if (!mainEl) return;

  if (appState.loading && !appState.summary) {
    mainEl.innerHTML = renderSkeletons();
    return;
  }

  if (appState.loadError && !appState.summary) {
    mainEl.innerHTML = renderLoadErrorCard();
    mainEl.querySelector('#btn-retry-load')?.addEventListener('click', () => {
      fetchAllData({ initial: true });
    });
    return;
  }

  const viewCtx = {
    user: appState.user,
    membership: appState.membership,
    memberships: appState.memberships,
    summary: appState.summary,
    checkins: appState.checkins,
    scheduledPlans: appState.scheduledPlans,
    getActiveTab: () => appState.activeTab,
    consumePendingAction: () => {
      const action = appState.pendingAction;
      appState.pendingAction = null;
      return action;
    },
    onRefresh: () => fetchAllData({ initial: false }),
    onBackgroundSync: async () => {
      try {
        const [summary, membership] = await Promise.all([
          api.analytics.summary(),
          api.membership.get(),
        ]);
        appState.summary = summary;
        appState.membership = membership;
      } catch {
        // Non-blocking background sync
      }
    },
    onNavigate: (tab, actionOptions = null) => setTab(tab, actionOptions),
    onUserUpdated: (updated) => {
      appState.user = updated;
    },
    onLogout: () => handleLogout(),
  };

  let cleanup = null;
  if (appState.activeTab === 'home') {
    cleanup = renderHomeView(mainEl, viewCtx);
  } else if (appState.activeTab === 'calendar') {
    cleanup = renderCalendarView(mainEl, viewCtx);
  } else if (appState.activeTab === 'planner') {
    cleanup = renderPlannerView(mainEl, viewCtx);
  } else if (appState.activeTab === 'stats') {
    cleanup = renderStatsView(mainEl, viewCtx);
  }
  if (typeof cleanup === 'function') {
    activeViewCleanup = cleanup;
  }
}

function setupOfflineIndicator() {
  const banner = document.getElementById('offline-banner');
  if (!banner) return;
  const update = () => {
    banner.hidden = navigator.onLine;
  };
  window.addEventListener('online', () => {
    update();
    if (appState.user) {
      showToast('กลับมาออนไลน์แล้ว กำลังซิงก์ข้อมูลล่าสุด...', 'info');
      fetchAllData({ initial: false });
    } else if (appState.bootError && getStoredToken()) {
      showToast('กลับมาออนไลน์แล้ว กำลังเชื่อมต่ออีกครั้ง...', 'info');
      bootSession();
    }
  });
  window.addEventListener('offline', update);
  update();
}

function registerServiceWorker() {
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch(() => {
        // Non-blocking if SW registration fails in private mode
      });
    });
  }
}

async function bootSession() {
  const token = getStoredToken();
  if (!token) {
    appState.bootError = null;
    appState.bootRetrying = false;
    renderApp();
    return;
  }

  appState.bootRetrying = true;
  if (appState.bootError) {
    renderApp();
  }

  try {
    const user = await api.auth.me();
    appState.bootError = null;
    appState.bootRetrying = false;
    appState.user = user;
    await fetchAllData({ initial: true });
  } catch (err) {
    appState.bootRetrying = false;
    if (err?.status === 401) {
      setStoredToken(null);
      appState.user = null;
      appState.bootError = null;
      renderApp();
      return;
    }
    // Preserve stored JWT on offline / transient errors (e.g., status 0, 503, fetch TypeError)
    appState.user = null;
    appState.bootError =
      err?.message || 'ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้ กรุณาตรวจสอบอินเทอร์เน็ตแล้วลองใหม่อีกครั้ง';
    renderApp();
  }
}

async function bootstrap() {
  setupOfflineIndicator();
  registerServiceWorker();

  window.addEventListener('hashchange', () => {
    const nextTab = getTabFromHash();
    if (nextTab !== appState.activeTab && appState.user) {
      appState.activeTab = nextTab;
      renderApp();
    }
  });

  await bootSession();
}

bootstrap();

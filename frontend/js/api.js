/**
 * MyGym Diary API Client
 * Matches FastAPI backend endpoints 100%, handles JWT Bearer auth and 401 auto-logout.
 */

import { TOKEN_STORAGE_KEY } from './constants.js';
import { downloadBlob } from './utils.js';

let unauthorizedHandler = null;

export function setUnauthorizedHandler(fn) {
  unauthorizedHandler = fn;
}

export function getStoredToken() {
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredToken(token) {
  try {
    if (token) {
      localStorage.setItem(TOKEN_STORAGE_KEY, token);
    } else {
      localStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota / privacy errors
  }
}

export class ApiError extends Error {
  constructor(message, status, payload = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.payload = payload;
  }
}

function extractErrorMessage(payload, status) {
  if (!payload) {
    if (status === 401) return 'เซสชันหมดอายุหรือข้อมูลเข้าสู่ระบบไม่ถูกต้อง';
    if (status === 404) return 'ไม่พบข้อมูลที่ต้องการ';
    if (status === 503) return 'ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้ กรุณาตรวจสอบอินเทอร์เน็ต';
    return `เกิดข้อผิดพลาด (${status})`;
  }
  if (typeof payload.detail === 'string') {
    const d = payload.detail;
    if (d === 'Invalid email or password.') return 'อีเมลหรือรหัสผ่านไม่ถูกต้อง';
    if (d === 'An account with this email already exists.') return 'อีเมลนี้ถูกใช้งานแล้ว';
    return d;
  }
  if (Array.isArray(payload.detail) && payload.detail.length > 0) {
    const first = payload.detail[0];
    const loc = Array.isArray(first.loc) ? first.loc.slice(1).join('.') : '';
    return loc ? `${loc}: ${first.msg}` : first.msg || 'ข้อมูลไม่ถูกต้อง';
  }
  return `เกิดข้อผิดพลาด (${status})`;
}

async function request(path, { method = 'GET', body, auth = true, responseType = 'json' } = {}) {
  const headers = {};
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (auth) {
    const token = getStoredToken();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
  }

  let res;
  try {
    res = await fetch(path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError('ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้ กรุณาตรวจสอบอินเทอร์เน็ต', 0);
  }

  if (res.status === 401 && auth) {
    setStoredToken(null);
    if (typeof unauthorizedHandler === 'function') {
      unauthorizedHandler();
    }
  }

  if (!res.ok) {
    let payload = null;
    try {
      payload = await res.json();
    } catch {
      payload = null;
    }
    throw new ApiError(extractErrorMessage(payload, res.status), res.status, payload);
  }

  if (res.status === 204) {
    return null;
  }

  if (responseType === 'blob') {
    return res.blob();
  }

  return res.json();
}

export const api = {
  auth: {
    register(payload) {
      return request('/api/v1/auth/register', { method: 'POST', body: payload, auth: false });
    },
    login(payload) {
      return request('/api/v1/auth/login', { method: 'POST', body: payload, auth: false });
    },
    me() {
      return request('/api/v1/auth/me');
    },
    updateMe(payload) {
      return request('/api/v1/auth/me', { method: 'PATCH', body: payload });
    },
  },

  membership: {
    get() {
      return request('/api/v1/membership');
    },
    update(payload) {
      return request('/api/v1/membership', { method: 'PUT', body: payload });
    },
  },

  memberships: {
    list() {
      return request('/api/v1/memberships');
    },
    create(payload) {
      return request('/api/v1/memberships', { method: 'POST', body: payload });
    },
    update(id, payload) {
      return request(`/api/v1/memberships/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: payload,
      });
    },
    remove(id) {
      return request(`/api/v1/memberships/${encodeURIComponent(id)}`, { method: 'DELETE' });
    },
  },

  listMemberships() {
    return request('/api/v1/memberships');
  },
  createMembership(payload) {
    return request('/api/v1/memberships', { method: 'POST', body: payload });
  },
  updateMembershipItem(id, payload) {
    return request(`/api/v1/memberships/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: payload,
    });
  },
  deleteMembershipItem(id) {
    return request(`/api/v1/memberships/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  checkins: {
    list(params = {}) {
      const qs = new URLSearchParams();
      if (params.venue_type) qs.set('venue_type', params.venue_type);
      if (params.membership_id) qs.set('membership_id', params.membership_id);
      if (params.category) qs.set('category', params.category);
      if (params.month) qs.set('month', params.month);
      if (params.from_date) qs.set('from_date', params.from_date);
      if (params.to_date) qs.set('to_date', params.to_date);
      const query = qs.toString();
      return request(`/api/v1/checkins${query ? `?${query}` : ''}`);
    },
    create(payload) {
      return request('/api/v1/checkins', { method: 'POST', body: payload });
    },
    update(id, payload) {
      return request(`/api/v1/checkins/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: payload,
      });
    },
    remove(id) {
      return request(`/api/v1/checkins/${encodeURIComponent(id)}`, { method: 'DELETE' });
    },
  },

  listCheckins(params = {}) {
    return api.checkins.list(params);
  },

  plans: {
    list(params = {}) {
      const qs = new URLSearchParams();
      if (params.status) qs.set('status', params.status);
      if (params.month) qs.set('month', params.month);
      if (params.from_date) qs.set('from_date', params.from_date);
      if (params.to_date) qs.set('to_date', params.to_date);
      const query = qs.toString();
      return request(`/api/v1/plans${query ? `?${query}` : ''}`);
    },
    create(payload) {
      return request('/api/v1/plans', { method: 'POST', body: payload });
    },
    update(planId, payload) {
      return request(`/api/v1/plans/${encodeURIComponent(planId)}`, {
        method: 'PATCH',
        body: payload,
      });
    },
    checkin(planId, payload) {
      return request(`/api/v1/plans/${encodeURIComponent(planId)}/checkin`, {
        method: 'POST',
        body: payload !== undefined ? payload : {},
      });
    },
    remove(planId) {
      return request(`/api/v1/plans/${encodeURIComponent(planId)}`, { method: 'DELETE' });
    },
  },

  analytics: {
    summary() {
      return request('/api/v1/analytics/summary');
    },
  },

  calendar: {
    async downloadIcs() {
      const blob = await request('/api/v1/calendar/plan.ics', { responseType: 'blob' });
      downloadBlob(blob, 'mygym-diary-plan.ics');
    },
    async downloadScheduledPlanIcs(planId, filename) {
      const blob = await request(`/api/v1/calendar/scheduled/${encodeURIComponent(planId)}.ics`, {
        responseType: 'blob',
      });
      downloadBlob(blob, filename || `mygym-plan-${planId}.ics`);
    },
    googleLinks() {
      return request('/api/v1/calendar/google-links');
    },
  },

  exportData: {
    async downloadJson() {
      const blob = await request('/api/v1/export/json', { responseType: 'blob' });
      downloadBlob(blob, 'mygym-diary-backup.json');
    },
    async downloadCsv() {
      const blob = await request('/api/v1/export/csv', { responseType: 'blob' });
      downloadBlob(blob, 'mygym-diary-checkins.csv');
    },
  },
};

export const listMemberships = () => api.listMemberships();
export const createMembership = (payload) => api.createMembership(payload);
export const updateMembershipItem = (id, payload) => api.updateMembershipItem(id, payload);
export const deleteMembershipItem = (id) => api.deleteMembershipItem(id);
export const listCheckins = (params) => api.listCheckins(params);

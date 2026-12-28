/**
 * MyGym Diary v2 — Zero-Server Offline-First Local Engine
 * Mirrors app/services/analytics.py, app/services/membership.py & app/services/calendar_export.py 100% client-side.
 * Persists data in localStorage with automatic zero-data-loss v1 -> v2 migration.
 */

import {
  ALL_CATEGORIES,
  EN_CATEGORY_LABELS,
  EN_VENUE_LABELS,
  NOTIFIED_PLANS_STORAGE_KEY,
  PREFS_STORAGE_KEY,
  STORAGE_KEYS,
  THAI_CATEGORY_LABELS,
  THAI_VENUE_LABELS,
  VALID_PLAN_STATUSES,
  VALID_REMINDER_MODES,
  VALID_VENUES,
} from './constants.js';
import {
  addDaysISO,
  diffDaysISO,
  downloadBlob,
  generateUUID,
  getMondayWeekdayISO,
  getTodayISO,
  getWeekStartMondayISO,
  isValidISODate,
} from './utils.js';

export const localEngine = (() => {
  const CATEGORY_SET = new Set(ALL_CATEGORIES);
  const VENUE_SET = new Set(VALID_VENUES);
  const REMINDER_MODE_SET = new Set(VALID_REMINDER_MODES);
  const PLAN_STATUS_SET = new Set(VALID_PLAN_STATUSES);
  const CATEGORY_ORDER = Object.fromEntries(ALL_CATEGORIES.map((c, idx) => [c, idx]));
  const RFC5545_BYDAY = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];
  const CLIENT_UUID_RE = /^[A-Za-z0-9_-]{1,64}$/;
  const TIME_HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
  const CSV_FORMULA_PREFIXES = ['=', '+', '-', '@', '\t', '\r', '\n'];
  const CSV_FORMULA_TRIGGER_CHARS = ['=', '+', '-', '@'];
  const MAX_IMPORT_BYTES = 10 * 1024 * 1024; // 10 MB safety cap
  const MAX_CHECKINS_IMPORT = 20000;
  const MAX_SCHEDULED_PLANS_IMPORT = 5000;
  const MAX_MEMBERSHIPS = 50;
  const MAX_LOCATIONS = 50;
  const MAX_LOCATION_PINS = 100;
  const MAX_FAVORITES = 30;

  // Fallback in-memory store if localStorage is blocked (e.g., restricted iframe)
  const memoryFallback = new Map();

  function round1(value) {
    return Math.round((Number(value) + Number.EPSILON) * 10) / 10;
  }

  function round2(value) {
    return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
  }

  function isPlainObject(val) {
    return val !== null && typeof val === 'object' && !Array.isArray(val);
  }

  function parseStrictNumber(val) {
    if (typeof val === 'number') {
      return Number.isFinite(val) ? val : NaN;
    }
    if (typeof val === 'string' && val.trim() !== '') {
      const num = Number(val);
      return Number.isFinite(num) ? num : NaN;
    }
    return NaN;
  }

  function detectDefaultTimezone() {
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (tz && isValidTimezone(tz)) return tz;
    } catch {
      // Fallback below
    }
    return 'Asia/Bangkok';
  }

  function isValidTimezone(tz) {
    if (typeof tz !== 'string') return false;
    const cleaned = tz.trim();
    if (!cleaned || cleaned.length > 64) return false;
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: cleaned });
      return true;
    } catch {
      return false;
    }
  }

  function storageGet(key) {
    try {
      const raw = window.localStorage.getItem(key);
      if (raw !== null) return JSON.parse(raw);
    } catch {
      if (memoryFallback.has(key)) return memoryFallback.get(key);
    }
    return null;
  }

  function storageSet(key, value) {
    memoryFallback.set(key, value);
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
    } catch (err) {
      throw new Error(
        err?.name === 'QuotaExceededError'
          ? 'พื้นที่จัดเก็บในเบราว์เซอร์เต็ม กรุณาส่งออกข้อมูลสำรองก่อนจัดการพื้นที่'
          : 'ไม่สามารถบันทึกข้อมูลลงในเครื่องได้'
      );
    }
  }

  function storageRemove(key) {
    memoryFallback.delete(key);
    try {
      window.localStorage.removeItem(key);
    } catch {
      // Ignore removal error
    }
  }

  function createDefaultProfile() {
    return {
      display_name: 'My Gym Diary',
      timezone: detectDefaultTimezone(),
      created_at: new Date().toISOString(),
    };
  }

  function createDefaultMembership(timezone) {
    const today = getTodayISO(timezone);
    const nowIso = new Date().toISOString();
    return {
      is_gym_member: true,
      gym_name: 'My Gym',
      total_cost: 18000,
      currency: 'THB',
      start_date: today,
      end_date: addDaysISO(today, 365),
      target_cost_per_visit: 150,
      weekly_goal_days: 3,
      planned_sessions: [],
      inactivity_alert_days: 4,
      rest_mode_until: null,
      saved_locations: [],
      location_pins: [],
      favorites: [],
      reminder_night_before_time: '20:00',
      reminder_same_day_lead_minutes: 60,
      created_at: nowIso,
      updated_at: nowIso,
    };
  }

  function cleanTags(rawTags) {
    if (rawTags === null || rawTags === undefined) return [];
    if (!Array.isArray(rawTags)) {
      throw new Error('แท็กการออกกำลังกายต้องเป็นรายการข้อความ');
    }
    if (rawTags.length > 20) {
      throw new Error('แท็กการออกกำลังกายใส่ได้สูงสุด 20 แท็ก');
    }
    const cleaned = [];
    const seen = new Set();
    for (const raw of rawTags) {
      if (typeof raw !== 'string') {
        throw new Error('แท็กการออกกำลังกายต้องเป็นข้อความ');
      }
      const tag = raw.trim();
      if (!tag) continue;
      if (tag.length > 40) {
        throw new Error('แต่ละแท็กต้องมีความยาวไม่เกิน 40 ตัวอักษร');
      }
      const key = tag.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        cleaned.push(tag);
      }
    }
    return cleaned;
  }

  function cleanLocations(rawLocations) {
    if (rawLocations === null || rawLocations === undefined) return [];
    if (!Array.isArray(rawLocations)) {
      throw new Error('รายการสถานที่ต้องเป็นรูปแบบ Array');
    }
    if (rawLocations.length > MAX_LOCATIONS) {
      throw new Error(`บันทึกสถานที่ได้สูงสุด ${MAX_LOCATIONS} รายการ`);
    }
    const cleaned = [];
    const seen = new Set();
    for (const raw of rawLocations) {
      if (typeof raw !== 'string') {
        throw new Error('ชื่อสถานที่แต่ละรายการต้องเป็นข้อความ');
      }
      const loc = raw.trim();
      if (!loc) continue;
      if (loc.length > 120) {
        throw new Error('ชื่อสถานที่ต้องมีความยาวไม่เกิน 120 ตัวอักษร');
      }
      const key = loc.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        cleaned.push(loc);
      }
    }
    return cleaned;
  }

  function cloneLocationPin(pin) {
    return {
      name: String(pin.name),
      latitude: pin.latitude === 0 ? 0 : Number(pin.latitude),
      longitude: pin.longitude === 0 ? 0 : Number(pin.longitude),
      address: pin.address ?? null,
    };
  }

  function validateLocationPin(raw) {
    if (!isPlainObject(raw)) {
      throw new Error('ข้อมูลหมุดสถานที่ (location_pin) ไม่ถูกต้อง');
    }
    if (typeof raw.name !== 'string' || !raw.name.trim()) {
      throw new Error('กรุณาระบุชื่อสถานที่สำหรับปักหมุด');
    }
    const name = raw.name.trim();
    if (name.length > 120) {
      throw new Error('ชื่อสถานที่ปักหมุดต้องมีความยาวไม่เกิน 120 ตัวอักษร');
    }

    const lat = parseStrictNumber(raw.latitude);
    if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
      throw new Error('ค่าละติจูด (latitude) ต้องเป็นตัวเลขระหว่าง -90 ถึง 90');
    }

    const lng = parseStrictNumber(raw.longitude);
    if (!Number.isFinite(lng) || lng < -180 || lng > 180) {
      throw new Error('ค่าลองจิจูด (longitude) ต้องเป็นตัวเลขระหว่าง -180 ถึง 180');
    }

    const address = normalizeOptionalString(raw.address, 240, 'ที่อยู่สถานที่');

    return {
      name,
      latitude: lat === 0 ? 0 : lat,
      longitude: lng === 0 ? 0 : lng,
      address,
    };
  }

  function cleanLocationPins(rawList) {
    if (rawList === null || rawList === undefined) return [];
    if (!Array.isArray(rawList)) {
      throw new Error('รายการหมุดสถานที่ (location_pins) ต้องเป็นรูปแบบ Array');
    }
    if (rawList.length > MAX_LOCATION_PINS) {
      throw new Error(`ปักหมุดสถานที่ได้สูงสุด ${MAX_LOCATION_PINS} แห่ง`);
    }
    const cleaned = [];
    const seen = new Set();
    for (let i = 0; i < rawList.length; i += 1) {
      let pin;
      try {
        pin = validateLocationPin(rawList[i]);
      } catch (err) {
        throw new Error(`หมุดสถานที่ลำดับที่ ${i + 1} ไม่ถูกต้อง: ${err.message}`);
      }
      const key = pin.name.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        cleaned.push(pin);
      }
    }
    return cleaned;
  }

  function parseOptionalCoordinates(rawLat, rawLng, { isImport = false } = {}) {
    const hasLat = rawLat !== null && rawLat !== undefined && (isImport || rawLat !== '');
    const hasLng = rawLng !== null && rawLng !== undefined && (isImport || rawLng !== '');

    if (hasLat !== hasLng) {
      throw new Error('ต้องระบุพิกัดละติจูดและลองจิจูดคู่กัน หรือเว้นว่างทั้งคู่');
    }
    if (!hasLat && !hasLng) {
      return { latitude: null, longitude: null };
    }

    const lat = parseStrictNumber(rawLat);
    if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
      throw new Error('ค่าละติจูด (latitude) ต้องเป็นตัวเลขระหว่าง -90 ถึง 90');
    }

    const lng = parseStrictNumber(rawLng);
    if (!Number.isFinite(lng) || lng < -180 || lng > 180) {
      throw new Error('ค่าลองจิจูด (longitude) ต้องเป็นตัวเลขระหว่าง -180 ถึง 180');
    }

    return {
      latitude: lat === 0 ? 0 : lat,
      longitude: lng === 0 ? 0 : lng,
    };
  }

  function normalizeOptionalString(value, maxLen, fieldLabel) {
    if (value === null || value === undefined || value === '') return null;
    if (typeof value !== 'string') {
      throw new Error(`${fieldLabel}ต้องเป็นข้อความ`);
    }
    const cleaned = value.trim();
    if (!cleaned) return null;
    if (cleaned.length > maxLen) {
      throw new Error(`${fieldLabel}ต้องมีความยาวไม่เกิน ${maxLen} ตัวอักษร`);
    }
    return cleaned;
  }

  function normalizeTimestamp(value, fallbackIso) {
    if (typeof value === 'string' && value.trim()) {
      const ms = Date.parse(value);
      if (!Number.isNaN(ms)) {
        return new Date(ms).toISOString();
      }
    }
    return fallbackIso;
  }

  function validatePlannedSessions(rawSessions) {
    if (rawSessions === null || rawSessions === undefined) return [];
    if (!Array.isArray(rawSessions)) {
      throw new Error('ตารางออกกำลังกายประจำสัปดาห์ไม่ถูกต้อง');
    }
    if (rawSessions.length > 50) {
      throw new Error('ตารางออกกำลังกายประจำสัปดาห์มีได้สูงสุด 50 รายการ');
    }

    const result = [];
    const seenIds = new Set();
    for (const item of rawSessions) {
      if (!isPlainObject(item)) {
        throw new Error('รูปแบบรายการในตารางออกกำลังกายไม่ถูกต้อง');
      }
      let id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : generateUUID();
      if (!CLIENT_UUID_RE.test(id)) {
        throw new Error('รหัสรายการตารางออกกำลังกายไม่ถูกต้อง');
      }
      if (seenIds.has(id)) {
        id = generateUUID();
      }
      seenIds.add(id);

      const weekday = parseStrictNumber(item.weekday);
      if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) {
        throw new Error('วันในสัปดาห์ต้องอยู่ระหว่าง 0 (จันทร์) ถึง 6 (อาทิตย์)');
      }

      const venueType = item.venue_type ?? 'gym';
      if (typeof venueType !== 'string' || !VENUE_SET.has(venueType)) {
        throw new Error('ประเภทสถานที่ในตารางต้องเป็น gym หรือ non_gym');
      }

      const category = item.category ?? 'weight_training';
      if (typeof category !== 'string' || !CATEGORY_SET.has(category)) {
        throw new Error('ประเภทกีฬาในตารางไม่ถูกต้อง');
      }

      const timeStr = typeof item.time === 'string' ? item.time.trim() : '';
      if (!TIME_HHMM_RE.test(timeStr)) {
        throw new Error('เวลาในตารางต้องอยู่ในรูปแบบ 24 ชม. (HH:MM)');
      }

      const location = normalizeOptionalString(item.location, 120, 'สถานที่ในตาราง');
      const note = normalizeOptionalString(item.note, 300, 'โน้ตในตาราง');

      result.push({
        id,
        weekday,
        venue_type: venueType,
        category,
        time: timeStr,
        location,
        note,
      });
    }
    return result;
  }

  function validateFavoriteItem(payload, { validMembershipIds = null, isImport = false } = {}) {
    if (!isPlainObject(payload)) {
      throw new Error('รูปแบบรายการทางลัด (Favorite) ไม่ถูกต้อง');
    }

    let id;
    if (payload.id === undefined || payload.id === null || payload.id === '') {
      id = generateUUID();
    } else if (typeof payload.id === 'string' && CLIENT_UUID_RE.test(payload.id.trim())) {
      id = payload.id.trim();
    } else {
      throw new Error('รหัสทางลัด (favorite id) ไม่ถูกต้อง');
    }

    if (typeof payload.label !== 'string' || !payload.label.trim()) {
      throw new Error('กรุณาระบุชื่อทางลัด');
    }
    const label = payload.label.trim();
    if (label.length > 80) {
      throw new Error('ชื่อทางลัดต้องมีความยาวไม่เกิน 80 ตัวอักษร');
    }

    const venueType = payload.venue_type ?? (isImport ? null : 'gym');
    if (typeof venueType !== 'string' || !VENUE_SET.has(venueType)) {
      throw new Error('ประเภทสถานที่ในทางลัดต้องเป็น gym หรือ non_gym');
    }

    let membershipId = null;
    if (venueType === 'gym') {
      const rawMsId = payload.membership_id;
      if (rawMsId !== null && rawMsId !== undefined && rawMsId !== '') {
        if (typeof rawMsId !== 'string' || !CLIENT_UUID_RE.test(rawMsId.trim())) {
          throw new Error('รหัสสมาชิกในทางลัดไม่ถูกต้อง');
        }
        const trimmedMsId = rawMsId.trim();
        if (!validMembershipIds || validMembershipIds.has(trimmedMsId)) {
          membershipId = trimmedMsId;
        }
      }
    }

    const category = payload.category ?? (isImport ? null : 'weight_training');
    if (typeof category !== 'string' || !CATEGORY_SET.has(category)) {
      throw new Error('ประเภทกีฬาในทางลัดไม่ถูกต้อง');
    }

    const locationName = normalizeOptionalString(payload.location_name, 120, 'ชื่อสถานที่ในทางลัด');

    let durationMinutes = null;
    if (
      payload.duration_minutes !== null &&
      payload.duration_minutes !== undefined &&
      (isImport || payload.duration_minutes !== '')
    ) {
      const dur = parseStrictNumber(payload.duration_minutes);
      if (!Number.isInteger(dur) || dur < 1 || dur > 1440) {
        throw new Error('ระยะเวลาในทางลัดต้องเป็นจำนวนเต็มระหว่าง 1 ถึง 1,440 นาที');
      }
      durationMinutes = dur;
    }

    const workoutTags = cleanTags(payload.workout_tags);
    const note = normalizeOptionalString(payload.note, 500, 'โน้ตในทางลัด');

    return {
      id,
      label,
      venue_type: venueType,
      membership_id: membershipId,
      category,
      location_name: locationName,
      duration_minutes: durationMinutes,
      workout_tags: workoutTags,
      note,
    };
  }

  function validateFavorites(rawFavorites, { validMembershipIds = null, isImport = false } = {}) {
    if (rawFavorites === null || rawFavorites === undefined) return [];
    if (!Array.isArray(rawFavorites)) {
      throw new Error('รายการทางลัดต้องเป็นรูปแบบ Array');
    }
    if (rawFavorites.length > MAX_FAVORITES) {
      throw new Error(`บันทึกทางลัดได้สูงสุด ${MAX_FAVORITES} รายการ`);
    }

    const result = [];
    const seenIds = new Set();
    for (let i = 0; i < rawFavorites.length; i += 1) {
      let clean;
      try {
        clean = validateFavoriteItem(rawFavorites[i], { validMembershipIds, isImport });
      } catch (err) {
        throw new Error(`ทางลัดลำดับที่ ${i + 1} ไม่ถูกต้อง: ${err.message}`);
      }
      if (seenIds.has(clean.id)) {
        let freshId = generateUUID();
        while (seenIds.has(freshId)) {
          freshId = generateUUID();
        }
        clean = { ...clean, id: freshId };
      }
      seenIds.add(clean.id);
      result.push(clean);
    }
    return result;
  }

  function validateMembershipItemPayload(payload, existing = null, { isImport = false } = {}) {
    if (!isPlainObject(payload)) {
      throw new Error('ข้อมูลสมาชิกยิมไม่ถูกต้อง');
    }

    let id;
    if (existing) {
      id = existing.id;
    } else if (isImport) {
      if (payload.id === undefined || payload.id === null || payload.id === '') {
        id = generateUUID();
      } else if (typeof payload.id === 'string' && CLIENT_UUID_RE.test(payload.id.trim())) {
        id = payload.id.trim();
      } else {
        throw new Error('รหัสสมาชิก (membership id) ไม่ถูกต้อง');
      }
    } else {
      id = generateUUID();
    }

    if (typeof payload.name !== 'string' || !payload.name.trim()) {
      throw new Error('กรุณาระบุชื่อสมาชิก / ฟิตเนส');
    }
    const name = payload.name.trim();
    if (name.length > 120) {
      throw new Error('ชื่อสมาชิกต้องมีความยาวไม่เกิน 120 ตัวอักษร');
    }

    const totalCost = parseStrictNumber(payload.total_cost);
    if (!Number.isFinite(totalCost) || totalCost < 0) {
      throw new Error('ค่าสมาชิกต้องเป็นตัวเลขตั้งแต่ 0 ขึ้นไป');
    }

    const currencyRaw = payload.currency ?? 'THB';
    if (typeof currencyRaw !== 'string' || !currencyRaw.trim() || currencyRaw.trim().length > 8) {
      throw new Error('รหัสสกุลเงินไม่ถูกต้อง');
    }
    const currency = currencyRaw.trim();

    if (!isValidISODate(payload.start_date)) {
      throw new Error('วันเริ่มสัญญาไม่ถูกต้อง (ต้องเป็น YYYY-MM-DD)');
    }
    if (!isValidISODate(payload.end_date)) {
      throw new Error('วันสิ้นสุดสัญญาไม่ถูกต้อง (ต้องเป็น YYYY-MM-DD)');
    }
    if (payload.end_date < payload.start_date) {
      throw new Error('วันสิ้นสุดสัญญาต้องไม่ก่อนวันเริ่มสัญญา');
    }

    let targetCost = null;
    const rawTarget = payload.target_cost_per_visit;
    if (rawTarget !== null && rawTarget !== undefined && (isImport || rawTarget !== '')) {
      const num = parseStrictNumber(rawTarget);
      if (!Number.isFinite(num) || num <= 0) {
        throw new Error('เป้าหมายต้นทุนต่อครั้งต้องเป็นตัวเลขที่มากกว่า 0');
      }
      targetCost = round2(num);
    }

    const locations = cleanLocations(payload.locations);

    let defaultCategory = null;
    const rawDefaultCat = payload.default_category;
    if (rawDefaultCat !== null && rawDefaultCat !== undefined && rawDefaultCat !== '') {
      if (typeof rawDefaultCat !== 'string' || !CATEGORY_SET.has(rawDefaultCat)) {
        throw new Error('ประเภทกีฬาเริ่มต้นไม่ถูกต้อง');
      }
      defaultCategory = rawDefaultCat;
    }

    if (isImport && payload.is_active !== undefined && typeof payload.is_active !== 'boolean') {
      throw new Error('ค่า is_active ของสมาชิกต้องเป็น true หรือ false');
    }
    const isActive =
      payload.is_active !== undefined ? Boolean(payload.is_active) : true;

    const nowIso = new Date().toISOString();
    const createdAt = existing?.created_at || normalizeTimestamp(payload.created_at, nowIso);
    const updatedAt = isImport ? normalizeTimestamp(payload.updated_at, createdAt) : nowIso;

    return {
      id,
      name,
      total_cost: round2(totalCost),
      currency,
      start_date: payload.start_date,
      end_date: payload.end_date,
      target_cost_per_visit: targetCost,
      locations,
      default_category: defaultCategory,
      is_active: isActive,
      created_at: createdAt,
      updated_at: updatedAt,
    };
  }

  function validateMembershipPayload(
    payload,
    existing = null,
    { isImport = false, validMembershipIds = null } = {}
  ) {
    if (!isPlainObject(payload)) {
      throw new Error('ข้อมูลการตั้งค่าสมาชิกยิมไม่ถูกต้อง');
    }

    if (isImport && typeof payload.is_gym_member !== 'boolean') {
      throw new Error('ค่า is_gym_member ในไฟล์สำรองต้องเป็น true หรือ false');
    }
    const isGymMember = isImport
      ? payload.is_gym_member
      : Boolean(payload.is_gym_member ?? true);

    if (typeof payload.gym_name !== 'string' || !payload.gym_name.trim()) {
      throw new Error('กรุณาระบุชื่อฟิตเนส / ยิม');
    }
    const gymName = payload.gym_name.trim();
    if (gymName.length > 120) {
      throw new Error('ชื่อฟิตเนสต้องมีความยาวไม่เกิน 120 ตัวอักษร');
    }

    const totalCost = parseStrictNumber(payload.total_cost);
    if (!Number.isFinite(totalCost) || totalCost < 0) {
      throw new Error('ค่าสมาชิกต้องเป็นตัวเลขตั้งแต่ 0 ขึ้นไป');
    }

    const currencyRaw = payload.currency ?? 'THB';
    if (typeof currencyRaw !== 'string' || !currencyRaw.trim() || currencyRaw.trim().length > 10) {
      throw new Error('รหัสสกุลเงินไม่ถูกต้อง');
    }
    const currency = currencyRaw.trim();

    if (!isValidISODate(payload.start_date)) {
      throw new Error('วันเริ่มสัญญาไม่ถูกต้อง (ต้องเป็น YYYY-MM-DD)');
    }
    if (!isValidISODate(payload.end_date)) {
      throw new Error('วันสิ้นสุดสัญญาไม่ถูกต้อง (ต้องเป็น YYYY-MM-DD)');
    }
    if (payload.end_date < payload.start_date) {
      throw new Error('วันสิ้นสุดสัญญาต้องไม่ก่อนวันเริ่มสัญญา');
    }

    let targetCost = null;
    const rawTarget = payload.target_cost_per_visit;
    if (rawTarget !== null && rawTarget !== undefined && (isImport || rawTarget !== '')) {
      const num = parseStrictNumber(rawTarget);
      if (!Number.isFinite(num) || num <= 0) {
        throw new Error('เป้าหมายต้นทุนต่อครั้งต้องเป็นตัวเลขที่มากกว่า 0');
      }
      targetCost = round2(num);
    }

    const weeklyGoalDays = parseStrictNumber(payload.weekly_goal_days);
    if (!Number.isInteger(weeklyGoalDays) || weeklyGoalDays < 1 || weeklyGoalDays > 7) {
      throw new Error('เป้าหมายต่อสัปดาห์ต้องเป็นจำนวนเต็มระหว่าง 1 ถึง 7 วัน');
    }

    const inactivityAlertDays = parseStrictNumber(payload.inactivity_alert_days);
    if (
      !Number.isInteger(inactivityAlertDays) ||
      inactivityAlertDays < 1 ||
      inactivityAlertDays > 30
    ) {
      throw new Error('เกณฑ์เตือนเมื่อเว้นช่วงต้องเป็นจำนวนเต็มระหว่าง 1 ถึง 30 วัน');
    }

    let restModeUntil = null;
    if (
      payload.rest_mode_until !== null &&
      payload.rest_mode_until !== undefined &&
      payload.rest_mode_until !== ''
    ) {
      if (!isValidISODate(payload.rest_mode_until)) {
        throw new Error('วันที่สิ้นสุดโหมดพักผ่อนไม่ถูกต้อง (ต้องเป็น YYYY-MM-DD)');
      }
      restModeUntil = payload.rest_mode_until;
    }

    const plannedSessions = validatePlannedSessions(payload.planned_sessions);

    const savedLocations =
      payload.saved_locations !== undefined
        ? cleanLocations(payload.saved_locations)
        : cleanLocations(existing?.saved_locations || []);

    const locationPins =
      payload.location_pins !== undefined
        ? cleanLocationPins(payload.location_pins)
        : (existing?.location_pins || []).map(cloneLocationPin);

    const favorites =
      payload.favorites !== undefined
        ? validateFavorites(payload.favorites, { validMembershipIds, isImport })
        : (existing?.favorites || []).map((f) => ({
            ...f,
            workout_tags: [...(f.workout_tags || [])],
          }));

    let reminderNightBeforeTime =
      existing?.reminder_night_before_time && TIME_HHMM_RE.test(existing.reminder_night_before_time)
        ? existing.reminder_night_before_time
        : '20:00';
    if (
      payload.reminder_night_before_time !== undefined &&
      payload.reminder_night_before_time !== null &&
      payload.reminder_night_before_time !== ''
    ) {
      if (
        typeof payload.reminder_night_before_time !== 'string' ||
        !TIME_HHMM_RE.test(payload.reminder_night_before_time.trim())
      ) {
        throw new Error('เวลาเตือนคืนก่อนหน้าต้องอยู่ในรูปแบบ 24 ชม. (HH:MM)');
      }
      reminderNightBeforeTime = payload.reminder_night_before_time.trim();
    }

    let reminderSameDayLeadMinutes =
      Number.isInteger(existing?.reminder_same_day_lead_minutes) &&
      existing.reminder_same_day_lead_minutes >= 0 &&
      existing.reminder_same_day_lead_minutes <= 720
        ? existing.reminder_same_day_lead_minutes
        : 60;
    if (
      payload.reminder_same_day_lead_minutes !== undefined &&
      payload.reminder_same_day_lead_minutes !== null &&
      payload.reminder_same_day_lead_minutes !== ''
    ) {
      const lead = parseStrictNumber(payload.reminder_same_day_lead_minutes);
      if (!Number.isInteger(lead) || lead < 0 || lead > 720) {
        throw new Error('เวลาเตือนล่วงหน้าในวันนั้นต้องเป็นจำนวนเต็มระหว่าง 0 ถึง 720 นาที');
      }
      reminderSameDayLeadMinutes = lead;
    }

    const nowIso = new Date().toISOString();

    return {
      is_gym_member: isGymMember,
      gym_name: gymName,
      total_cost: round2(totalCost),
      currency,
      start_date: payload.start_date,
      end_date: payload.end_date,
      target_cost_per_visit: targetCost,
      weekly_goal_days: weeklyGoalDays,
      planned_sessions: plannedSessions,
      inactivity_alert_days: inactivityAlertDays,
      rest_mode_until: restModeUntil,
      saved_locations: savedLocations,
      location_pins: locationPins,
      favorites,
      reminder_night_before_time: reminderNightBeforeTime,
      reminder_same_day_lead_minutes: reminderSameDayLeadMinutes,
      created_at: existing?.created_at || normalizeTimestamp(payload.created_at, nowIso),
      updated_at: nowIso,
    };
  }

  function validateCheckinRecord(payload, { defaultDate, isImport = false } = {}) {
    if (!isPlainObject(payload)) {
      throw new Error('รูปแบบข้อมูลเช็กอินไม่ถูกต้อง');
    }

    let clientUuid;
    if (payload.client_uuid === null || payload.client_uuid === undefined || payload.client_uuid === '') {
      clientUuid = generateUUID();
    } else if (typeof payload.client_uuid === 'string' && CLIENT_UUID_RE.test(payload.client_uuid)) {
      clientUuid = payload.client_uuid;
    } else {
      throw new Error('รหัสอ้างอิง client_uuid ไม่ถูกต้อง');
    }

    let checkinDate = payload.checkin_date;
    if (!checkinDate && !isImport && defaultDate) {
      checkinDate = defaultDate;
    }
    if (!isValidISODate(checkinDate)) {
      throw new Error('วันที่ออกกำลังกายไม่ถูกต้อง (ต้องเป็น YYYY-MM-DD)');
    }

    const venueType = payload.venue_type ?? (isImport ? null : 'gym');
    if (typeof venueType !== 'string' || !VENUE_SET.has(venueType)) {
      throw new Error('ประเภทสถานที่ต้องเป็น gym หรือ non_gym');
    }

    let membershipId = null;
    if (venueType === 'gym') {
      const rawMsId = payload.membership_id;
      if (rawMsId !== null && rawMsId !== undefined && rawMsId !== '') {
        if (typeof rawMsId !== 'string' || !CLIENT_UUID_RE.test(rawMsId.trim())) {
          throw new Error('รหัสสมาชิกยิม (membership_id) ไม่ถูกต้อง');
        }
        membershipId = rawMsId.trim();
      }
    }

    const category = payload.category ?? (isImport ? null : 'weight_training');
    if (typeof category !== 'string' || !CATEGORY_SET.has(category)) {
      throw new Error('ประเภทกีฬาไม่ถูกต้อง');
    }

    const locationName = normalizeOptionalString(payload.location_name, 120, 'ชื่อสถานที่');
    const coords = parseOptionalCoordinates(payload.latitude, payload.longitude, { isImport });
    const workoutTags = cleanTags(payload.workout_tags);

    let durationMinutes = null;
    if (
      payload.duration_minutes !== null &&
      payload.duration_minutes !== undefined &&
      (isImport || payload.duration_minutes !== '')
    ) {
      const dur = parseStrictNumber(payload.duration_minutes);
      if (!Number.isInteger(dur) || dur <= 0 || dur > 1440) {
        throw new Error('ระยะเวลาต้องเป็นจำนวนเต็มระหว่าง 1 ถึง 1,440 นาที');
      }
      durationMinutes = dur;
    }

    const note = normalizeOptionalString(payload.note, 1000, 'บันทึกเพิ่มเติม');
    const nowIso = new Date().toISOString();

    let id;
    if (isImport) {
      if (payload.id === undefined || payload.id === null || payload.id === '') {
        id = generateUUID();
      } else if (typeof payload.id === 'string' && CLIENT_UUID_RE.test(payload.id)) {
        id = payload.id;
      } else {
        throw new Error('รหัสรายการเช็กอิน (id) ไม่ถูกต้อง');
      }
    } else {
      id = generateUUID();
    }

    const createdAt = isImport ? normalizeTimestamp(payload.created_at, nowIso) : nowIso;
    const updatedAt = isImport ? normalizeTimestamp(payload.updated_at, createdAt) : nowIso;

    return {
      id,
      client_uuid: clientUuid,
      checkin_date: checkinDate,
      venue_type: venueType,
      membership_id: membershipId,
      category,
      location_name: locationName,
      latitude: coords.latitude,
      longitude: coords.longitude,
      workout_tags: workoutTags,
      duration_minutes: durationMinutes,
      note,
      created_at: createdAt,
      updated_at: updatedAt,
    };
  }

  function validateScheduledPlanRecord(payload, { existing = null, isImport = false } = {}) {
    if (!isPlainObject(payload)) {
      throw new Error('รูปแบบข้อมูลแผนออกกำลังกายไม่ถูกต้อง');
    }

    let id;
    if (existing) {
      id = existing.id;
    } else if (isImport) {
      if (payload.id === undefined || payload.id === null || payload.id === '') {
        id = generateUUID();
      } else if (typeof payload.id === 'string' && CLIENT_UUID_RE.test(payload.id.trim())) {
        id = payload.id.trim();
      } else {
        throw new Error('รหัสแผนออกกำลังกาย (id) ไม่ถูกต้อง');
      }
    } else {
      id = generateUUID();
    }

    const planDate = payload.plan_date;
    if (!isValidISODate(planDate)) {
      throw new Error('วันที่วางแผนไม่ถูกต้อง (ต้องเป็น YYYY-MM-DD)');
    }

    const rawTime =
      payload.plan_time !== undefined && payload.plan_time !== null && payload.plan_time !== ''
        ? payload.plan_time
        : isImport
          ? null
          : '18:00';
    if (typeof rawTime !== 'string' || !TIME_HHMM_RE.test(rawTime.trim())) {
      throw new Error('เวลาวางแผนต้องอยู่ในรูปแบบ 24 ชม. (HH:MM)');
    }
    const planTime = rawTime.trim();

    const venueType = payload.venue_type ?? (isImport ? null : 'gym');
    if (typeof venueType !== 'string' || !VENUE_SET.has(venueType)) {
      throw new Error('ประเภทสถานที่ในแผนต้องเป็น gym หรือ non_gym');
    }

    let membershipId = null;
    if (venueType === 'gym') {
      const rawMsId = payload.membership_id;
      if (rawMsId !== null && rawMsId !== undefined && rawMsId !== '') {
        if (typeof rawMsId !== 'string' || !CLIENT_UUID_RE.test(rawMsId.trim())) {
          throw new Error('รหัสสมาชิกยิมในแผนไม่ถูกต้อง');
        }
        membershipId = rawMsId.trim();
      }
    }

    const category = payload.category ?? (isImport ? null : 'weight_training');
    if (typeof category !== 'string' || !CATEGORY_SET.has(category)) {
      throw new Error('ประเภทกีฬาในแผนไม่ถูกต้อง');
    }

    const locationName = normalizeOptionalString(payload.location_name, 120, 'ชื่อสถานที่ในแผน');

    let durationMinutes = null;
    if (
      payload.duration_minutes !== null &&
      payload.duration_minutes !== undefined &&
      (isImport || payload.duration_minutes !== '')
    ) {
      const dur = parseStrictNumber(payload.duration_minutes);
      if (!Number.isInteger(dur) || dur < 1 || dur > 1440) {
        throw new Error('ระยะเวลาในแผนต้องเป็นจำนวนเต็มระหว่าง 1 ถึง 1,440 นาที');
      }
      durationMinutes = dur;
    }

    const workoutTags = cleanTags(payload.workout_tags);
    const note = normalizeOptionalString(payload.note, 1000, 'บันทึกเพิ่มเติมในแผน');

    const reminderMode = payload.reminder_mode ?? (isImport ? 'both' : 'both');
    if (typeof reminderMode !== 'string' || !REMINDER_MODE_SET.has(reminderMode)) {
      throw new Error('รูปแบบการแจ้งเตือนไม่ถูกต้อง');
    }

    let status;
    if (isImport) {
      status = payload.status ?? 'planned';
      if (typeof status !== 'string' || !PLAN_STATUS_SET.has(status)) {
        throw new Error('สถานะแผนออกกำลังกายไม่ถูกต้อง');
      }
    } else if (existing) {
      status = payload.status !== undefined ? payload.status : existing.status;
      if (typeof status !== 'string' || !PLAN_STATUS_SET.has(status)) {
        throw new Error('สถานะแผนออกกำลังกายไม่ถูกต้อง');
      }
    } else {
      status = 'planned';
    }

    let completedCheckinId = null;
    if (isImport) {
      const rawCid = payload.completed_checkin_id;
      if (rawCid !== null && rawCid !== undefined && rawCid !== '') {
        if (typeof rawCid !== 'string' || !CLIENT_UUID_RE.test(rawCid.trim())) {
          throw new Error('รหัสเช็กอินที่ผูกกับแผน (completed_checkin_id) ไม่ถูกต้อง');
        }
        if (status === 'completed') {
          completedCheckinId = rawCid.trim();
        }
      }
    } else if (existing) {
      completedCheckinId = existing.completed_checkin_id ?? null;
    }

    const nowIso = new Date().toISOString();
    const createdAt = existing?.created_at || normalizeTimestamp(payload.created_at, nowIso);
    const updatedAt = isImport ? normalizeTimestamp(payload.updated_at, createdAt) : nowIso;

    return {
      id,
      plan_date: planDate,
      plan_time: planTime,
      venue_type: venueType,
      membership_id: membershipId,
      category,
      location_name: locationName,
      duration_minutes: durationMinutes,
      workout_tags: workoutTags,
      note,
      reminder_mode: reminderMode,
      status,
      completed_checkin_id: completedCheckinId,
      created_at: createdAt,
      updated_at: updatedAt,
    };
  }

  function sortScheduledPlansAsc(list) {
    return [...list].sort((a, b) => {
      if (a.plan_date !== b.plan_date) {
        return String(a.plan_date).localeCompare(String(b.plan_date));
      }
      if (a.plan_time !== b.plan_time) {
        return String(a.plan_time || '').localeCompare(String(b.plan_time || ''));
      }
      return String(a.created_at || '').localeCompare(String(b.created_at || ''));
    });
  }

  function hydrateScheduledPlan(plan, memberNameMap) {
    const msId = plan.venue_type === 'gym' ? plan.membership_id ?? null : null;
    return {
      id: plan.id,
      plan_date: plan.plan_date,
      plan_time: plan.plan_time,
      venue_type: plan.venue_type,
      membership_id: msId,
      membership_name: msId ? memberNameMap.get(msId) || null : null,
      category: plan.category,
      location_name: plan.location_name ?? null,
      duration_minutes: plan.duration_minutes ?? null,
      workout_tags: [...(plan.workout_tags || [])],
      note: plan.note ?? null,
      reminder_mode: plan.reminder_mode || 'both',
      status: plan.status || 'planned',
      completed_checkin_id: plan.completed_checkin_id ?? null,
      created_at: plan.created_at,
      updated_at: plan.updated_at,
    };
  }

  function sortMembershipsList(list) {
    return [...list].sort((a, b) => {
      if (Boolean(a.is_active) !== Boolean(b.is_active)) {
        return a.is_active ? -1 : 1;
      }
      const cmpCreated = String(a.created_at || '').localeCompare(String(b.created_at || ''));
      if (cmpCreated !== 0) return cmpCreated;
      return String(a.id || '').localeCompare(String(b.id || ''));
    });
  }

  function cloneMembershipItem(item) {
    return {
      id: item.id,
      name: item.name,
      total_cost: round2(Number(item.total_cost || 0)),
      currency: item.currency || 'THB',
      start_date: item.start_date,
      end_date: item.end_date,
      target_cost_per_visit:
        item.target_cost_per_visit !== null && item.target_cost_per_visit !== undefined
          ? round2(Number(item.target_cost_per_visit))
          : null,
      locations: [...(item.locations || [])],
      default_category: item.default_category || null,
      is_active: Boolean(item.is_active),
      created_at: item.created_at,
      updated_at: item.updated_at,
    };
  }

  function cloneFavoriteItem(fav) {
    return {
      id: fav.id,
      label: fav.label,
      venue_type: fav.venue_type,
      membership_id: fav.venue_type === 'gym' ? fav.membership_id ?? null : null,
      category: fav.category,
      location_name: fav.location_name ?? null,
      duration_minutes: fav.duration_minutes ?? null,
      workout_tags: [...(fav.workout_tags || [])],
      note: fav.note ?? null,
    };
  }

  function syncPlanMirrorFromMemberships(plan, memberships) {
    const sorted = sortMembershipsList(memberships);
    const primary = sorted.find((m) => m.is_active) || null;
    const nowIso = new Date().toISOString();
    const nextPlan = {
      ...plan,
      saved_locations: [...(plan.saved_locations || [])],
      location_pins: (plan.location_pins || []).map(cloneLocationPin),
      favorites: (plan.favorites || []).map(cloneFavoriteItem),
      planned_sessions: (plan.planned_sessions || []).map((s) => ({ ...s })),
      reminder_night_before_time:
        typeof plan.reminder_night_before_time === 'string' &&
        TIME_HHMM_RE.test(plan.reminder_night_before_time)
          ? plan.reminder_night_before_time
          : '20:00',
      reminder_same_day_lead_minutes:
        Number.isInteger(plan.reminder_same_day_lead_minutes) &&
        plan.reminder_same_day_lead_minutes >= 0 &&
        plan.reminder_same_day_lead_minutes <= 720
          ? plan.reminder_same_day_lead_minutes
          : 60,
      updated_at: nowIso,
    };

    if (primary) {
      nextPlan.is_gym_member = true;
      nextPlan.gym_name = primary.name;
      nextPlan.total_cost = primary.total_cost;
      nextPlan.currency = primary.currency;
      nextPlan.start_date = primary.start_date;
      nextPlan.end_date = primary.end_date;
      nextPlan.target_cost_per_visit = primary.target_cost_per_visit;
    } else {
      nextPlan.is_gym_member = false;
    }

    storageSet(STORAGE_KEYS.MEMBERSHIP, nextPlan);
    return nextPlan;
  }

  function ensureInitialized() {
    let profile = storageGet(STORAGE_KEYS.PROFILE);
    if (!isPlainObject(profile) || typeof profile.display_name !== 'string') {
      profile = createDefaultProfile();
      storageSet(STORAGE_KEYS.PROFILE, profile);
    }

    let membership = storageGet(STORAGE_KEYS.MEMBERSHIP);
    let membershipDirty = false;
    if (!isPlainObject(membership) || !isValidISODate(membership.start_date)) {
      membership = createDefaultMembership(profile.timezone);
      membershipDirty = true;
    } else {
      if (!Array.isArray(membership.saved_locations)) {
        membership = { ...membership, saved_locations: [] };
        membershipDirty = true;
      }
      if (!Array.isArray(membership.location_pins)) {
        membership = { ...membership, location_pins: [] };
        membershipDirty = true;
      }
      if (!Array.isArray(membership.favorites)) {
        membership = { ...membership, favorites: [] };
        membershipDirty = true;
      }
      if (
        typeof membership.reminder_night_before_time !== 'string' ||
        !TIME_HHMM_RE.test(membership.reminder_night_before_time)
      ) {
        membership = { ...membership, reminder_night_before_time: '20:00' };
        membershipDirty = true;
      }
      if (
        !Number.isInteger(membership.reminder_same_day_lead_minutes) ||
        membership.reminder_same_day_lead_minutes < 0 ||
        membership.reminder_same_day_lead_minutes > 720
      ) {
        membership = { ...membership, reminder_same_day_lead_minutes: 60 };
        membershipDirty = true;
      }
    }
    if (membershipDirty) {
      storageSet(STORAGE_KEYS.MEMBERSHIP, membership);
    }

    let checkins = storageGet(STORAGE_KEYS.CHECKINS);
    if (!Array.isArray(checkins)) {
      checkins = [];
      storageSet(STORAGE_KEYS.CHECKINS, checkins);
    }

    let scheduledPlans = storageGet(STORAGE_KEYS.SCHEDULED_PLANS);
    if (!Array.isArray(scheduledPlans)) {
      scheduledPlans = [];
      storageSet(STORAGE_KEYS.SCHEDULED_PLANS, scheduledPlans);
    }

    // Automatic zero-data-loss v1 -> v2 migration
    let memberships = storageGet(STORAGE_KEYS.MEMBERSHIPS);
    if (!Array.isArray(memberships)) {
      memberships = [];
      if (membership.is_gym_member === true) {
        const nowIso = new Date().toISOString();
        const initial = {
          id: generateUUID(),
          name: membership.gym_name || 'My Gym',
          total_cost: round2(Number(membership.total_cost || 0)),
          currency: membership.currency || 'THB',
          start_date: membership.start_date,
          end_date: membership.end_date,
          target_cost_per_visit:
            membership.target_cost_per_visit !== null &&
            membership.target_cost_per_visit !== undefined
              ? round2(Number(membership.target_cost_per_visit))
              : null,
          locations: [],
          default_category: null,
          is_active: true,
          created_at: membership.created_at || nowIso,
          updated_at: membership.updated_at || nowIso,
        };
        memberships.push(initial);

        let checkinsMigrated = false;
        const migratedCheckins = checkins.map((c) => {
          if (c.venue_type === 'gym' && !c.membership_id) {
            checkinsMigrated = true;
            return { ...c, membership_id: initial.id };
          }
          if (c.venue_type === 'non_gym' && c.membership_id !== null) {
            checkinsMigrated = true;
            return { ...c, membership_id: null };
          }
          if (c.membership_id === undefined) {
            checkinsMigrated = true;
            return { ...c, membership_id: null };
          }
          return c;
        });
        if (checkinsMigrated) {
          checkins = migratedCheckins;
          storageSet(STORAGE_KEYS.CHECKINS, checkins);
        }
      }
      storageSet(STORAGE_KEYS.MEMBERSHIPS, memberships);
    }

    return { profile, membership, memberships, checkins, scheduledPlans };
  }

  function sortCheckinsDesc(list) {
    return [...list].sort((a, b) => {
      if (a.checkin_date !== b.checkin_date) {
        return b.checkin_date.localeCompare(a.checkin_date);
      }
      return String(b.created_at || '').localeCompare(String(a.created_at || ''));
    });
  }

  function sortCheckinsAsc(list) {
    return [...list].sort((a, b) => {
      if (a.checkin_date !== b.checkin_date) {
        return a.checkin_date.localeCompare(b.checkin_date);
      }
      return String(a.created_at || '').localeCompare(String(b.created_at || ''));
    });
  }

  function getPrimaryActiveMembership(memberships) {
    return sortMembershipsList(memberships).find((m) => m.is_active) || null;
  }

  function hydrateCheckin(item, memberNameMap) {
    const msId = item.venue_type === 'gym' ? item.membership_id ?? null : null;
    return {
      id: item.id,
      client_uuid: item.client_uuid,
      checkin_date: item.checkin_date,
      venue_type: item.venue_type,
      membership_id: msId,
      membership_name: msId ? memberNameMap.get(msId) || null : null,
      category: item.category,
      location_name: item.location_name ?? null,
      latitude:
        typeof item.latitude === 'number' && Number.isFinite(item.latitude)
          ? item.latitude === 0
            ? 0
            : item.latitude
          : null,
      longitude:
        typeof item.longitude === 'number' && Number.isFinite(item.longitude)
          ? item.longitude === 0
            ? 0
            : item.longitude
          : null,
      workout_tags: [...(item.workout_tags || [])],
      duration_minutes: item.duration_minutes ?? null,
      note: item.note ?? null,
      created_at: item.created_at,
      updated_at: item.updated_at,
    };
  }

  // ---------------------------------------------------------------------------
  // Profile & Global Plan CRUD
  // ---------------------------------------------------------------------------

  function getProfile() {
    const { profile } = ensureInitialized();
    return {
      display_name: profile.display_name,
      timezone: profile.timezone,
      created_at: profile.created_at,
    };
  }

  function updateProfile(patch) {
    if (!isPlainObject(patch)) {
      throw new Error('ข้อมูลโปรไฟล์ไม่ถูกต้อง');
    }
    const current = getProfile();
    const next = { ...current };

    if (patch.display_name !== undefined) {
      if (typeof patch.display_name !== 'string' || !patch.display_name.trim()) {
        throw new Error('กรุณากรอกชื่อที่แสดง');
      }
      const cleaned = patch.display_name.trim();
      if (cleaned.length > 100) {
        throw new Error('ชื่อที่แสดงต้องมีความยาวไม่เกิน 100 ตัวอักษร');
      }
      next.display_name = cleaned;
    }

    if (patch.timezone !== undefined) {
      if (!isValidTimezone(patch.timezone)) {
        throw new Error(`เขตเวลาไม่ถูกต้อง: ${String(patch.timezone)}`);
      }
      next.timezone = patch.timezone.trim();
    }

    storageSet(STORAGE_KEYS.PROFILE, next);
    return getProfile();
  }

  function getMembership() {
    const { membership, memberships } = ensureInitialized();
    return {
      is_gym_member: Boolean(membership.is_gym_member),
      gym_name: membership.gym_name,
      total_cost: round2(Number(membership.total_cost || 0)),
      currency: membership.currency,
      start_date: membership.start_date,
      end_date: membership.end_date,
      target_cost_per_visit:
        membership.target_cost_per_visit !== null && membership.target_cost_per_visit !== undefined
          ? round2(Number(membership.target_cost_per_visit))
          : null,
      weekly_goal_days: membership.weekly_goal_days,
      planned_sessions: (membership.planned_sessions || []).map((s) => ({ ...s })),
      inactivity_alert_days: membership.inactivity_alert_days,
      rest_mode_until: membership.rest_mode_until ?? null,
      saved_locations: [...(membership.saved_locations || [])],
      location_pins: (membership.location_pins || []).map(cloneLocationPin),
      favorites: (membership.favorites || []).map(cloneFavoriteItem),
      reminder_night_before_time: membership.reminder_night_before_time || '20:00',
      reminder_same_day_lead_minutes:
        Number.isInteger(membership.reminder_same_day_lead_minutes)
          ? membership.reminder_same_day_lead_minutes
          : 60,
      memberships: sortMembershipsList(memberships).map(cloneMembershipItem),
      created_at: membership.created_at,
      updated_at: membership.updated_at,
    };
  }

  function updateMembership(patch) {
    if (!isPlainObject(patch)) {
      throw new Error('ข้อมูลการตั้งค่าสมาชิกยิมไม่ถูกต้อง');
    }
    const { membership: existing, memberships } = ensureInitialized();
    const validMembershipIds = new Set(memberships.map((m) => m.id));
    const merged = {
      is_gym_member:
        patch.is_gym_member !== undefined ? patch.is_gym_member : existing.is_gym_member,
      gym_name: patch.gym_name !== undefined ? patch.gym_name : existing.gym_name,
      total_cost: patch.total_cost !== undefined ? patch.total_cost : existing.total_cost,
      currency: patch.currency !== undefined ? patch.currency : existing.currency,
      start_date: patch.start_date !== undefined ? patch.start_date : existing.start_date,
      end_date: patch.end_date !== undefined ? patch.end_date : existing.end_date,
      target_cost_per_visit:
        patch.target_cost_per_visit !== undefined
          ? patch.target_cost_per_visit
          : existing.target_cost_per_visit,
      weekly_goal_days:
        patch.weekly_goal_days !== undefined ? patch.weekly_goal_days : existing.weekly_goal_days,
      planned_sessions:
        patch.planned_sessions !== undefined ? patch.planned_sessions : existing.planned_sessions,
      inactivity_alert_days:
        patch.inactivity_alert_days !== undefined
          ? patch.inactivity_alert_days
          : existing.inactivity_alert_days,
      rest_mode_until:
        patch.rest_mode_until !== undefined ? patch.rest_mode_until : existing.rest_mode_until,
      saved_locations:
        patch.saved_locations !== undefined ? patch.saved_locations : existing.saved_locations,
      location_pins:
        patch.location_pins !== undefined ? patch.location_pins : existing.location_pins,
      favorites: patch.favorites !== undefined ? patch.favorites : existing.favorites,
      reminder_night_before_time:
        patch.reminder_night_before_time !== undefined
          ? patch.reminder_night_before_time
          : existing.reminder_night_before_time,
      reminder_same_day_lead_minutes:
        patch.reminder_same_day_lead_minutes !== undefined
          ? patch.reminder_same_day_lead_minutes
          : existing.reminder_same_day_lead_minutes,
    };

    const validated = validateMembershipPayload(merged, existing, { validMembershipIds });
    storageSet(STORAGE_KEYS.MEMBERSHIP, validated);
    return getMembership();
  }

  // ---------------------------------------------------------------------------
  // Multi-Membership CRUD
  // ---------------------------------------------------------------------------

  function listMemberships() {
    const { memberships } = ensureInitialized();
    return sortMembershipsList(memberships).map(cloneMembershipItem);
  }

  function createMembership(payload) {
    const { membership: plan, memberships } = ensureInitialized();
    if (memberships.length >= MAX_MEMBERSHIPS) {
      throw new Error(`เพิ่มสมาชิกยิมได้สูงสุด ${MAX_MEMBERSHIPS} รายการ`);
    }
    const created = validateMembershipItemPayload(payload, null, { isImport: false });
    const nextList = [...memberships, created];
    storageSet(STORAGE_KEYS.MEMBERSHIPS, nextList);
    syncPlanMirrorFromMemberships(plan, nextList);
    return cloneMembershipItem(created);
  }

  function updateMembershipItem(id, patch) {
    if (!isPlainObject(patch)) {
      throw new Error('ข้อมูลที่ต้องการแก้ไขสมาชิกไม่ถูกต้อง');
    }
    const { membership: plan, memberships } = ensureInitialized();
    const idx = memberships.findIndex((m) => m.id === id);
    if (idx === -1) {
      throw new Error('ไม่พบข้อมูลสมาชิกยิมที่ต้องการแก้ไข');
    }

    const existing = memberships[idx];
    const nonNullable = [
      'name',
      'total_cost',
      'currency',
      'start_date',
      'end_date',
      'locations',
      'is_active',
    ];
    for (const field of nonNullable) {
      if (Object.hasOwn(patch, field) && patch[field] === null) {
        throw new Error(`ฟิลด์ ${field} ต้องไม่เป็นค่าว่าง`);
      }
    }

    const merged = {
      name: Object.hasOwn(patch, 'name') ? patch.name : existing.name,
      total_cost: Object.hasOwn(patch, 'total_cost') ? patch.total_cost : existing.total_cost,
      currency: Object.hasOwn(patch, 'currency') ? patch.currency : existing.currency,
      start_date: Object.hasOwn(patch, 'start_date') ? patch.start_date : existing.start_date,
      end_date: Object.hasOwn(patch, 'end_date') ? patch.end_date : existing.end_date,
      target_cost_per_visit: Object.hasOwn(patch, 'target_cost_per_visit')
        ? patch.target_cost_per_visit
        : existing.target_cost_per_visit,
      locations: Object.hasOwn(patch, 'locations') ? patch.locations : existing.locations,
      default_category: Object.hasOwn(patch, 'default_category')
        ? patch.default_category
        : existing.default_category,
      is_active: Object.hasOwn(patch, 'is_active') ? patch.is_active : existing.is_active,
    };

    const updated = validateMembershipItemPayload(merged, existing, { isImport: false });
    const nextList = [...memberships];
    nextList[idx] = updated;
    storageSet(STORAGE_KEYS.MEMBERSHIPS, nextList);
    syncPlanMirrorFromMemberships(plan, nextList);
    return cloneMembershipItem(updated);
  }

  function deleteMembershipItem(id) {
    const { membership: plan, memberships, checkins, scheduledPlans } = ensureInitialized();
    const idx = memberships.findIndex((m) => m.id === id);
    if (idx === -1) {
      throw new Error('ไม่พบข้อมูลสมาชิกยิมที่ต้องการลบ');
    }

    const nextMemberships = memberships.filter((m) => m.id !== id);
    storageSet(STORAGE_KEYS.MEMBERSHIPS, nextMemberships);

    // Null membership_id on related check-ins without deleting workout history
    let checkinsChanged = false;
    const nextCheckins = checkins.map((c) => {
      if (c.membership_id === id) {
        checkinsChanged = true;
        return { ...c, membership_id: null };
      }
      return c;
    });
    if (checkinsChanged) {
      storageSet(STORAGE_KEYS.CHECKINS, nextCheckins);
    }

    // Null membership_id on related scheduled plans without deleting user plans
    let plansChanged = false;
    const nextScheduledPlans = scheduledPlans.map((p) => {
      if (p.membership_id === id) {
        plansChanged = true;
        return { ...p, membership_id: null };
      }
      return p;
    });
    if (plansChanged) {
      storageSet(STORAGE_KEYS.SCHEDULED_PLANS, nextScheduledPlans);
    }

    // Null membership_id on related favorites
    const nextFavorites = (plan.favorites || []).map((fav) =>
      fav.membership_id === id ? { ...fav, membership_id: null } : fav
    );
    const updatedPlan = {
      ...plan,
      favorites: nextFavorites,
    };
    syncPlanMirrorFromMemberships(updatedPlan, nextMemberships);
    return true;
  }

  // ---------------------------------------------------------------------------
  // Favorites & Saved Locations Convenience Helpers
  // ---------------------------------------------------------------------------

  function saveFavorite(favPayload) {
    const { membership: plan, memberships } = ensureInitialized();
    const existingFavs = plan.favorites || [];
    if (existingFavs.length >= MAX_FAVORITES) {
      throw new Error(`บันทึกทางลัดได้สูงสุด ${MAX_FAVORITES} รายการ`);
    }
    const validMembershipIds = new Set(memberships.map((m) => m.id));
    const clean = validateFavoriteItem(favPayload, { validMembershipIds, isImport: false });
    const existingIds = new Set(existingFavs.map((f) => f.id));
    if (existingIds.has(clean.id)) {
      clean.id = generateUUID();
    }
    const nextFavs = [...existingFavs, clean];
    updateMembership({ favorites: nextFavs });
    return cloneFavoriteItem(clean);
  }

  function updateFavorite(id, patch) {
    if (!isPlainObject(patch)) {
      throw new Error('ข้อมูลที่ต้องการแก้ไขทางลัดไม่ถูกต้อง');
    }
    const { membership: plan, memberships } = ensureInitialized();
    const existingFavs = plan.favorites || [];
    const idx = existingFavs.findIndex((f) => f.id === id);
    if (idx === -1) {
      throw new Error('ไม่พบทางลัดที่ต้องการแก้ไข');
    }
    const target = existingFavs[idx];
    const validMembershipIds = new Set(memberships.map((m) => m.id));
    const merged = {
      id: target.id,
      label: Object.hasOwn(patch, 'label') ? patch.label : target.label,
      venue_type: Object.hasOwn(patch, 'venue_type') ? patch.venue_type : target.venue_type,
      membership_id: Object.hasOwn(patch, 'membership_id')
        ? patch.membership_id
        : target.membership_id,
      category: Object.hasOwn(patch, 'category') ? patch.category : target.category,
      location_name: Object.hasOwn(patch, 'location_name')
        ? patch.location_name
        : target.location_name,
      duration_minutes: Object.hasOwn(patch, 'duration_minutes')
        ? patch.duration_minutes
        : target.duration_minutes,
      workout_tags: Object.hasOwn(patch, 'workout_tags') ? patch.workout_tags : target.workout_tags,
      note: Object.hasOwn(patch, 'note') ? patch.note : target.note,
    };
    const updated = validateFavoriteItem(merged, { validMembershipIds, isImport: false });
    const nextFavs = [...existingFavs];
    nextFavs[idx] = updated;
    updateMembership({ favorites: nextFavs });
    return cloneFavoriteItem(updated);
  }

  function deleteFavorite(id) {
    const { membership: plan } = ensureInitialized();
    const existingFavs = plan.favorites || [];
    const idx = existingFavs.findIndex((f) => f.id === id);
    if (idx === -1) {
      throw new Error('ไม่พบทางลัดที่ต้องการลบ');
    }
    const nextFavs = existingFavs.filter((f) => f.id !== id);
    updateMembership({ favorites: nextFavs });
    return true;
  }

  function addSavedLocation(locationName) {
    if (typeof locationName !== 'string' || !locationName.trim()) {
      throw new Error('กรุณาระบุชื่อสถานที่');
    }
    const trimmed = locationName.trim();
    if (trimmed.length > 120) {
      throw new Error('ชื่อสถานที่ต้องมีความยาวไม่เกิน 120 ตัวอักษร');
    }
    const { membership: plan } = ensureInitialized();
    const current = [...(plan.saved_locations || [])];
    const exists = current.some((l) => l.toLowerCase() === trimmed.toLowerCase());
    if (!exists) {
      if (current.length >= MAX_LOCATIONS) {
        throw new Error(`บันทึกสถานที่ได้สูงสุด ${MAX_LOCATIONS} รายการ`);
      }
      current.push(trimmed);
      updateMembership({ saved_locations: current });
    }
    return [...current];
  }

  function removeSavedLocation(locationName) {
    const target = String(locationName || '').trim().toLowerCase();
    const { membership: plan } = ensureInitialized();
    const next = (plan.saved_locations || []).filter((l) => l.toLowerCase() !== target);
    updateMembership({ saved_locations: next });
    return [...next];
  }

  function addMemberLocation(membershipId, locationName) {
    if (typeof locationName !== 'string' || !locationName.trim()) {
      throw new Error('กรุณาระบุชื่อสาขาหรือสถานที่');
    }
    const trimmed = locationName.trim();
    if (trimmed.length > 120) {
      throw new Error('ชื่อสาขาต้องมีความยาวไม่เกิน 120 ตัวอักษร');
    }
    const { memberships } = ensureInitialized();
    const target = memberships.find((m) => m.id === membershipId);
    if (!target) {
      throw new Error('ไม่พบข้อมูลสมาชิกยิมที่ระบุ');
    }
    const current = [...(target.locations || [])];
    const exists = current.some((l) => l.toLowerCase() === trimmed.toLowerCase());
    if (!exists) {
      if (current.length >= MAX_LOCATIONS) {
        throw new Error(`บันทึกสาขาได้สูงสุด ${MAX_LOCATIONS} แห่งต่อสมาชิก`);
      }
      current.push(trimmed);
      return updateMembershipItem(membershipId, { locations: current });
    }
    return cloneMembershipItem(target);
  }

  function listLocationPins() {
    const { membership: plan } = ensureInitialized();
    return (plan.location_pins || []).map(cloneLocationPin);
  }

  function upsertLocationPin(rawPin) {
    const clean = validateLocationPin(rawPin);
    const { membership: plan } = ensureInitialized();
    const current = (plan.location_pins || []).map(cloneLocationPin);
    const normKey = clean.name.toLowerCase();
    const idx = current.findIndex((p) => p.name.toLowerCase() === normKey);
    if (idx !== -1) {
      current[idx] = clean;
    } else {
      if (current.length >= MAX_LOCATION_PINS) {
        throw new Error(`ปักหมุดสถานที่ได้สูงสุด ${MAX_LOCATION_PINS} แห่ง`);
      }
      current.push(clean);
    }
    updateMembership({ location_pins: current });
    return cloneLocationPin(clean);
  }

  function deleteLocationPin(name) {
    const target = String(name || '').trim().toLowerCase();
    if (!target) return false;
    const { membership: plan } = ensureInitialized();
    const current = plan.location_pins || [];
    const next = current.filter((p) => String(p.name || '').trim().toLowerCase() !== target);
    if (next.length !== current.length) {
      updateMembership({ location_pins: next });
      return true;
    }
    return false;
  }

  // ---------------------------------------------------------------------------
  // Check-ins CRUD (v2 Multi-Membership Aware)
  // ---------------------------------------------------------------------------

  function listCheckins(filters = {}) {
    const { checkins, memberships } = ensureInitialized();
    const memberNameMap = new Map(memberships.map((m) => [m.id, m.name]));
    let result = checkins;

    if (filters && typeof filters === 'object') {
      if (filters.venue_type && VENUE_SET.has(filters.venue_type)) {
        result = result.filter((c) => c.venue_type === filters.venue_type);
      }
      if (filters.membership_id && typeof filters.membership_id === 'string') {
        result = result.filter((c) => c.membership_id === filters.membership_id);
      }
      if (filters.category && CATEGORY_SET.has(filters.category)) {
        result = result.filter((c) => c.category === filters.category);
      }
      if (typeof filters.month === 'string' && /^\d{4}-\d{2}$/.test(filters.month)) {
        result = result.filter((c) => String(c.checkin_date).startsWith(filters.month));
      }
      if (isValidISODate(filters.from_date)) {
        result = result.filter((c) => c.checkin_date >= filters.from_date);
      }
      if (isValidISODate(filters.to_date)) {
        result = result.filter((c) => c.checkin_date <= filters.to_date);
      }
    }

    return sortCheckinsDesc(result).map((c) => hydrateCheckin(c, memberNameMap));
  }

  function createCheckin(payload) {
    const { profile, memberships, checkins } = ensureInitialized();
    const memberNameMap = new Map(memberships.map((m) => [m.id, m.name]));
    const today = getTodayISO(profile.timezone);
    const record = validateCheckinRecord(payload, { defaultDate: today, isImport: false });

    // Resolve membership_id per v2 contract
    if (record.venue_type === 'non_gym') {
      record.membership_id = null;
    } else if (record.membership_id) {
      if (!memberNameMap.has(record.membership_id)) {
        throw new Error('ไม่พบข้อมูลสมาชิกยิมที่เลือก');
      }
    } else if (payload.membership_id === undefined) {
      const primary = getPrimaryActiveMembership(memberships);
      record.membership_id = primary ? primary.id : null;
    } else {
      record.membership_id = null;
    }

    // Idempotent on client_uuid
    const existing = checkins.find((c) => c.client_uuid === record.client_uuid);
    if (existing) {
      return hydrateCheckin(existing, memberNameMap);
    }

    const nextList = [...checkins, record];
    storageSet(STORAGE_KEYS.CHECKINS, nextList);
    return hydrateCheckin(record, memberNameMap);
  }

  function updateCheckin(id, patch) {
    if (!isPlainObject(patch)) {
      throw new Error('ข้อมูลที่ต้องการแก้ไขไม่ถูกต้อง');
    }
    const { memberships, checkins } = ensureInitialized();
    const memberNameMap = new Map(memberships.map((m) => [m.id, m.name]));
    const idx = checkins.findIndex((c) => c.id === id);
    if (idx === -1) {
      throw new Error('ไม่พบรายการเช็กอินที่ต้องการแก้ไข');
    }

    const existing = checkins[idx];
    const nextVenue = patch.venue_type !== undefined ? patch.venue_type : existing.venue_type;

    let nextMembershipId;
    if (nextVenue === 'non_gym') {
      nextMembershipId = null;
    } else if (Object.hasOwn(patch, 'membership_id')) {
      const rawMsId = patch.membership_id;
      if (rawMsId === null || rawMsId === '') {
        nextMembershipId = null;
      } else {
        const trimmed = typeof rawMsId === 'string' ? rawMsId.trim() : '';
        if (!trimmed || !memberNameMap.has(trimmed)) {
          throw new Error('ไม่พบข้อมูลสมาชิกยิมที่เลือก');
        }
        nextMembershipId = trimmed;
      }
    } else if (existing.membership_id) {
      nextMembershipId = existing.membership_id;
    } else if (existing.venue_type !== 'gym') {
      const primary = getPrimaryActiveMembership(memberships);
      nextMembershipId = primary ? primary.id : null;
    } else {
      nextMembershipId = null;
    }

    const latProvided = Object.hasOwn(patch, 'latitude');
    const lngProvided = Object.hasOwn(patch, 'longitude');
    if (latProvided !== lngProvided) {
      throw new Error('ต้องระบุพิกัดละติจูดและลองจิจูดคู่กัน หรือเว้นว่างทั้งคู่');
    }

    const merged = {
      checkin_date: patch.checkin_date !== undefined ? patch.checkin_date : existing.checkin_date,
      venue_type: nextVenue,
      membership_id: nextMembershipId,
      category: patch.category !== undefined ? patch.category : existing.category,
      location_name:
        patch.location_name !== undefined ? patch.location_name : existing.location_name,
      latitude: latProvided ? patch.latitude : (existing.latitude ?? null),
      longitude: lngProvided ? patch.longitude : (existing.longitude ?? null),
      workout_tags: patch.workout_tags !== undefined ? patch.workout_tags : existing.workout_tags,
      duration_minutes:
        patch.duration_minutes !== undefined ? patch.duration_minutes : existing.duration_minutes,
      note: patch.note !== undefined ? patch.note : existing.note,
      client_uuid: existing.client_uuid,
    };

    const validated = validateCheckinRecord(merged, { isImport: false });
    const updated = {
      ...validated,
      id: existing.id,
      client_uuid: existing.client_uuid,
      created_at: existing.created_at,
      updated_at: new Date().toISOString(),
    };

    const nextList = [...checkins];
    nextList[idx] = updated;
    storageSet(STORAGE_KEYS.CHECKINS, nextList);
    return hydrateCheckin(updated, memberNameMap);
  }

  function deleteCheckin(id) {
    const { checkins } = ensureInitialized();
    const idx = checkins.findIndex((c) => c.id === id);
    if (idx === -1) {
      throw new Error('ไม่พบรายการเช็กอินที่ต้องการลบ');
    }
    const nextList = checkins.filter((c) => c.id !== id);
    storageSet(STORAGE_KEYS.CHECKINS, nextList);
    return true;
  }

  // ---------------------------------------------------------------------------
  // Scheduled Future Workout Plans CRUD (v2.1)
  // ---------------------------------------------------------------------------

  function listScheduledPlans(filters = {}) {
    const { scheduledPlans, memberships } = ensureInitialized();
    const memberNameMap = new Map(memberships.map((m) => [m.id, m.name]));
    let result = scheduledPlans;

    if (filters && typeof filters === 'object') {
      if (filters.status && PLAN_STATUS_SET.has(filters.status)) {
        result = result.filter((p) => p.status === filters.status);
      }
      if (typeof filters.month === 'string' && /^\d{4}-\d{2}$/.test(filters.month)) {
        result = result.filter((p) => String(p.plan_date).startsWith(filters.month));
      }
      if (isValidISODate(filters.from_date)) {
        result = result.filter((p) => p.plan_date >= filters.from_date);
      }
      if (isValidISODate(filters.to_date)) {
        result = result.filter((p) => p.plan_date <= filters.to_date);
      }
    }

    return sortScheduledPlansAsc(result).map((p) => hydrateScheduledPlan(p, memberNameMap));
  }

  function createScheduledPlan(payload) {
    if (!isPlainObject(payload)) {
      throw new Error('ข้อมูลแผนออกกำลังกายไม่ถูกต้อง');
    }
    const { memberships, scheduledPlans } = ensureInitialized();
    if (scheduledPlans.length >= MAX_SCHEDULED_PLANS_IMPORT) {
      throw new Error(`บันทึกแผนออกกำลังกายได้สูงสุด ${MAX_SCHEDULED_PLANS_IMPORT} รายการ`);
    }
    const memberNameMap = new Map(memberships.map((m) => [m.id, m.name]));
    const record = validateScheduledPlanRecord(payload, { existing: null, isImport: false });

    if (record.venue_type === 'non_gym') {
      record.membership_id = null;
    } else if (record.membership_id) {
      if (!memberNameMap.has(record.membership_id)) {
        throw new Error('ไม่พบข้อมูลสมาชิกยิมที่เลือก');
      }
    } else if (payload.membership_id === undefined) {
      const primary = getPrimaryActiveMembership(memberships);
      record.membership_id = primary ? primary.id : null;
    } else {
      record.membership_id = null;
    }

    const nextList = [...scheduledPlans, record];
    storageSet(STORAGE_KEYS.SCHEDULED_PLANS, nextList);
    return hydrateScheduledPlan(record, memberNameMap);
  }

  function updateScheduledPlan(planId, patch) {
    if (!isPlainObject(patch)) {
      throw new Error('ข้อมูลที่ต้องการแก้ไขแผนไม่ถูกต้อง');
    }
    if (patch.status === 'completed') {
      throw new Error('กรุณาใช้ปุ่มเช็กอินตามแผนเพื่อเปลี่ยนสถานะแผนเป็นเสร็จสิ้น');
    }

    const { memberships, scheduledPlans } = ensureInitialized();
    const memberNameMap = new Map(memberships.map((m) => [m.id, m.name]));
    const idx = scheduledPlans.findIndex((p) => p.id === planId);
    if (idx === -1) {
      throw new Error('ไม่พบแผนออกกำลังกายที่ต้องการแก้ไข');
    }

    const existing = scheduledPlans[idx];
    const nextVenue = patch.venue_type !== undefined ? patch.venue_type : existing.venue_type;

    let nextMembershipId;
    if (nextVenue === 'non_gym') {
      nextMembershipId = null;
    } else if (Object.hasOwn(patch, 'membership_id')) {
      const rawMsId = patch.membership_id;
      if (rawMsId === null || rawMsId === '') {
        nextMembershipId = null;
      } else {
        const trimmed = typeof rawMsId === 'string' ? rawMsId.trim() : '';
        if (!trimmed || !memberNameMap.has(trimmed)) {
          throw new Error('ไม่พบข้อมูลสมาชิกยิมที่เลือก');
        }
        nextMembershipId = trimmed;
      }
    } else if (existing.membership_id && memberNameMap.has(existing.membership_id)) {
      nextMembershipId = existing.membership_id;
    } else if (existing.venue_type !== 'gym') {
      const primary = getPrimaryActiveMembership(memberships);
      nextMembershipId = primary ? primary.id : null;
    } else {
      nextMembershipId = null;
    }

    const merged = {
      plan_date: patch.plan_date !== undefined ? patch.plan_date : existing.plan_date,
      plan_time: patch.plan_time !== undefined ? patch.plan_time : existing.plan_time,
      venue_type: nextVenue,
      membership_id: nextMembershipId,
      category: patch.category !== undefined ? patch.category : existing.category,
      location_name:
        patch.location_name !== undefined ? patch.location_name : existing.location_name,
      duration_minutes:
        patch.duration_minutes !== undefined ? patch.duration_minutes : existing.duration_minutes,
      workout_tags: patch.workout_tags !== undefined ? patch.workout_tags : existing.workout_tags,
      note: patch.note !== undefined ? patch.note : existing.note,
      reminder_mode:
        patch.reminder_mode !== undefined ? patch.reminder_mode : existing.reminder_mode,
      status: patch.status !== undefined ? patch.status : existing.status,
    };

    const updated = validateScheduledPlanRecord(merged, { existing, isImport: false });
    const nextList = [...scheduledPlans];
    nextList[idx] = updated;
    storageSet(STORAGE_KEYS.SCHEDULED_PLANS, nextList);
    return hydrateScheduledPlan(updated, memberNameMap);
  }

  function checkinScheduledPlan(planId, overrides = {}) {
    if (overrides !== null && overrides !== undefined && !isPlainObject(overrides)) {
      throw new Error('ข้อมูลปรับแก้ก่อนเช็กอินไม่ถูกต้อง');
    }
    const safeOverrides = overrides || {};
    const { profile, memberships, scheduledPlans } = ensureInitialized();
    const memberNameMap = new Map(memberships.map((m) => [m.id, m.name]));
    const idx = scheduledPlans.findIndex((p) => p.id === planId);
    if (idx === -1) {
      throw new Error('ไม่พบแผนออกกำลังกายที่ต้องการเช็กอิน');
    }

    const plan = scheduledPlans[idx];
    if (plan.status === 'completed') {
      throw new Error('แผนนี้ถูกเช็กอินเรียบร้อยแล้ว ไม่สามารถเช็กอินซ้ำได้');
    }

    const today = getTodayISO(profile.timezone);
    const defaultCheckinDate = plan.plan_date <= today ? plan.plan_date : today;
    const checkinDate =
      safeOverrides.checkin_date !== undefined &&
      safeOverrides.checkin_date !== null &&
      safeOverrides.checkin_date !== ''
        ? safeOverrides.checkin_date
        : defaultCheckinDate;

    const venueType =
      safeOverrides.venue_type !== undefined ? safeOverrides.venue_type : plan.venue_type;

    let resolvedMembershipId = null;
    if (venueType === 'gym') {
      if (Object.hasOwn(safeOverrides, 'membership_id')) {
        resolvedMembershipId = safeOverrides.membership_id || null;
      } else if (plan.membership_id && memberNameMap.has(plan.membership_id)) {
        resolvedMembershipId = plan.membership_id;
      } else {
        resolvedMembershipId = null;
      }
    }

    const checkinPayload = {
      client_uuid: safeOverrides.client_uuid || generateUUID(),
      checkin_date: checkinDate,
      venue_type: venueType,
      membership_id: resolvedMembershipId,
      category: safeOverrides.category !== undefined ? safeOverrides.category : plan.category,
      location_name:
        safeOverrides.location_name !== undefined ? safeOverrides.location_name : plan.location_name,
      duration_minutes:
        safeOverrides.duration_minutes !== undefined
          ? safeOverrides.duration_minutes
          : plan.duration_minutes,
      workout_tags:
        safeOverrides.workout_tags !== undefined ? safeOverrides.workout_tags : plan.workout_tags,
      note: safeOverrides.note !== undefined ? safeOverrides.note : plan.note,
    };

    const checkin = createCheckin(checkinPayload);

    const updatedPlan = {
      ...plan,
      status: 'completed',
      completed_checkin_id: checkin.id,
      updated_at: new Date().toISOString(),
    };
    const nextList = [...scheduledPlans];
    nextList[idx] = updatedPlan;
    storageSet(STORAGE_KEYS.SCHEDULED_PLANS, nextList);

    return {
      plan: hydrateScheduledPlan(updatedPlan, memberNameMap),
      checkin,
    };
  }

  function deleteScheduledPlan(planId) {
    const { scheduledPlans } = ensureInitialized();
    const idx = scheduledPlans.findIndex((p) => p.id === planId);
    if (idx === -1) {
      throw new Error('ไม่พบแผนออกกำลังกายที่ต้องการลบ');
    }
    const nextList = scheduledPlans.filter((p) => p.id !== planId);
    storageSet(STORAGE_KEYS.SCHEDULED_PLANS, nextList);
    return true;
  }

  // ---------------------------------------------------------------------------
  // Analytics Engine v2 (Mirrors app/services/analytics.py 100%)
  // ---------------------------------------------------------------------------

  function shiftMonth(year, month, offset) {
    const total = year * 12 + (month - 1) + offset;
    return [Math.floor(total / 12), (((total % 12) + 12) % 12) + 1];
  }

  function monthEndISO(year, month) {
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  }

  function isWeekCoveredByRestMode(weekStartIso, todayIso, restModeUntilIso) {
    if (!restModeUntilIso) return false;
    const weekEndIso = addDaysISO(weekStartIso, 6);
    if (weekStartIso <= restModeUntilIso && restModeUntilIso <= weekEndIso) {
      return true;
    }
    if (restModeUntilIso >= todayIso && weekStartIso <= todayIso && todayIso <= weekEndIso) {
      return true;
    }
    return false;
  }

  function computeWeeklyStreak(checkinsAsc, todayIso, weeklyGoalDays, restModeUntilIso) {
    if (!checkinsAsc.length) return 0;

    const countsByWeek = new Map();
    let earliestWeek = null;
    for (const item of checkinsAsc) {
      if (item.checkin_date > todayIso) continue;
      const wStart = getWeekStartMondayISO(item.checkin_date);
      countsByWeek.set(wStart, (countsByWeek.get(wStart) || 0) + 1);
      if (earliestWeek === null || wStart < earliestWeek) {
        earliestWeek = wStart;
      }
    }

    if (earliestWeek === null) return 0;

    const currentWeekStart = getWeekStartMondayISO(todayIso);
    let streak = 0;

    if ((countsByWeek.get(currentWeekStart) || 0) >= weeklyGoalDays) {
      streak += 1;
    }
    let cursor = addDaysISO(currentWeekStart, -7);

    const tenYearsAgoWeek = addDaysISO(currentWeekStart, -520 * 7);
    const floorWeek = earliestWeek > tenYearsAgoWeek ? earliestWeek : tenYearsAgoWeek;

    while (cursor >= floorWeek) {
      const weekCount = countsByWeek.get(cursor) || 0;
      if (weekCount >= weeklyGoalDays) {
        streak += 1;
      } else if (isWeekCoveredByRestMode(cursor, todayIso, restModeUntilIso)) {
        // Rest mode preserves streak without incrementing it
      } else {
        break;
      }
      cursor = addDaysISO(cursor, -7);
    }

    return streak;
  }

  function computeRoiMetrics({
    rawTotalCost,
    startDate,
    endDate,
    targetCostPerVisit,
    periodCheckins,
    today,
  }) {
    const gymVisitsInPeriod = periodCheckins.length;
    const totalCost = round2(Number(rawTotalCost || 0));

    const currentCostPerVisit =
      gymVisitsInPeriod > 0 ? round2(totalCost / gymVisitsInPeriod) : null;
    const nextVisitCostPerVisit =
      totalCost > 0 ? round2(totalCost / (gymVisitsInPeriod + 1)) : 0.0;
    const savingsOnNextVisit =
      currentCostPerVisit !== null ? round2(currentCostPerVisit - nextVisitCostPerVisit) : null;

    let targetVisitsNeeded = null;
    if (targetCostPerVisit !== null && targetCostPerVisit > 0 && totalCost > 0) {
      targetVisitsNeeded = Math.ceil(totalCost / targetCostPerVisit);
    }

    const visitsRemainingToTarget =
      targetVisitsNeeded !== null ? Math.max(0, targetVisitsNeeded - gymVisitsInPeriod) : null;

    const daysTotal = Math.max(1, diffDaysISO(startDate, endDate) + 1);
    let daysElapsed;
    if (today < startDate) {
      daysElapsed = 0;
    } else if (today > endDate) {
      daysElapsed = daysTotal;
    } else {
      daysElapsed = diffDaysISO(startDate, today) + 1;
    }
    const daysRemaining = Math.max(0, daysTotal - daysElapsed);

    const timeProgressPct = round1((daysElapsed / daysTotal) * 100.0);
    const visitProgressPct =
      targetVisitsNeeded && targetVisitsNeeded > 0
        ? round1((gymVisitsInPeriod / targetVisitsNeeded) * 100.0)
        : null;

    let projectedAnnualVisits = null;
    let projectedCostPerVisit = null;
    if (daysElapsed >= 1 && gymVisitsInPeriod >= 1) {
      projectedAnnualVisits = round1((gymVisitsInPeriod / daysElapsed) * daysTotal);
      if (projectedAnnualVisits > 0) {
        projectedCostPerVisit = round2(totalCost / projectedAnnualVisits);
      }
    }

    let requiredWeeklyGymPace = null;
    if (visitsRemainingToTarget !== null) {
      if (visitsRemainingToTarget === 0) {
        requiredWeeklyGymPace = 0.0;
      } else if (daysRemaining > 0) {
        const remainingWeeks = Math.max(daysRemaining / 7.0, 1.0);
        requiredWeeklyGymPace = round2(visitsRemainingToTarget / remainingWeeks);
      }
    }

    return {
      total_cost: totalCost,
      gym_visits_in_period: gymVisitsInPeriod,
      current_cost_per_visit: currentCostPerVisit,
      next_visit_cost_per_visit: nextVisitCostPerVisit,
      savings_on_next_visit: savingsOnNextVisit,
      target_visits_needed: targetVisitsNeeded,
      visits_remaining_to_target: visitsRemainingToTarget,
      days_total: daysTotal,
      days_elapsed: daysElapsed,
      days_remaining: daysRemaining,
      time_progress_pct: timeProgressPct,
      visit_progress_pct: visitProgressPct,
      projected_annual_visits: projectedAnnualVisits,
      projected_cost_per_visit: projectedCostPerVisit,
      required_weekly_gym_pace: requiredWeeklyGymPace,
    };
  }

  function formatTwoDecimalsEn(num) {
    return Number(num).toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }

  function buildSmartAlerts(
    plan,
    todayIso,
    todayCheckins,
    roi,
    membershipsRoi,
    primaryMembershipId,
    overall
  ) {
    const alerts = [];
    const todayWeekday = getMondayWeekdayISO(todayIso);

    // 1. Today's planned sessions not yet completed
    if (!overall.is_rest_mode_active) {
      const completedPairs = new Set(
        todayCheckins.map((c) => `${c.venue_type}::${c.category}`)
      );
      for (const session of plan.planned_sessions || []) {
        if (session.weekday !== todayWeekday) continue;
        const venueType = session.venue_type || 'gym';
        const category = session.category || 'weight_training';
        if (completedPairs.has(`${venueType}::${category}`)) continue;

        const sessionId = String(session.id || `${todayWeekday}-${category}`);
        const timeStr = String(session.time || '');
        const location = session.location;
        const venueLabel = THAI_VENUE_LABELS[venueType] || venueType;
        const catLabel = THAI_CATEGORY_LABELS[category] || category;
        const locSuffix = location ? ` ที่ ${location}` : '';
        const timeSuffix = timeStr ? ` เวลา ${timeStr} น.` : '';

        alerts.push({
          id: `planned-${sessionId}`,
          type: 'planned_session_today',
          severity: 'info',
          title: `แผนวันนี้: ${catLabel}${timeSuffix}`,
          message: `คุณมีนัดออกกำลังกาย (${venueLabel}) ${catLabel}${timeSuffix}${locSuffix} อย่าลืมเช็คอินเมื่อเสร็จแล้วนะ!`,
        });
      }
    }

    // 2. Weekly catch-up alert (Thu=3 .. Sun=6)
    if (
      !overall.is_rest_mode_active &&
      todayWeekday >= 3 &&
      overall.this_week_total < plan.weekly_goal_days
    ) {
      const remaining = plan.weekly_goal_days - overall.this_week_total;
      const daysLeft = 7 - todayWeekday;
      alerts.push({
        id: 'weekly-catchup',
        type: 'weekly_catchup',
        severity: 'warning',
        title: `อีก ${remaining} ครั้งจะครบเป้าหมายสัปดาห์นี้`,
        message: `สัปดาห์นี้คุณออกกำลังกายไปแล้ว ${overall.this_week_total}/${plan.weekly_goal_days} ครั้ง เหลือเวลาอีก ${daysLeft} วัน มาเก็บให้ครบเพื่อรักษาสตรีคกัน!`,
      });
    }

    // 3. Inactivity alert
    if (
      !overall.is_rest_mode_active &&
      overall.days_since_last_workout !== null &&
      overall.days_since_last_workout >= plan.inactivity_alert_days
    ) {
      alerts.push({
        id: 'inactivity-alert',
        type: 'inactivity',
        severity: 'warning',
        title: `ไม่ได้บันทึกการออกกำลังกายมา ${overall.days_since_last_workout} วันแล้ว`,
        message: `ห่างจากการออกกำลังกายครั้งล่าสุด ${overall.days_since_last_workout} วัน (ตั้งเตือนไว้ที่ ${plan.inactivity_alert_days} วัน) แค่ขยับเบาๆ 20 นาทีก็นับเริ่มต้นใหม่ได้แล้ว!`,
      });
    }

    // 4. ROI target reached celebration (primary + secondary active memberships)
    if (
      roi.is_gym_member &&
      roi.target_cost_per_visit !== null &&
      roi.current_cost_per_visit !== null &&
      roi.current_cost_per_visit <= roi.target_cost_per_visit
    ) {
      alerts.push({
        id: 'roi-target-reached',
        type: 'roi_milestone',
        severity: 'success',
        title: 'คุ้มค่าตามเป้าหมายค่าสมาชิกยิมแล้ว!',
        message: `สมาชิก ${roi.gym_name} ของคุณเฉลี่ยเหลือ ${formatTwoDecimalsEn(roi.current_cost_per_visit)} ${roi.currency}/ครั้ง (เป้าหมาย ${formatTwoDecimalsEn(roi.target_cost_per_visit)} ${roi.currency}) จากการเข้ายิมทั้งหมด ${roi.gym_visits_in_period} ครั้ง`,
      });
    }

    for (const mRoi of membershipsRoi) {
      if (mRoi.membership_id === primaryMembershipId || !mRoi.is_active) continue;
      if (
        mRoi.target_cost_per_visit !== null &&
        mRoi.current_cost_per_visit !== null &&
        mRoi.current_cost_per_visit <= mRoi.target_cost_per_visit
      ) {
        alerts.push({
          id: `roi-target-reached-${mRoi.membership_id}`,
          type: 'roi_milestone',
          severity: 'success',
          title: `คุ้มค่าตามเป้าหมาย ${mRoi.name} แล้ว!`,
          message: `สมาชิก ${mRoi.name} ของคุณเฉลี่ยเหลือ ${formatTwoDecimalsEn(mRoi.current_cost_per_visit)} ${mRoi.currency}/ครั้ง (เป้าหมาย ${formatTwoDecimalsEn(mRoi.target_cost_per_visit)} ${mRoi.currency}) จากการใช้งานทั้งหมด ${mRoi.gym_visits_in_period} ครั้ง`,
        });
      }
    }

    // 5. Weekly goal met celebration
    if (overall.weekly_goal_met) {
      alerts.push({
        id: 'weekly-goal-met',
        type: 'weekly_goal_met',
        severity: 'success',
        title: 'พิชิตเป้าหมายสัปดาห์นี้สำเร็จแล้ว!',
        message: `ยอดเยี่ยมมาก! สัปดาห์นี้คุณออกกำลังกายครบ ${overall.this_week_total}/${overall.weekly_goal_days} ครั้งแล้ว (สตรีคต่อเนื่อง ${overall.weekly_streak} สัปดาห์)`,
      });
    }

    return alerts;
  }

  function buildMapLocationAnalytics(plan, checkins, membershipNameById) {
    const pinByName = new Map();
    const mapGroups = new Map();

    for (const rawPin of plan.location_pins || []) {
      if (!isPlainObject(rawPin)) continue;
      const rawName = typeof rawPin.name === 'string' ? rawPin.name.trim() : '';
      const lat = rawPin.latitude;
      const lng = rawPin.longitude;
      if (
        !rawName ||
        typeof lat !== 'number' ||
        !Number.isFinite(lat) ||
        typeof lng !== 'number' ||
        !Number.isFinite(lng)
      ) {
        continue;
      }
      const normName = rawName.toLowerCase();
      if (pinByName.has(normName)) continue;

      const normLat = lat === 0 ? 0 : lat;
      const normLng = lng === 0 ? 0 : lng;
      const cleanAddress =
        rawPin.address !== null && rawPin.address !== undefined
          ? String(rawPin.address).trim() || null
          : null;

      const key = `loc:${normName}`;
      pinByName.set(normName, {
        key,
        name: rawName,
        latitude: normLat,
        longitude: normLng,
        address: cleanAddress,
      });
      mapGroups.set(key, {
        key,
        name: rawName,
        latitude: normLat,
        longitude: normLng,
        address: cleanAddress,
        total_visits: 0,
        gym_visits: 0,
        non_gym_visits: 0,
        categories: new Map(),
        membership_ids: [],
        membership_names: [],
        last_visit_date: null,
      });
    }

    const unpinnedGroups = new Map();

    for (const c of checkins) {
      const cleanLoc = typeof c.location_name === 'string' ? c.location_name.trim() : '';
      const normLoc = cleanLoc.toLowerCase();

      let targetGroup = null;
      const hasCoords =
        typeof c.latitude === 'number' &&
        Number.isFinite(c.latitude) &&
        typeof c.longitude === 'number' &&
        Number.isFinite(c.longitude);

      if (hasCoords) {
        const lat = c.latitude === 0 ? 0 : c.latitude;
        const lng = c.longitude === 0 ? 0 : c.longitude;
        if (cleanLoc) {
          const key = `loc:${normLoc}`;
          if (!mapGroups.has(key)) {
            mapGroups.set(key, {
              key,
              name: cleanLoc,
              latitude: lat,
              longitude: lng,
              address: null,
              total_visits: 0,
              gym_visits: 0,
              non_gym_visits: 0,
              categories: new Map(),
              membership_ids: [],
              membership_names: [],
              last_visit_date: null,
            });
          }
          targetGroup = mapGroups.get(key);
        } else {
          const key = `gps:${lat.toFixed(4)},${lng.toFixed(4)}`;
          if (!mapGroups.has(key)) {
            mapGroups.set(key, {
              key,
              name: 'ตำแหน่ง GPS',
              latitude: lat,
              longitude: lng,
              address: null,
              total_visits: 0,
              gym_visits: 0,
              non_gym_visits: 0,
              categories: new Map(),
              membership_ids: [],
              membership_names: [],
              last_visit_date: null,
            });
          }
          targetGroup = mapGroups.get(key);
        }
      } else if (normLoc && pinByName.has(normLoc)) {
        const pinKey = pinByName.get(normLoc).key;
        targetGroup = mapGroups.get(pinKey);
      } else if (cleanLoc) {
        if (!unpinnedGroups.has(normLoc)) {
          unpinnedGroups.set(normLoc, {
            name: cleanLoc,
            total_visits: 0,
            gym_visits: 0,
            non_gym_visits: 0,
            last_visit_date: null,
          });
        }
        const ug = unpinnedGroups.get(normLoc);
        ug.total_visits += 1;
        if (c.venue_type === 'gym') {
          ug.gym_visits += 1;
        } else {
          ug.non_gym_visits += 1;
        }
        if (ug.last_visit_date === null || c.checkin_date > ug.last_visit_date) {
          ug.last_visit_date = c.checkin_date;
        }
        continue;
      } else {
        continue;
      }

      if (!targetGroup) continue;

      targetGroup.total_visits += 1;
      if (c.venue_type === 'gym') {
        targetGroup.gym_visits += 1;
      } else {
        targetGroup.non_gym_visits += 1;
      }
      targetGroup.categories.set(c.category, (targetGroup.categories.get(c.category) || 0) + 1);
      if (c.membership_id !== null && c.membership_id !== undefined) {
        if (!targetGroup.membership_ids.includes(c.membership_id)) {
          targetGroup.membership_ids.push(c.membership_id);
        }
        const mName = membershipNameById.get(c.membership_id);
        if (mName && !targetGroup.membership_names.includes(mName)) {
          targetGroup.membership_names.push(mName);
        }
      }
      if (targetGroup.last_visit_date === null || c.checkin_date > targetGroup.last_visit_date) {
        targetGroup.last_visit_date = c.checkin_date;
      }
    }

    const compareMapItems = (a, b) => {
      if (b.total_visits !== a.total_visits) return b.total_visits - a.total_visits;
      const aLow = a.name.toLowerCase();
      const bLow = b.name.toLowerCase();
      if (aLow !== bLow) return aLow < bLow ? -1 : 1;
      if (a.name !== b.name) return a.name < b.name ? -1 : 1;
      return 0;
    };

    const mapLocations = [];
    for (const grp of mapGroups.values()) {
      const sortedCatEntries = [...grp.categories.entries()].sort(
        (a, b) => (CATEGORY_ORDER[a[0]] ?? 99) - (CATEGORY_ORDER[b[0]] ?? 99)
      );
      const catCounts = {};
      for (const [cat, cnt] of sortedCatEntries) {
        catCounts[cat] = cnt;
      }

      let topCategory = null;
      if (sortedCatEntries.length > 0) {
        topCategory = sortedCatEntries.reduce((best, cur) => {
          if (cur[1] !== best[1]) return cur[1] > best[1] ? cur : best;
          return (CATEGORY_ORDER[cur[0]] ?? 99) < (CATEGORY_ORDER[best[0]] ?? 99) ? cur : best;
        })[0];
      }

      mapLocations.push({
        key: grp.key,
        name: grp.name,
        latitude: grp.latitude,
        longitude: grp.longitude,
        address: grp.address,
        total_visits: grp.total_visits,
        gym_visits: grp.gym_visits,
        non_gym_visits: grp.non_gym_visits,
        top_category: topCategory,
        categories: catCounts,
        membership_ids: [...grp.membership_ids],
        membership_names: [...grp.membership_names],
        last_visit_date: grp.last_visit_date,
      });
    }
    mapLocations.sort(compareMapItems);

    const unpinnedLocations = [...unpinnedGroups.values()].map((grp) => ({
      name: grp.name,
      total_visits: grp.total_visits,
      gym_visits: grp.gym_visits,
      non_gym_visits: grp.non_gym_visits,
      last_visit_date: grp.last_visit_date,
    }));
    unpinnedLocations.sort(compareMapItems);

    return { mapLocations, unpinnedLocations };
  }

  function getAnalyticsSummary(asOfDateOverride = null) {
    const {
      profile,
      membership: plan,
      memberships: rawMemberships,
      checkins: rawCheckins,
    } = ensureInitialized();
    const today =
      asOfDateOverride && isValidISODate(asOfDateOverride)
        ? asOfDateOverride
        : getTodayISO(profile.timezone);
    const checkins = sortCheckinsAsc(rawCheckins);
    const memberships = sortMembershipsList(rawMemberships);
    const [todayY, todayM] = today.split('-').map(Number);

    // --- Per-Membership ROI (strictly venue_type === 'gym' AND membership_id === m.id AND within [start, end]) ---
    const membershipsRoi = [];
    const periodCheckinsByMembership = new Map();

    for (const m of memberships) {
      const mAllCheckins = checkins.filter(
        (c) => c.venue_type === 'gym' && c.membership_id === m.id
      );
      const mPeriodCheckins = mAllCheckins.filter(
        (c) => c.checkin_date >= m.start_date && c.checkin_date <= m.end_date
      );
      periodCheckinsByMembership.set(m.id, mPeriodCheckins);

      const metrics = computeRoiMetrics({
        rawTotalCost: m.total_cost,
        startDate: m.start_date,
        endDate: m.end_date,
        targetCostPerVisit: m.target_cost_per_visit,
        periodCheckins: mPeriodCheckins,
        today,
      });

      const mMonthGym = new Map();
      for (const c of mAllCheckins) {
        const ym = c.checkin_date.slice(0, 7);
        mMonthGym.set(ym, (mMonthGym.get(ym) || 0) + 1);
      }

      const mMonthlyTrend = [];
      for (let offset = -11; offset <= 0; offset += 1) {
        const [y, mo] = shiftMonth(todayY, todayM, offset);
        const ym = `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}`;
        const mEnd = monthEndISO(y, mo);
        const gCnt = mMonthGym.get(ym) || 0;
        const cumGym = mPeriodCheckins.filter((c) => c.checkin_date <= mEnd).length;
        const cumCpv = cumGym > 0 ? round2(metrics.total_cost / cumGym) : null;
        mMonthlyTrend.push({
          month: ym,
          total_count: gCnt,
          gym_count: gCnt,
          non_gym_count: 0,
          cumulative_gym_visits: cumGym,
          cumulative_cost_per_visit: cumCpv,
        });
      }

      membershipsRoi.push({
        membership_id: m.id,
        name: m.name,
        is_active: Boolean(m.is_active),
        locations: [...(m.locations || [])],
        default_category: m.default_category || null,
        currency: m.currency,
        start_date: m.start_date,
        end_date: m.end_date,
        target_cost_per_visit: m.target_cost_per_visit ?? null,
        monthly_trend: mMonthlyTrend,
        ...metrics,
      });
    }

    // --- Primary Membership ROI (top-level backward-compatible field pointing to primary active membership) ---
    const primaryRoiOut = membershipsRoi.find((item) => item.is_active) || null;
    let primaryMembershipId = null;
    let gymPeriodCheckins;
    let totalCost;
    let membershipRoi;

    if (primaryRoiOut && plan.is_gym_member) {
      primaryMembershipId = primaryRoiOut.membership_id;
      gymPeriodCheckins = periodCheckinsByMembership.get(primaryRoiOut.membership_id) || [];
      totalCost = primaryRoiOut.total_cost;
      membershipRoi = {
        is_gym_member: true,
        gym_name: primaryRoiOut.name,
        total_cost: primaryRoiOut.total_cost,
        currency: primaryRoiOut.currency,
        start_date: primaryRoiOut.start_date,
        end_date: primaryRoiOut.end_date,
        target_cost_per_visit: primaryRoiOut.target_cost_per_visit,
        gym_visits_in_period: primaryRoiOut.gym_visits_in_period,
        current_cost_per_visit: primaryRoiOut.current_cost_per_visit,
        next_visit_cost_per_visit: primaryRoiOut.next_visit_cost_per_visit,
        savings_on_next_visit: primaryRoiOut.savings_on_next_visit,
        target_visits_needed: primaryRoiOut.target_visits_needed,
        visits_remaining_to_target: primaryRoiOut.visits_remaining_to_target,
        days_total: primaryRoiOut.days_total,
        days_elapsed: primaryRoiOut.days_elapsed,
        days_remaining: primaryRoiOut.days_remaining,
        time_progress_pct: primaryRoiOut.time_progress_pct,
        visit_progress_pct: primaryRoiOut.visit_progress_pct,
        projected_annual_visits: primaryRoiOut.projected_annual_visits,
        projected_cost_per_visit: primaryRoiOut.projected_cost_per_visit,
        required_weekly_gym_pace: primaryRoiOut.required_weekly_gym_pace,
      };
    } else {
      gymPeriodCheckins = checkins.filter(
        (c) =>
          c.venue_type === 'gym' &&
          !c.membership_id &&
          c.checkin_date >= plan.start_date &&
          c.checkin_date <= plan.end_date
      );
      const fallbackMetrics = computeRoiMetrics({
        rawTotalCost: plan.total_cost,
        startDate: plan.start_date,
        endDate: plan.end_date,
        targetCostPerVisit: plan.target_cost_per_visit,
        periodCheckins: gymPeriodCheckins,
        today,
      });
      totalCost = fallbackMetrics.total_cost;
      membershipRoi = {
        is_gym_member: Boolean(plan.is_gym_member),
        gym_name: plan.gym_name,
        currency: plan.currency,
        start_date: plan.start_date,
        end_date: plan.end_date,
        target_cost_per_visit: plan.target_cost_per_visit ?? null,
        ...fallbackMetrics,
      };
    }

    // --- Overall Stats ---
    const totalWorkouts = checkins.length;
    const gymWorkouts = checkins.filter((c) => c.venue_type === 'gym').length;
    const nonGymWorkouts = totalWorkouts - gymWorkouts;

    const todayCheckins = checkins.filter((c) => c.checkin_date === today);
    const todayCheckinsCount = todayCheckins.length;
    const checkedInToday = todayCheckinsCount > 0;

    const weekStart = getWeekStartMondayISO(today);
    const weekEnd = addDaysISO(weekStart, 6);
    const thisWeekCheckins = checkins.filter(
      (c) => c.checkin_date >= weekStart && c.checkin_date <= weekEnd
    );
    const thisWeekTotal = thisWeekCheckins.length;
    const thisWeekGym = thisWeekCheckins.filter((c) => c.venue_type === 'gym').length;
    const thisWeekNonGym = thisWeekTotal - thisWeekGym;

    const weeklyGoalMet = thisWeekTotal >= plan.weekly_goal_days;
    const isRestModeActive = Boolean(plan.rest_mode_until && plan.rest_mode_until >= today);

    let maxPastOrToday = null;
    for (const c of checkins) {
      if (c.checkin_date <= today) {
        if (maxPastOrToday === null || c.checkin_date > maxPastOrToday) {
          maxPastOrToday = c.checkin_date;
        }
      }
    }
    let daysSinceLastWorkout;
    if (maxPastOrToday !== null) {
      daysSinceLastWorkout = diffDaysISO(maxPastOrToday, today);
    } else if (checkins.length > 0) {
      daysSinceLastWorkout = 0;
    } else {
      daysSinceLastWorkout = null;
    }

    const weeklyStreak = computeWeeklyStreak(
      checkins,
      today,
      plan.weekly_goal_days,
      plan.rest_mode_until
    );

    const overallStats = {
      total_workouts: totalWorkouts,
      gym_workouts: gymWorkouts,
      non_gym_workouts: nonGymWorkouts,
      checked_in_today: checkedInToday,
      today_checkins_count: todayCheckinsCount,
      this_week_total: thisWeekTotal,
      this_week_gym: thisWeekGym,
      this_week_non_gym: thisWeekNonGym,
      weekly_goal_days: plan.weekly_goal_days,
      weekly_goal_met: weeklyGoalMet,
      weekly_streak: weeklyStreak,
      days_since_last_workout: daysSinceLastWorkout,
      is_rest_mode_active: isRestModeActive,
    };

    // --- Category Breakdown (all 7 categories) ---
    const catGym = new Map();
    const catNonGym = new Map();
    for (const c of checkins) {
      if (c.venue_type === 'gym') {
        catGym.set(c.category, (catGym.get(c.category) || 0) + 1);
      } else {
        catNonGym.set(c.category, (catNonGym.get(c.category) || 0) + 1);
      }
    }

    const categoryBreakdown = ALL_CATEGORIES.map((cat) => {
      const gCnt = catGym.get(cat) || 0;
      const ngCnt = catNonGym.get(cat) || 0;
      const tCnt = gCnt + ngCnt;
      const pct = totalWorkouts > 0 ? round1((tCnt / totalWorkouts) * 100.0) : 0.0;
      return {
        category: cat,
        total_count: tCnt,
        gym_count: gCnt,
        non_gym_count: ngCnt,
        percentage: pct,
      };
    });

    // --- Monthly Trend (last 12 months chronological) ---
    const monthGym = new Map();
    const monthNonGym = new Map();
    for (const c of checkins) {
      const ym = c.checkin_date.slice(0, 7);
      if (c.venue_type === 'gym') {
        monthGym.set(ym, (monthGym.get(ym) || 0) + 1);
      } else {
        monthNonGym.set(ym, (monthNonGym.get(ym) || 0) + 1);
      }
    }

    const monthlyTrend = [];
    for (let offset = -11; offset <= 0; offset += 1) {
      const [y, m] = shiftMonth(todayY, todayM, offset);
      const ym = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}`;
      const mEnd = monthEndISO(y, m);
      const gCnt = monthGym.get(ym) || 0;
      const ngCnt = monthNonGym.get(ym) || 0;
      const cumGym = gymPeriodCheckins.filter((c) => c.checkin_date <= mEnd).length;
      const cumCpv = cumGym > 0 ? round2(totalCost / cumGym) : null;
      monthlyTrend.push({
        month: ym,
        total_count: gCnt + ngCnt,
        gym_count: gCnt,
        non_gym_count: ngCnt,
        cumulative_gym_visits: cumGym,
        cumulative_cost_per_visit: cumCpv,
      });
    }

    // --- Heatmap (last 365 days, only dates with count > 0) ---
    const heatmapStart = addDaysISO(today, -364);
    const heatmapEnd = today;
    const dayBuckets = new Map();
    for (const c of checkins) {
      if (c.checkin_date >= heatmapStart && c.checkin_date <= heatmapEnd) {
        if (!dayBuckets.has(c.checkin_date)) {
          dayBuckets.set(c.checkin_date, []);
        }
        dayBuckets.get(c.checkin_date).push(c);
      }
    }

    const heatmap = [...dayBuckets.keys()].sort().map((dayDate) => {
      const items = dayBuckets.get(dayDate);
      const gCnt = items.filter((c) => c.venue_type === 'gym').length;
      const ngCnt = items.length - gCnt;
      const cats = [...new Set(items.map((c) => c.category))].sort(
        (a, b) => (CATEGORY_ORDER[a] ?? 99) - (CATEGORY_ORDER[b] ?? 99)
      );
      return {
        date: dayDate,
        count: items.length,
        gym_count: gCnt,
        non_gym_count: ngCnt,
        categories: cats,
      };
    });

    const smartAlerts = buildSmartAlerts(
      plan,
      today,
      todayCheckins,
      membershipRoi,
      membershipsRoi,
      primaryMembershipId,
      overallStats
    );

    const membershipNameById = new Map(memberships.map((m) => [m.id, m.name]));
    const { mapLocations, unpinnedLocations } = buildMapLocationAnalytics(
      plan,
      checkins,
      membershipNameById
    );

    return {
      as_of_date: today,
      timezone: profile.timezone,
      membership_roi: membershipRoi,
      memberships_roi: membershipsRoi,
      overall_stats: overallStats,
      category_breakdown: categoryBreakdown,
      monthly_trend: monthlyTrend,
      heatmap,
      heatmap_start_date: heatmapStart,
      heatmap_end_date: heatmapEnd,
      smart_alerts: smartAlerts,
      map_locations: mapLocations,
      unpinned_locations: unpinnedLocations,
    };
  }

  // ---------------------------------------------------------------------------
  // Calendar Export (.ics RFC 5545 & Google Calendar Links)
  // ---------------------------------------------------------------------------

  function escapeIcsText(value) {
    return String(value)
      .replace(/\\/g, '\\\\')
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .replace(/\n/g, '\\n')
      .replace(/;/g, '\\;')
      .replace(/,/g, '\\,');
  }

  function utf8ByteLength(str) {
    if (typeof TextEncoder !== 'undefined') {
      return new TextEncoder().encode(str).length;
    }
    return unescape(encodeURIComponent(str)).length;
  }

  function foldIcsLine(line, limit = 75) {
    if (utf8ByteLength(line) <= limit) return line;
    const chunks = [];
    let current = '';
    let currentBytes = 0;
    for (const ch of line) {
      const chBytes = utf8ByteLength(ch);
      if (currentBytes + chBytes > limit) {
        chunks.push(current);
        current = ' ' + ch;
        currentBytes = 1 + chBytes;
      } else {
        current += ch;
        currentBytes += chBytes;
      }
    }
    if (current) chunks.push(current);
    return chunks.join('\r\n');
  }

  function formatIcsLocalDateTime(year, month, day, hour, minute, second = 0) {
    return (
      String(year).padStart(4, '0') +
      String(month).padStart(2, '0') +
      String(day).padStart(2, '0') +
      'T' +
      String(hour).padStart(2, '0') +
      String(minute).padStart(2, '0') +
      String(second).padStart(2, '0')
    );
  }

  function nextSessionStartEnd(weekday, hhmm, todayIso) {
    const [hourStr, minStr] = String(hhmm || '18:00').split(':');
    const hour = Number(hourStr) || 0;
    const minute = Number(minStr) || 0;
    const todayWd = getMondayWeekdayISO(todayIso);
    const daysAhead = (((weekday - todayWd) % 7) + 7) % 7;
    const targetIso = addDaysISO(todayIso, daysAhead);
    const [y, m, d] = targetIso.split('-').map(Number);

    const startUtc = new Date(Date.UTC(y, m - 1, d, hour, minute, 0));
    const endUtc = new Date(startUtc.getTime() + 60 * 60 * 1000);

    return {
      startStr: formatIcsLocalDateTime(
        startUtc.getUTCFullYear(),
        startUtc.getUTCMonth() + 1,
        startUtc.getUTCDate(),
        startUtc.getUTCHours(),
        startUtc.getUTCMinutes(),
        0
      ),
      endStr: formatIcsLocalDateTime(
        endUtc.getUTCFullYear(),
        endUtc.getUTCMonth() + 1,
        endUtc.getUTCDate(),
        endUtc.getUTCHours(),
        endUtc.getUTCMinutes(),
        0
      ),
    };
  }

  function sessionTitleAndLocation(session, plan) {
    const venueType = String(session.venue_type || 'gym');
    const category = String(session.category || 'weight_training');
    const catLabel = EN_CATEGORY_LABELS[category] || category;
    const venueLabel = EN_VENUE_LABELS[venueType] || venueType;

    let location = session.location || null;
    if (!location && venueType === 'gym' && plan.gym_name) {
      location = plan.gym_name;
    }

    const title = `MyGym Diary: ${catLabel} (${venueLabel})`;
    const detailsParts = [`Venue: ${venueLabel}`, `Category: ${catLabel}`];
    if (session.note) {
      detailsParts.push(`Note: ${session.note}`);
    }
    return { title, location, details: detailsParts.join('\n') };
  }

  function buildScheduledPlanVevent(
    scheduledPlan,
    tzName,
    nightBeforeTime = '20:00',
    sameDayLeadMinutes = 60,
    dtstamp = null
  ) {
    const now = new Date();
    const stamp =
      dtstamp ||
      formatIcsLocalDateTime(
        now.getUTCFullYear(),
        now.getUTCMonth() + 1,
        now.getUTCDate(),
        now.getUTCHours(),
        now.getUTCMinutes(),
        now.getUTCSeconds()
      ) + 'Z';

    const [y, mo, d] = String(scheduledPlan.plan_date).split('-').map(Number);
    const [hourStr, minStr] = String(scheduledPlan.plan_time || '18:00').split(':');
    const hour = Number(hourStr) || 0;
    const minute = Number(minStr) || 0;
    const duration =
      scheduledPlan.duration_minutes !== null && scheduledPlan.duration_minutes !== undefined
        ? Number(scheduledPlan.duration_minutes)
        : 60;

    const startUtcMs = Date.UTC(y, mo - 1, d, hour, minute, 0);
    const endUtc = new Date(startUtcMs + duration * 60 * 1000);

    const startStr = formatIcsLocalDateTime(y, mo, d, hour, minute, 0);
    const endStr = formatIcsLocalDateTime(
      endUtc.getUTCFullYear(),
      endUtc.getUTCMonth() + 1,
      endUtc.getUTCDate(),
      endUtc.getUTCHours(),
      endUtc.getUTCMinutes(),
      0
    );

    const venueLabel = THAI_VENUE_LABELS[scheduledPlan.venue_type] || scheduledPlan.venue_type;
    const catLabel = THAI_CATEGORY_LABELS[scheduledPlan.category] || scheduledPlan.category;
    let summary = `[${venueLabel}] ${catLabel}`;
    if (scheduledPlan.location_name) {
      summary = `${summary} - ${scheduledPlan.location_name}`;
    }

    const location =
      scheduledPlan.location_name ||
      (scheduledPlan.venue_type === 'gym' ? scheduledPlan.membership_name || null : null);

    const detailsParts = [`สถานที่: ${venueLabel}`, `ประเภท: ${catLabel}`];
    if (scheduledPlan.membership_name) {
      detailsParts.push(`สมาชิก: ${scheduledPlan.membership_name}`);
    }
    if (Array.isArray(scheduledPlan.workout_tags) && scheduledPlan.workout_tags.length > 0) {
      detailsParts.push(`แท็ก: ${scheduledPlan.workout_tags.join(', ')}`);
    }
    if (scheduledPlan.note) {
      detailsParts.push(`โน้ต: ${scheduledPlan.note}`);
    }
    const details = detailsParts.join('\n');

    const uid = `standalone-scheduled-${scheduledPlan.id}@mygymdiary.local`;
    const lines = [
      'BEGIN:VEVENT',
      `UID:${escapeIcsText(uid)}`,
      `DTSTAMP:${stamp}`,
      `DTSTART;TZID=${escapeIcsText(tzName)}:${startStr}`,
      `DTEND;TZID=${escapeIcsText(tzName)}:${endStr}`,
      `SUMMARY:${escapeIcsText(summary)}`,
      `DESCRIPTION:${escapeIcsText(details)}`,
    ];
    if (location) {
      lines.push(`LOCATION:${escapeIcsText(String(location))}`);
    }

    const reminderMode = scheduledPlan.reminder_mode || 'both';
    if (reminderMode === 'same_day' || reminderMode === 'both') {
      const leadMins = Math.max(0, Math.floor(Number(sameDayLeadMinutes ?? 60)));
      const alarmDesc =
        leadMins > 0
          ? `เตือนก่อนออกกำลังกาย ${leadMins} นาที: ${summary}`
          : `ได้เวลาออกกำลังกายแล้ว: ${summary}`;
      lines.push(
        'BEGIN:VALARM',
        `TRIGGER:-PT${leadMins}M`,
        'ACTION:DISPLAY',
        `DESCRIPTION:${escapeIcsText(alarmDesc)}`,
        'END:VALARM'
      );
    }

    if (reminderMode === 'night_before' || reminderMode === 'both') {
      const nbTime =
        typeof nightBeforeTime === 'string' && TIME_HHMM_RE.test(nightBeforeTime)
          ? nightBeforeTime
          : '20:00';
      const [nbHourStr, nbMinStr] = nbTime.split(':');
      const nbDateIso = addDaysISO(scheduledPlan.plan_date, -1);
      const [nbY, nbMo, nbD] = nbDateIso.split('-').map(Number);
      const nbUtcMs = Date.UTC(nbY, nbMo - 1, nbD, Number(nbHourStr) || 0, Number(nbMinStr) || 0, 0);
      const diffMinutes = Math.max(0, Math.floor((startUtcMs - nbUtcMs) / 60000));
      const nbDesc = `เตือนล่วงหน้า (พรุ่งนี้ ${scheduledPlan.plan_time} น.): ${summary}`;
      lines.push(
        'BEGIN:VALARM',
        `TRIGGER:-PT${diffMinutes}M`,
        'ACTION:DISPLAY',
        `DESCRIPTION:${escapeIcsText(nbDesc)}`,
        'END:VALARM'
      );
    }

    lines.push('END:VEVENT');
    return lines.map((line) => foldIcsLine(line, 75)).join('\r\n');
  }

  function buildScheduledPlanIcs(planId) {
    const { profile, membership: plan, memberships, scheduledPlans } = ensureInitialized();
    const target = scheduledPlans.find((p) => p.id === planId);
    if (!target) {
      throw new Error('ไม่พบแผนออกกำลังกายที่ต้องการส่งออกปฏิทิน');
    }
    const memberNameMap = new Map(memberships.map((m) => [m.id, m.name]));
    const hydrated = hydrateScheduledPlan(target, memberNameMap);

    const tzName = profile.timezone || 'Asia/Bangkok';
    const now = new Date();
    const dtstamp =
      formatIcsLocalDateTime(
        now.getUTCFullYear(),
        now.getUTCMonth() + 1,
        now.getUTCDate(),
        now.getUTCHours(),
        now.getUTCMinutes(),
        now.getUTCSeconds()
      ) + 'Z';

    const headerLines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//MyGym Diary//Workout Planner 2.1//EN',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      `X-WR-CALNAME:${escapeIcsText(`MyGym Diary - ${plan.gym_name}`)}`,
      `X-WR-TIMEZONE:${escapeIcsText(tzName)}`,
    ];

    const blocks = headerLines.map((line) => foldIcsLine(line, 75));
    blocks.push(
      buildScheduledPlanVevent(
        hydrated,
        tzName,
        plan.reminder_night_before_time || '20:00',
        Number.isInteger(plan.reminder_same_day_lead_minutes)
          ? plan.reminder_same_day_lead_minutes
          : 60,
        dtstamp
      )
    );
    blocks.push('END:VCALENDAR');
    return blocks.join('\r\n') + '\r\n';
  }

  function downloadScheduledPlanIcs(planId) {
    const { scheduledPlans } = ensureInitialized();
    const target = scheduledPlans.find((p) => p.id === planId);
    if (!target) {
      throw new Error('ไม่พบแผนออกกำลังกายที่ต้องการส่งออกปฏิทิน');
    }
    const icsText = buildScheduledPlanIcs(planId);
    const blob = new Blob([icsText], { type: 'text/calendar;charset=utf-8' });
    downloadBlob(blob, `mygym-plan-${target.plan_date}.ics`);
  }

  function buildPlanIcs(asOfDateOverride = null) {
    const { profile, membership: plan, memberships, scheduledPlans } = ensureInitialized();
    const memberNameMap = new Map(memberships.map((m) => [m.id, m.name]));
    const tzName = profile.timezone || 'Asia/Bangkok';
    const today =
      asOfDateOverride && isValidISODate(asOfDateOverride)
        ? asOfDateOverride
        : getTodayISO(tzName);

    const now = new Date();
    const dtstamp =
      formatIcsLocalDateTime(
        now.getUTCFullYear(),
        now.getUTCMonth() + 1,
        now.getUTCDate(),
        now.getUTCHours(),
        now.getUTCMinutes(),
        now.getUTCSeconds()
      ) + 'Z';

    const lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//MyGym Diary//Workout Planner 2.1//EN',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      `X-WR-CALNAME:${escapeIcsText(`MyGym Diary - ${plan.gym_name}`)}`,
      `X-WR-TIMEZONE:${escapeIcsText(tzName)}`,
    ];

    for (const session of plan.planned_sessions || []) {
      const sessionId = String(session.id || 'session');
      const weekday = Number(session.weekday) || 0;
      const hhmm = String(session.time || '18:00');
      const byday = RFC5545_BYDAY[((weekday % 7) + 7) % 7];

      const { startStr, endStr } = nextSessionStartEnd(weekday, hhmm, today);
      const { title, location, details } = sessionTitleAndLocation(session, plan);
      const uid = `standalone-${sessionId}@mygymdiary.local`;

      lines.push(
        'BEGIN:VEVENT',
        `UID:${escapeIcsText(uid)}`,
        `DTSTAMP:${dtstamp}`,
        `DTSTART;TZID=${escapeIcsText(tzName)}:${startStr}`,
        `DTEND;TZID=${escapeIcsText(tzName)}:${endStr}`,
        `RRULE:FREQ=WEEKLY;BYDAY=${byday}`,
        `SUMMARY:${escapeIcsText(title)}`,
        `DESCRIPTION:${escapeIcsText(details)}`
      );
      if (location) {
        lines.push(`LOCATION:${escapeIcsText(String(location))}`);
      }
      lines.push(
        'BEGIN:VALARM',
        'TRIGGER:-PT30M',
        'ACTION:DISPLAY',
        `DESCRIPTION:${escapeIcsText(`Reminder: ${title} in 30 minutes`)}`,
        'END:VALARM',
        'END:VEVENT'
      );
    }

    const blocks = lines.map((line) => foldIcsLine(line, 75));

    const cutoffDate = addDaysISO(today, -2);
    const upcomingScheduled = sortScheduledPlansAsc(
      scheduledPlans.filter((p) => p.status === 'planned' && p.plan_date >= cutoffDate)
    ).map((p) => hydrateScheduledPlan(p, memberNameMap));

    const nightBeforeTime = plan.reminder_night_before_time || '20:00';
    const sameDayLeadMinutes = Number.isInteger(plan.reminder_same_day_lead_minutes)
      ? plan.reminder_same_day_lead_minutes
      : 60;

    for (const sp of upcomingScheduled) {
      blocks.push(
        buildScheduledPlanVevent(sp, tzName, nightBeforeTime, sameDayLeadMinutes, dtstamp)
      );
    }

    blocks.push('END:VCALENDAR');
    return blocks.join('\r\n') + '\r\n';
  }

  function downloadPlanIcs() {
    const icsText = buildPlanIcs();
    const blob = new Blob([icsText], { type: 'text/calendar;charset=utf-8' });
    downloadBlob(blob, 'mygym-diary-plan.ics');
  }

  function buildGoogleLinks(asOfDateOverride = null) {
    const { profile, membership: plan } = ensureInitialized();
    const tzName = profile.timezone || 'Asia/Bangkok';
    const today =
      asOfDateOverride && isValidISODate(asOfDateOverride)
        ? asOfDateOverride
        : getTodayISO(tzName);

    const items = [];
    for (const session of plan.planned_sessions || []) {
      const sessionId = String(session.id || 'session');
      const weekday = Number(session.weekday) || 0;
      const hhmm = String(session.time || '18:00');
      const venueType = String(session.venue_type || 'gym');
      const category = String(session.category || 'weight_training');
      const byday = RFC5545_BYDAY[((weekday % 7) + 7) % 7];

      const { startStr, endStr } = nextSessionStartEnd(weekday, hhmm, today);
      const { title, location, details } = sessionTitleAndLocation(session, plan);

      const params = new URLSearchParams({
        action: 'TEMPLATE',
        text: title,
        dates: `${startStr}/${endStr}`,
        ctz: tzName,
        recur: `RRULE:FREQ=WEEKLY;BYDAY=${byday}`,
        details,
      });
      if (location) {
        params.set('location', String(location));
      }

      items.push({
        session_id: sessionId,
        weekday,
        title,
        venue_type: venueType,
        category,
        time: hhmm,
        location,
        google_calendar_url: `https://calendar.google.com/calendar/render?${params.toString()}`,
      });
    }
    return items;
  }

  // ---------------------------------------------------------------------------
  // Backup JSON v2 Export / Backward-Compatible v1 & v2 Import + CSV Export
  // ---------------------------------------------------------------------------

  function exportBackupJson() {
    const profile = getProfile();
    const membershipFull = getMembership();
    const memberships = listMemberships();
    const checkins = listCheckins();
    const scheduledPlans = listScheduledPlans();

    const cleanMembershipPlan = {
      is_gym_member: membershipFull.is_gym_member,
      gym_name: membershipFull.gym_name,
      total_cost: membershipFull.total_cost,
      currency: membershipFull.currency,
      start_date: membershipFull.start_date,
      end_date: membershipFull.end_date,
      target_cost_per_visit: membershipFull.target_cost_per_visit,
      weekly_goal_days: membershipFull.weekly_goal_days,
      planned_sessions: membershipFull.planned_sessions.map((s) => ({
        id: s.id,
        weekday: s.weekday,
        venue_type: s.venue_type,
        category: s.category,
        time: s.time,
        location: s.location,
        note: s.note,
      })),
      inactivity_alert_days: membershipFull.inactivity_alert_days,
      rest_mode_until: membershipFull.rest_mode_until,
      saved_locations: [...membershipFull.saved_locations],
      location_pins: (membershipFull.location_pins || []).map(cloneLocationPin),
      favorites: membershipFull.favorites.map(cloneFavoriteItem),
      reminder_night_before_time: membershipFull.reminder_night_before_time || '20:00',
      reminder_same_day_lead_minutes: Number.isInteger(
        membershipFull.reminder_same_day_lead_minutes
      )
        ? membershipFull.reminder_same_day_lead_minutes
        : 60,
      created_at: membershipFull.created_at,
      updated_at: membershipFull.updated_at,
    };

    return {
      schema_version: 2,
      exported_at: new Date().toISOString(),
      profile,
      membership: cleanMembershipPlan,
      memberships,
      saved_locations: [...membershipFull.saved_locations],
      location_pins: (membershipFull.location_pins || []).map(cloneLocationPin),
      favorites: membershipFull.favorites.map(cloneFavoriteItem),
      checkins,
      scheduled_plans: scheduledPlans,
    };
  }

  function downloadBackupJson() {
    const backup = exportBackupJson();
    const today = getTodayISO(backup.profile.timezone);
    const blob = new Blob([JSON.stringify(backup, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    downloadBlob(blob, `mygym-diary-backup-${today}.json`);
  }

  function importBackupJson(rawText, { mode = 'merge' } = {}) {
    if (mode !== 'merge' && mode !== 'replace') {
      throw new Error('โหมดการนำเข้าข้อมูลต้องเป็น merge หรือ replace');
    }
    if (typeof rawText !== 'string' || !rawText.trim()) {
      throw new Error('ไฟล์สำรองว่างเปล่าหรือไม่ใช่ข้อความ JSON');
    }
    if (utf8ByteLength(rawText) > MAX_IMPORT_BYTES) {
      throw new Error('ไฟล์สำรองมีขนาดใหญ่เกิน 10 MB');
    }

    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      throw new Error('ไม่สามารถอ่านไฟล์ JSON ได้ กรุณาตรวจสอบว่าไฟล์ไม่เสียหาย');
    }

    if (!isPlainObject(parsed)) {
      throw new Error('โครงสร้างไฟล์สำรองไม่ถูกต้อง (ต้องเป็น JSON Object)');
    }

    const schemaVersion = parsed.schema_version === undefined ? 1 : parsed.schema_version;
    if (schemaVersion !== 1 && schemaVersion !== 2) {
      throw new Error(`ไม่รองรับไฟล์สำรองเวอร์ชัน ${String(parsed.schema_version)}`);
    }

    if (!Array.isArray(parsed.checkins)) {
      throw new Error('ไฟล์สำรองต้องมีรายการ checkins ในรูปแบบ Array');
    }
    if (parsed.checkins.length > MAX_CHECKINS_IMPORT) {
      throw new Error(`ไฟล์สำรองมีรายการเช็กอินเกินขีดจำกัด (${MAX_CHECKINS_IMPORT} รายการ)`);
    }

    // 1. Validate incoming profile (supports standalone `profile` or cloud `user`)
    const rawProfile = parsed.profile !== undefined ? parsed.profile : parsed.user;
    let sanitizedProfile = null;
    if (rawProfile !== undefined && rawProfile !== null) {
      if (!isPlainObject(rawProfile)) {
        throw new Error('ข้อมูลโปรไฟล์ในไฟล์สำรองไม่ถูกต้อง');
      }
      const displayName =
        typeof rawProfile.display_name === 'string' && rawProfile.display_name.trim()
          ? rawProfile.display_name.trim()
          : null;
      if (!displayName || displayName.length > 100) {
        throw new Error('ชื่อผู้ใช้ในไฟล์สำรองไม่ถูกต้อง');
      }
      const tz =
        typeof rawProfile.timezone === 'string' && isValidTimezone(rawProfile.timezone)
          ? rawProfile.timezone.trim()
          : detectDefaultTimezone();
      sanitizedProfile = {
        display_name: displayName,
        timezone: tz,
        created_at: normalizeTimestamp(rawProfile.created_at, new Date().toISOString()),
      };
    }

    // 2. Validate incoming memberships (v2 array, OR auto-migrate from v1 membership)
    const rawMembershipsSource =
      parsed.memberships !== undefined
        ? parsed.memberships
        : parsed.membership && Array.isArray(parsed.membership.memberships)
          ? parsed.membership.memberships
          : undefined;

    let sanitizedMemberships = [];
    const incomingMembershipIdMap = new Map();
    const hasExplicitMemberships = rawMembershipsSource !== undefined;

    if (hasExplicitMemberships) {
      if (!Array.isArray(rawMembershipsSource)) {
        throw new Error('รายการ memberships ในไฟล์สำรองต้องเป็น Array');
      }
      if (rawMembershipsSource.length > MAX_MEMBERSHIPS) {
        throw new Error(`ไฟล์สำรองมีสมาชิกยิมเกินขีดจำกัด (${MAX_MEMBERSHIPS} รายการ)`);
      }
      const seenMsIds = new Set();
      for (let i = 0; i < rawMembershipsSource.length; i += 1) {
        let cleanMs;
        try {
          cleanMs = validateMembershipItemPayload(rawMembershipsSource[i], null, {
            isImport: true,
          });
        } catch (err) {
          throw new Error(`สมาชิกยิมลำดับที่ ${i + 1} ไม่ถูกต้อง: ${err.message}`);
        }
        const origId = cleanMs.id;
        if (seenMsIds.has(cleanMs.id)) {
          let freshId = generateUUID();
          while (seenMsIds.has(freshId)) {
            freshId = generateUUID();
          }
          cleanMs = { ...cleanMs, id: freshId };
        }
        seenMsIds.add(cleanMs.id);
        incomingMembershipIdMap.set(origId, cleanMs.id);
        sanitizedMemberships.push(cleanMs);
      }
    }

    // 3. Validate incoming membership plan (if provided)
    let sanitizedMembership = null;
    if (parsed.membership !== undefined && parsed.membership !== null) {
      const validatedMs = validateMembershipPayload(parsed.membership, null, {
        isImport: true,
      });
      if (typeof parsed.membership.updated_at === 'string') {
        validatedMs.updated_at = normalizeTimestamp(
          parsed.membership.updated_at,
          validatedMs.updated_at
        );
      }
      sanitizedMembership = validatedMs;
    }

    // Auto-migrate v1 backup (no explicit memberships array) cleanly
    let synthesizedV1MembershipId = null;
    if (!hasExplicitMemberships && sanitizedMembership && sanitizedMembership.is_gym_member) {
      const synthesized = {
        id: generateUUID(),
        name: sanitizedMembership.gym_name,
        total_cost: sanitizedMembership.total_cost,
        currency: sanitizedMembership.currency,
        start_date: sanitizedMembership.start_date,
        end_date: sanitizedMembership.end_date,
        target_cost_per_visit: sanitizedMembership.target_cost_per_visit,
        locations: [],
        default_category: null,
        is_active: true,
        created_at: sanitizedMembership.created_at,
        updated_at: sanitizedMembership.updated_at,
      };
      sanitizedMemberships = [synthesized];
      synthesizedV1MembershipId = synthesized.id;
    }

    // 4. Validate saved_locations, location_pins & favorites (top-level v2 overrides nested plan fields if provided)
    const rawSavedLocations =
      parsed.saved_locations !== undefined
        ? parsed.saved_locations
        : sanitizedMembership?.saved_locations ?? [];
    const sanitizedSavedLocations = cleanLocations(rawSavedLocations);

    const rawLocationPins =
      parsed.location_pins !== undefined
        ? parsed.location_pins
        : sanitizedMembership?.location_pins ?? [];
    const sanitizedLocationPins = cleanLocationPins(rawLocationPins);

    const rawFavorites =
      parsed.favorites !== undefined ? parsed.favorites : sanitizedMembership?.favorites ?? [];
    const sanitizedFavoritesRaw = validateFavorites(rawFavorites, { isImport: true });

    // 5. Strictly validate & sanitize every incoming check-in BEFORE mutating localStorage
    const sanitizedIncomingCheckins = [];
    const seenIncomingUuids = new Set();
    const seenIncomingIds = new Set();
    for (let i = 0; i < parsed.checkins.length; i += 1) {
      let cleanItem;
      try {
        cleanItem = validateCheckinRecord(parsed.checkins[i], { isImport: true });
      } catch (err) {
        throw new Error(`รายการเช็กอินลำดับที่ ${i + 1} ไม่ถูกต้อง: ${err.message}`);
      }
      if (!seenIncomingUuids.has(cleanItem.client_uuid)) {
        seenIncomingUuids.add(cleanItem.client_uuid);
        if (seenIncomingIds.has(cleanItem.id)) {
          let freshId = generateUUID();
          while (seenIncomingIds.has(freshId)) {
            freshId = generateUUID();
          }
          cleanItem = { ...cleanItem, id: freshId };
        }
        seenIncomingIds.add(cleanItem.id);

        // Remap or auto-attach membership_id for v1 backup migration
        if (cleanItem.venue_type === 'gym') {
          if (cleanItem.membership_id && incomingMembershipIdMap.has(cleanItem.membership_id)) {
            cleanItem = {
              ...cleanItem,
              membership_id: incomingMembershipIdMap.get(cleanItem.membership_id),
            };
          } else if (!cleanItem.membership_id && synthesizedV1MembershipId) {
            cleanItem = { ...cleanItem, membership_id: synthesizedV1MembershipId };
          }
        } else {
          cleanItem = { ...cleanItem, membership_id: null };
        }

        sanitizedIncomingCheckins.push(cleanItem);
      }
    }

    // 5b. Strictly validate & sanitize every incoming scheduled_plan BEFORE mutating localStorage
    const sanitizedIncomingPlans = [];
    if (parsed.scheduled_plans !== undefined) {
      if (!Array.isArray(parsed.scheduled_plans)) {
        throw new Error('รายการ scheduled_plans ในไฟล์สำรองต้องเป็น Array');
      }
      if (parsed.scheduled_plans.length > MAX_SCHEDULED_PLANS_IMPORT) {
        throw new Error(
          `ไฟล์สำรองมีแผนออกกำลังกายเกินขีดจำกัด (${MAX_SCHEDULED_PLANS_IMPORT} รายการ)`
        );
      }
      const seenIncomingPlanIds = new Set();
      for (let i = 0; i < parsed.scheduled_plans.length; i += 1) {
        let cleanPlan;
        try {
          cleanPlan = validateScheduledPlanRecord(parsed.scheduled_plans[i], {
            existing: null,
            isImport: true,
          });
        } catch (err) {
          throw new Error(`แผนออกกำลังกายลำดับที่ ${i + 1} ไม่ถูกต้อง: ${err.message}`);
        }
        if (seenIncomingPlanIds.has(cleanPlan.id)) {
          let freshId = generateUUID();
          while (seenIncomingPlanIds.has(freshId)) {
            freshId = generateUUID();
          }
          cleanPlan = { ...cleanPlan, id: freshId };
        }
        seenIncomingPlanIds.add(cleanPlan.id);

        if (cleanPlan.venue_type === 'gym') {
          if (cleanPlan.membership_id && incomingMembershipIdMap.has(cleanPlan.membership_id)) {
            cleanPlan = {
              ...cleanPlan,
              membership_id: incomingMembershipIdMap.get(cleanPlan.membership_id),
            };
          } else if (!cleanPlan.membership_id && synthesizedV1MembershipId) {
            cleanPlan = { ...cleanPlan, membership_id: synthesizedV1MembershipId };
          }
        } else {
          cleanPlan = { ...cleanPlan, membership_id: null };
        }

        sanitizedIncomingPlans.push(cleanPlan);
      }
    }

    // 6. Commit atomically with rollback snapshot after ALL validations pass
    const currentState = ensureInitialized();
    const rollbackSnapshot = {
      profile: currentState.profile,
      membership: currentState.membership,
      memberships: currentState.memberships,
      checkins: currentState.checkins,
      scheduledPlans: currentState.scheduledPlans,
    };

    let addedCount = 0;
    let skippedCount = 0;
    let membershipUpdated = false;
    let membershipsImported = 0;
    let favoritesImported = 0;
    let scheduledPlansImported = 0;
    let locationPinsImported = 0;

    try {
      if (mode === 'replace') {
        const validMsIdSet = new Set(sanitizedMemberships.map((m) => m.id));
        const finalCheckins = sanitizedIncomingCheckins.map((c) =>
          c.venue_type === 'gym' && c.membership_id && validMsIdSet.has(c.membership_id)
            ? c
            : { ...c, membership_id: null }
        );
        const finalFavorites = sanitizedFavoritesRaw.map((f) => ({
          ...f,
          membership_id:
            f.venue_type === 'gym' && f.membership_id && validMsIdSet.has(f.membership_id)
              ? f.membership_id
              : null,
        }));
        const finalPlans = sanitizedIncomingPlans.map((p) => ({
          ...p,
          membership_id:
            p.venue_type === 'gym' && p.membership_id && validMsIdSet.has(p.membership_id)
              ? p.membership_id
              : null,
        }));

        storageSet(STORAGE_KEYS.MEMBERSHIPS, sanitizedMemberships);
        membershipsImported = sanitizedMemberships.length;

        storageSet(STORAGE_KEYS.CHECKINS, finalCheckins);
        addedCount = finalCheckins.length;
        skippedCount = 0;

        storageSet(STORAGE_KEYS.SCHEDULED_PLANS, finalPlans);
        scheduledPlansImported = finalPlans.length;

        const basePlan = sanitizedMembership || currentState.membership;
        const nextPlan = {
          ...basePlan,
          saved_locations: sanitizedSavedLocations,
          location_pins: sanitizedLocationPins.map(cloneLocationPin),
          favorites: finalFavorites,
        };
        syncPlanMirrorFromMemberships(nextPlan, sanitizedMemberships);
        membershipUpdated = Boolean(sanitizedMembership || sanitizedMemberships.length > 0);
        favoritesImported = finalFavorites.length;
        locationPinsImported = sanitizedLocationPins.length;

        if (sanitizedProfile) {
          storageSet(STORAGE_KEYS.PROFILE, sanitizedProfile);
        }
      } else {
        // Merge mode
        const existingMemberships = [...currentState.memberships];
        const existingMsById = new Map(existingMemberships.map((m) => [m.id, m]));
        const mergedMemberships = [...existingMemberships];
        const v1MatchIdMap = new Map();

        for (const incomingMs of sanitizedMemberships) {
          if (existingMsById.has(incomingMs.id)) {
            continue;
          }
          // For v1 auto-migrated membership, reuse an identical existing membership if name+dates+cost match
          if (synthesizedV1MembershipId && incomingMs.id === synthesizedV1MembershipId) {
            const identical = existingMemberships.find(
              (m) =>
                m.name === incomingMs.name &&
                m.start_date === incomingMs.start_date &&
                m.end_date === incomingMs.end_date &&
                m.total_cost === incomingMs.total_cost
            );
            if (identical) {
              v1MatchIdMap.set(incomingMs.id, identical.id);
              continue;
            }
          }
          if (mergedMemberships.length < MAX_MEMBERSHIPS) {
            mergedMemberships.push(incomingMs);
            existingMsById.set(incomingMs.id, incomingMs);
            membershipsImported += 1;
          }
        }
        storageSet(STORAGE_KEYS.MEMBERSHIPS, mergedMemberships);

        const validMsIdSet = new Set(mergedMemberships.map((m) => m.id));

        // Merge checkins (dedupe by client_uuid)
        const existingCheckins = currentState.checkins;
        const existingUuids = new Set(existingCheckins.map((c) => c.client_uuid));
        const existingIds = new Set(existingCheckins.map((c) => c.id));
        const mergedCheckins = [...existingCheckins];

        for (const item of sanitizedIncomingCheckins) {
          if (existingUuids.has(item.client_uuid)) {
            skippedCount += 1;
            continue;
          }
          let resolvedMsId = item.membership_id;
          if (resolvedMsId && v1MatchIdMap.has(resolvedMsId)) {
            resolvedMsId = v1MatchIdMap.get(resolvedMsId);
          }
          if (item.venue_type !== 'gym' || !resolvedMsId || !validMsIdSet.has(resolvedMsId)) {
            resolvedMsId = null;
          }
          const safeItem = {
            ...item,
            id: existingIds.has(item.id) ? generateUUID() : item.id,
            membership_id: resolvedMsId,
          };
          existingUuids.add(safeItem.client_uuid);
          existingIds.add(safeItem.id);
          mergedCheckins.push(safeItem);
          addedCount += 1;
        }
        storageSet(STORAGE_KEYS.CHECKINS, mergedCheckins);

        // Merge scheduled_plans (dedupe by id, max 5000)
        const existingPlans = currentState.scheduledPlans || [];
        const existingPlanIds = new Set(existingPlans.map((p) => p.id));
        const mergedPlans = [...existingPlans];
        for (const incomingPlan of sanitizedIncomingPlans) {
          if (
            existingPlanIds.has(incomingPlan.id) ||
            mergedPlans.length >= MAX_SCHEDULED_PLANS_IMPORT
          ) {
            continue;
          }
          let resolvedPlanMsId = incomingPlan.membership_id;
          if (resolvedPlanMsId && v1MatchIdMap.has(resolvedPlanMsId)) {
            resolvedPlanMsId = v1MatchIdMap.get(resolvedPlanMsId);
          }
          if (
            incomingPlan.venue_type !== 'gym' ||
            !resolvedPlanMsId ||
            !validMsIdSet.has(resolvedPlanMsId)
          ) {
            resolvedPlanMsId = null;
          }
          existingPlanIds.add(incomingPlan.id);
          mergedPlans.push({ ...incomingPlan, membership_id: resolvedPlanMsId });
          scheduledPlansImported += 1;
        }
        storageSet(STORAGE_KEYS.SCHEDULED_PLANS, mergedPlans);

        // Merge saved_locations (case-insensitive union, max 50)
        const mergedSavedLocs = [...(currentState.membership.saved_locations || [])];
        const locKeys = new Set(mergedSavedLocs.map((l) => l.toLowerCase()));
        for (const loc of sanitizedSavedLocations) {
          const key = loc.toLowerCase();
          if (!locKeys.has(key) && mergedSavedLocs.length < MAX_LOCATIONS) {
            locKeys.add(key);
            mergedSavedLocs.push(loc);
          }
        }

        // Merge location_pins (case-insensitive union by name, max 100)
        const mergedLocationPins = (currentState.membership.location_pins || []).map(
          cloneLocationPin
        );
        const pinKeys = new Set(mergedLocationPins.map((p) => p.name.toLowerCase()));
        for (const pin of sanitizedLocationPins) {
          const key = pin.name.toLowerCase();
          if (!pinKeys.has(key) && mergedLocationPins.length < MAX_LOCATION_PINS) {
            pinKeys.add(key);
            mergedLocationPins.push(cloneLocationPin(pin));
            locationPinsImported += 1;
          }
        }

        // Merge favorites (dedupe by id, max 30)
        const mergedFavorites = [...(currentState.membership.favorites || [])];
        const favIds = new Set(mergedFavorites.map((f) => f.id));
        for (const fav of sanitizedFavoritesRaw) {
          if (favIds.has(fav.id) || mergedFavorites.length >= MAX_FAVORITES) continue;
          let resolvedFavMsId = fav.membership_id;
          if (resolvedFavMsId && v1MatchIdMap.has(resolvedFavMsId)) {
            resolvedFavMsId = v1MatchIdMap.get(resolvedFavMsId);
          }
          if (fav.venue_type !== 'gym' || !resolvedFavMsId || !validMsIdSet.has(resolvedFavMsId)) {
            resolvedFavMsId = null;
          }
          favIds.add(fav.id);
          mergedFavorites.push({ ...fav, membership_id: resolvedFavMsId });
          favoritesImported += 1;
        }

        // Decide global plan base
        let basePlan = currentState.membership;
        if (sanitizedMembership) {
          const localEmpty = existingCheckins.length === 0;
          const incomingNewer =
            String(sanitizedMembership.updated_at || '') >
            String(currentState.membership.updated_at || '');
          if (localEmpty || incomingNewer) {
            basePlan = sanitizedMembership;
            membershipUpdated = true;
          }
        }

        const nextPlan = {
          ...basePlan,
          saved_locations: mergedSavedLocs,
          location_pins: mergedLocationPins,
          favorites: mergedFavorites,
        };
        syncPlanMirrorFromMemberships(nextPlan, mergedMemberships);

        if (
          sanitizedProfile &&
          (currentState.checkins.length === 0 ||
            currentState.profile.display_name === 'My Gym Diary')
        ) {
          storageSet(STORAGE_KEYS.PROFILE, sanitizedProfile);
        }
      }
    } catch (commitErr) {
      // Atomic rollback on storage write failure
      try {
        storageSet(STORAGE_KEYS.PROFILE, rollbackSnapshot.profile);
        storageSet(STORAGE_KEYS.MEMBERSHIP, rollbackSnapshot.membership);
        storageSet(STORAGE_KEYS.MEMBERSHIPS, rollbackSnapshot.memberships);
        storageSet(STORAGE_KEYS.CHECKINS, rollbackSnapshot.checkins);
        storageSet(STORAGE_KEYS.SCHEDULED_PLANS, rollbackSnapshot.scheduledPlans);
      } catch {
        // Ignore secondary rollback failure
      }
      throw commitErr;
    }

    return {
      addedCount,
      skippedCount,
      membershipUpdated,
      membershipsImported,
      favoritesImported,
      scheduledPlansImported,
      locationPinsImported,
    };
  }

  function sanitizeCsvCell(value) {
    if (value === null || value === undefined || value === '') return '';
    const str = String(value);
    const trimmedLeading = str.replace(/^[ \t\r\n]+/, '');
    if (
      CSV_FORMULA_PREFIXES.some((prefix) => str.startsWith(prefix)) ||
      CSV_FORMULA_TRIGGER_CHARS.some((trigger) => trimmedLeading.startsWith(trigger))
    ) {
      return "'" + str;
    }
    return str;
  }

  function encodeCsvField(value) {
    const str = value === null || value === undefined ? '' : String(value);
    if (/[",\r\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  }

  function exportCheckinsCsv() {
    const checkins = listCheckins();
    const header = [
      'id',
      'checkin_date',
      'venue_type',
      'membership_name',
      'category',
      'location_name',
      'latitude',
      'longitude',
      'workout_tags',
      'duration_minutes',
      'note',
      'client_uuid',
      'created_at',
    ];

    const rows = [header.join(',')];
    for (const item of checkins) {
      const tagsJoined = (item.workout_tags || []).join(', ');
      const fields = [
        sanitizeCsvCell(item.id),
        item.checkin_date,
        item.venue_type,
        sanitizeCsvCell(item.membership_name),
        item.category,
        sanitizeCsvCell(item.location_name),
        item.latitude !== null && item.latitude !== undefined ? String(item.latitude) : '',
        item.longitude !== null && item.longitude !== undefined ? String(item.longitude) : '',
        sanitizeCsvCell(tagsJoined),
        item.duration_minutes !== null && item.duration_minutes !== undefined
          ? String(item.duration_minutes)
          : '',
        sanitizeCsvCell(item.note),
        sanitizeCsvCell(item.client_uuid),
        item.created_at || '',
      ];
      rows.push(fields.map(encodeCsvField).join(','));
    }

    return '\uFEFF' + rows.join('\r\n') + '\r\n';
  }

  function downloadCheckinsCsv() {
    const csvText = exportCheckinsCsv();
    const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8' });
    downloadBlob(blob, 'mygym-diary-checkins.csv');
  }

  function resetAllData() {
    storageRemove(STORAGE_KEYS.PROFILE);
    storageRemove(STORAGE_KEYS.MEMBERSHIP);
    storageRemove(STORAGE_KEYS.MEMBERSHIPS);
    storageRemove(STORAGE_KEYS.CHECKINS);
    storageRemove(STORAGE_KEYS.SCHEDULED_PLANS);
    storageRemove(PREFS_STORAGE_KEY);
    storageRemove(NOTIFIED_PLANS_STORAGE_KEY);
    return ensureInitialized();
  }

  return {
    getProfile,
    updateProfile,
    getMembership,
    updateMembership,
    listMemberships,
    createMembership,
    updateMembershipItem,
    deleteMembershipItem,
    saveFavorite,
    updateFavorite,
    deleteFavorite,
    addSavedLocation,
    removeSavedLocation,
    addMemberLocation,
    validateLocationPin,
    cleanLocationPins,
    listLocationPins,
    upsertLocationPin,
    deleteLocationPin,
    listCheckins,
    createCheckin,
    updateCheckin,
    deleteCheckin,
    listScheduledPlans,
    createScheduledPlan,
    updateScheduledPlan,
    checkinScheduledPlan,
    deleteScheduledPlan,
    getAnalyticsSummary,
    buildScheduledPlanIcs,
    downloadScheduledPlanIcs,
    buildPlanIcs,
    downloadPlanIcs,
    buildGoogleLinks,
    exportBackupJson,
    downloadBackupJson,
    importBackupJson,
    exportCheckinsCsv,
    downloadCheckinsCsv,
    resetAllData,
  };
})();

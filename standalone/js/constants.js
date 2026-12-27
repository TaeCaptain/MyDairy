/**
 * Shared domain constants for MyGym Diary Standalone (aligned 1:1 with backend schemas.py & analytics.py)
 */

export const PREFS_STORAGE_KEY = 'mygym_standalone_v1_ui_prefs';
export const NOTIFIED_PLANS_STORAGE_KEY = 'mygym_standalone_notified_plans_v1';

export const STORAGE_KEYS = {
  PROFILE: 'mygym_standalone_v1_profile',
  MEMBERSHIP: 'mygym_standalone_v1_membership',
  MEMBERSHIPS: 'mygym_standalone_v2_memberships',
  CHECKINS: 'mygym_standalone_v1_checkins',
  SCHEDULED_PLANS: 'mygym_standalone_v2_scheduled_plans',
};

export const VALID_VENUES = ['gym', 'non_gym'];

export const VALID_REMINDER_MODES = ['both', 'night_before', 'same_day', 'none'];

export const VALID_PLAN_STATUSES = ['planned', 'completed', 'skipped'];

export const REMINDER_MODES = [
  { key: 'both', label: 'คืนก่อน + วันนั้น', shortLabel: 'ทั้ง 2 ช่วง' },
  { key: 'night_before', label: 'คืนก่อนหน้า', shortLabel: 'คืนก่อน' },
  { key: 'same_day', label: 'ก่อนเวลาวันนั้น', shortLabel: 'วันนั้น' },
  { key: 'none', label: 'ไม่แจ้งเตือน', shortLabel: 'ปิดเตือน' },
];

export const REMINDER_MODE_MAP = Object.fromEntries(REMINDER_MODES.map((m) => [m.key, m]));

export const SAME_DAY_LEAD_PRESETS = [15, 30, 60, 120];

export const SAME_DAY_LEAD_OPTIONS = [
  { minutes: 15, label: '15 นาที' },
  { minutes: 30, label: '30 นาที' },
  { minutes: 60, label: '1 ชม.' },
  { minutes: 120, label: '2 ชม.' },
];

export const ALL_CATEGORIES = [
  'weight_training',
  'running',
  'cardio',
  'class',
  'swimming',
  'climbing',
  'outdoor_sport',
];

export const EN_CATEGORY_LABELS = {
  weight_training: 'Weight Training',
  running: 'Running',
  cardio: 'Cardio',
  class: 'Group Class',
  swimming: 'Swimming',
  climbing: 'Climbing',
  outdoor_sport: 'Outdoor Sport',
};

export const EN_VENUE_LABELS = {
  gym: 'Gym',
  non_gym: 'Non-Gym',
};

export const THAI_CATEGORY_LABELS = {
  weight_training: 'เวทเทรนนิ่ง',
  running: 'วิ่ง',
  cardio: 'คาร์ดิโอ / HIIT',
  class: 'คลาส / โยคะ',
  swimming: 'ว่ายน้ำ',
  climbing: 'ปีนผา',
  outdoor_sport: 'กีฬากลางแจ้ง',
};

export const THAI_VENUE_LABELS = {
  gym: 'ในยิม',
  non_gym: 'นอกยิม',
};

export const NAV_TABS = [
  { id: 'home', label: 'หน้าหลัก', shortLabel: 'หน้าหลัก', icon: 'icon-nav-home' },
  { id: 'calendar', label: 'ปฏิทิน & บันทึก', shortLabel: 'ปฏิทิน', icon: 'icon-nav-calendar' },
  { id: 'planner', label: 'ตาราง & เตือน', shortLabel: 'ตาราง', icon: 'icon-nav-plan' },
  { id: 'stats', label: 'สถิติ & เมมเบอร์', shortLabel: 'สถิติ', icon: 'icon-nav-stats' },
];

export const VENUES = {
  gym: {
    key: 'gym',
    label: 'สมาชิกยิม',
    fullLabel: 'สมาชิกยิม (นับหารค่าสมาชิก)',
    shortLabel: 'ในยิม',
    hint: 'นับรวมคำนวณความคุ้มค่าค่าสมาชิกยิมรายปี (ROI)',
    icon: 'icon-venue-gym',
  },
  non_gym: {
    key: 'non_gym',
    label: 'นอกยิม / ทั่วไป',
    fullLabel: 'นอกยิม / ทั่วไป',
    shortLabel: 'นอกยิม',
    hint: 'วิ่งสวน ปีนผา กีฬาทั่วไป — นับรวมสถิติสุขภาพและสตรีค ไม่หารค่าสมาชิกยิม',
    icon: 'icon-venue-non_gym',
  },
};

export const CATEGORIES = [
  {
    key: 'weight_training',
    label: 'เวทเทรนนิ่ง',
    shortLabel: 'เวท',
    icon: 'icon-weight_training',
    defaultVenue: 'gym',
    suggestions: ['ยิมสาขาหลัก', 'โซน Free Weight', 'ฟิตเนสคอนโด'],
  },
  {
    key: 'running',
    label: 'วิ่ง',
    shortLabel: 'วิ่ง',
    icon: 'icon-running',
    defaultVenue: 'non_gym',
    suggestions: ['สวนลุมพินี', 'สวนเบญจกิติ', 'ลู่วิ่งในยิม'],
  },
  {
    key: 'cardio',
    label: 'คาร์ดิโอ / HIIT',
    shortLabel: 'คาร์ดิโอ',
    icon: 'icon-cardio',
    defaultVenue: 'gym',
    suggestions: ['โซนคาร์ดิโอ', 'บ้าน / ห้องนั่งเล่น', 'สตูดิโอ HIIT'],
  },
  {
    key: 'class',
    label: 'คลาส / โยคะ',
    shortLabel: 'คลาส / โยคะ',
    icon: 'icon-class',
    defaultVenue: 'gym',
    suggestions: ['ห้องคลาสสตูดิโอ', 'สตูดิโอโยคะ', 'พิลาทิส'],
  },
  {
    key: 'swimming',
    label: 'ว่ายน้ำ',
    shortLabel: 'ว่ายน้ำ',
    icon: 'icon-swimming',
    defaultVenue: 'non_gym',
    suggestions: ['สระว่ายน้ำคอนโด', 'สระว่ายน้ำสปอร์ตคลับ', 'สระ 50 เมตร'],
  },
  {
    key: 'climbing',
    label: 'ปีนผา',
    shortLabel: 'ปีนผา',
    icon: 'icon-climbing',
    defaultVenue: 'non_gym',
    suggestions: ['Urban Playground', 'Stonegoat', 'Balance Climbing'],
  },
  {
    key: 'outdoor_sport',
    label: 'กีฬากลางแจ้ง / อื่นๆ',
    shortLabel: 'กลางแจ้ง',
    icon: 'icon-outdoor_sport',
    defaultVenue: 'non_gym',
    suggestions: ['สนามแบดมินตัน', 'สนามปั่นจักรยาน', 'สนามเทนนิส'],
  },
];

export const CATEGORY_MAP = Object.fromEntries(CATEGORIES.map((c) => [c.key, c]));

export const WEEKDAYS = [
  { index: 0, short: 'จ', label: 'วันจันทร์', shortDot: 'จ.' },
  { index: 1, short: 'อ', label: 'วันอังคาร', shortDot: 'อ.' },
  { index: 2, short: 'พ', label: 'วันพุธ', shortDot: 'พ.' },
  { index: 3, short: 'พฤ', label: 'วันพฤหัสบดี', shortDot: 'พฤ.' },
  { index: 4, short: 'ศ', label: 'วันศุกร์', shortDot: 'ศ.' },
  { index: 5, short: 'ส', label: 'วันเสาร์', shortDot: 'ส.' },
  { index: 6, short: 'อา', label: 'วันอาทิตย์', shortDot: 'อา.' },
];

export const THAI_MONTHS_SHORT = [
  'ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.',
  'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.',
];

export const THAI_MONTHS_FULL = [
  'มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน',
  'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม',
];

export const COMMON_TIMEZONES = [
  { value: 'Asia/Bangkok', label: 'Asia/Bangkok (GMT+7 ประเทศไทย)' },
  { value: 'Asia/Singapore', label: 'Asia/Singapore (GMT+8)' },
  { value: 'Asia/Tokyo', label: 'Asia/Tokyo (GMT+9)' },
  { value: 'Europe/London', label: 'Europe/London (GMT/BST)' },
  { value: 'America/New_York', label: 'America/New_York (ET)' },
  { value: 'America/Los_Angeles', label: 'America/Los_Angeles (PT)' },
  { value: 'UTC', label: 'UTC' },
];

export const CURRENCY_SYMBOLS = {
  THB: '฿',
  USD: '$',
  EUR: '€',
  GBP: '£',
  JPY: '¥',
  SGD: 'S$',
};

export const DURATION_PRESETS = [30, 60, 120, 180];

export const DURATION_PRESET_OPTIONS = [
  { minutes: 30, label: '30 นาที' },
  { minutes: 60, label: '1 ชม.' },
  { minutes: 120, label: '2 ชม.' },
  { minutes: 180, label: '3 ชม.' },
];

/**
 * Browser Notification API helpers & iOS Safari PWA guidance.
 */

export function isNotificationSupported() {
  return typeof window !== 'undefined' && 'Notification' in window;
}

export function getNotificationPermission() {
  if (!isNotificationSupported()) return 'unsupported';
  return Notification.permission; // 'default' | 'granted' | 'denied'
}

export function isIOSDevice() {
  if (typeof navigator === 'undefined') return false;
  return /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

export function isStandalonePWA() {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia?.('(display-mode: standalone)').matches ||
    window.navigator.standalone === true
  );
}

export async function requestNotificationPermission() {
  if (!isNotificationSupported()) {
    return 'unsupported';
  }
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

export function sendTestNotification() {
  if (!isNotificationSupported() || Notification.permission !== 'granted') {
    return false;
  }
  try {
    new Notification('MyGym Diary — ทดสอบการแจ้งเตือน', {
      body: 'ระบบแจ้งเตือนพร้อมใช้งานแล้ว! อย่าลืมเช็กอินหลังออกกำลังกายเพื่อลดต้นทุนต่อครั้งนะ',
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      tag: 'mygym-test-notification',
    });
    return true;
  } catch {
    return false;
  }
}

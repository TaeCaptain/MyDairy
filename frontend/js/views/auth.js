/**
 * Authentication View — Login & Register (Clean Minimal Light Card)
 */

import { api, setStoredToken } from '../api.js';
import { COMMON_TIMEZONES } from '../constants.js';
import { escapeHtml, showToast } from '../utils.js';

export function renderAuthView(container, { onAuthenticated }) {
  let mode = 'login'; // 'login' | 'register'
  let isSubmitting = false;
  let errorMessage = '';
  let showPassword = false;
  let formValues = {
    email: '',
    password: '',
    display_name: '',
    timezone: 'Asia/Bangkok',
  };

  function draw() {
    const isRegister = mode === 'register';

    container.innerHTML = `
      <main class="auth-page">
        <section class="auth-card" aria-labelledby="auth-heading">
          <div class="auth-header">
            <img src="/icons/icon.svg" alt="MyGym Diary" class="auth-logo" width="52" height="52" />
            <h1 id="auth-heading" class="auth-title">MyGym Diary</h1>
            <p class="auth-subtitle">บันทึกรอบออกกำลังกาย &amp; คำนวณความคุ้มค่าเมมเบอร์รายปี</p>
          </div>

          <div class="segmented" role="tablist" aria-label="เลือกโหมดเข้าสู่ระบบหรือสมัครสมาชิก" style="margin-bottom: var(--space-5);">
            <button
              type="button"
              role="tab"
              aria-selected="${!isRegister}"
              class="segmented-btn ${!isRegister ? 'is-active' : ''}"
              data-auth-mode="login"
            >
              เข้าสู่ระบบ
            </button>
            <button
              type="button"
              role="tab"
              aria-selected="${isRegister}"
              class="segmented-btn ${isRegister ? 'is-active' : ''}"
              data-auth-mode="register"
            >
              สมัครสมาชิก
            </button>
          </div>

          <form id="auth-form" class="form-stack" novalidate>
            ${
              errorMessage
                ? `<div class="form-error" role="alert">${escapeHtml(errorMessage)}</div>`
                : ''
            }

            ${
              isRegister
                ? `
              <div class="field">
                <label class="field-label" for="auth-display-name">ชื่อที่แสดง</label>
                <input
                  id="auth-display-name"
                  name="display_name"
                  type="text"
                  class="input"
                  placeholder="เช่น พัฒน์, มายด์"
                  maxlength="100"
                  autocomplete="name"
                  required
                  value="${escapeHtml(formValues.display_name)}"
                />
              </div>
            `
                : ''
            }

            <div class="field">
              <label class="field-label" for="auth-email">อีเมล</label>
              <input
                id="auth-email"
                name="email"
                type="email"
                class="input"
                placeholder="you@example.com"
                autocomplete="email"
                required
                value="${escapeHtml(formValues.email)}"
              />
            </div>

            <div class="field">
              <label class="field-label" for="auth-password">รหัสผ่าน${isRegister ? ' (อย่างน้อย 8 ตัวอักษร)' : ''}</label>
              <div class="input-password-wrap">
                <input
                  id="auth-password"
                  name="password"
                  type="${showPassword ? 'text' : 'password'}"
                  class="input"
                  placeholder="${isRegister ? 'ตั้งรหัสผ่านอย่างน้อย 8 ตัวอักษร' : 'กรอกรหัสผ่านของคุณ'}"
                  minlength="${isRegister ? '8' : '1'}"
                  maxlength="128"
                  autocomplete="${isRegister ? 'new-password' : 'current-password'}"
                  required
                  value="${escapeHtml(formValues.password)}"
                />
                <button
                  type="button"
                  class="password-toggle"
                  data-toggle-password
                  aria-label="${showPassword ? 'ซ่อนรหัสผ่าน' : 'แสดงรหัสผ่าน'}"
                >
                  ${showPassword ? 'ซ่อน' : 'แสดง'}
                </button>
              </div>
            </div>

            ${
              isRegister
                ? `
              <div class="field">
                <label class="field-label" for="auth-timezone">เขตเวลา (Timezone)</label>
                <select id="auth-timezone" name="timezone" class="select">
                  ${COMMON_TIMEZONES.map(
                    (tz) => `
                    <option value="${escapeHtml(tz.value)}" ${formValues.timezone === tz.value ? 'selected' : ''}>
                      ${escapeHtml(tz.label)}
                    </option>
                  `
                  ).join('')}
                </select>
              </div>
            `
                : ''
            }

            <button type="submit" class="btn btn-primary btn-lg btn-block" ${isSubmitting ? 'disabled' : ''}>
              ${isSubmitting ? '<span class="spinner" aria-hidden="true"></span>' : ''}
              <span>${isRegister ? 'สร้างบัญชีและเริ่มใช้งาน' : 'เข้าสู่ระบบ'}</span>
            </button>
          </form>

          <p class="auth-footer-note">
            ข้อมูลของคุณซิงก์บนคลาวด์อย่างปลอดภัย ใช้งานได้ทั้งมือถือและคอมพิวเตอร์
          </p>
        </section>
      </main>
    `;

    bindEvents();
  }

  function syncInputs() {
    const form = container.querySelector('#auth-form');
    if (!form) return;
    formValues.email = form.querySelector('[name="email"]')?.value ?? formValues.email;
    formValues.password = form.querySelector('[name="password"]')?.value ?? formValues.password;
    const dn = form.querySelector('[name="display_name"]');
    if (dn) formValues.display_name = dn.value;
    const tz = form.querySelector('[name="timezone"]');
    if (tz) formValues.timezone = tz.value;
  }

  function bindEvents() {
    container.querySelectorAll('[data-auth-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        syncInputs();
        mode = btn.getAttribute('data-auth-mode');
        errorMessage = '';
        draw();
      });
    });

    container.querySelector('[data-toggle-password]')?.addEventListener('click', () => {
      syncInputs();
      showPassword = !showPassword;
      draw();
    });

    container.querySelector('#auth-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      syncInputs();
      errorMessage = '';

      const email = formValues.email.trim();
      const password = formValues.password;
      const displayName = formValues.display_name.trim();
      const timezone = formValues.timezone || 'Asia/Bangkok';

      if (!email || !email.includes('@')) {
        errorMessage = 'กรุณากรอกอีเมลให้ถูกต้อง';
        draw();
        return;
      }
      if (mode === 'register') {
        if (!displayName) {
          errorMessage = 'กรุณากรอกชื่อที่แสดง';
          draw();
          return;
        }
        if (password.length < 8) {
          errorMessage = 'รหัสผ่านต้องมีอย่างน้อย 8 ตัวอักษร';
          draw();
          return;
        }
      } else if (!password) {
        errorMessage = 'กรุณากรอกรหัสผ่าน';
        draw();
        return;
      }

      isSubmitting = true;
      draw();

      try {
        const res =
          mode === 'register'
            ? await api.auth.register({
                email,
                password,
                display_name: displayName,
                timezone,
              })
            : await api.auth.login({ email, password });

        setStoredToken(res.access_token);
        showToast(
          mode === 'register' ? 'สร้างบัญชีเรียบร้อย ยินดีต้อนรับ!' : 'เข้าสู่ระบบสำเร็จ',
          'success'
        );
        onAuthenticated(res.user);
      } catch (err) {
        errorMessage = err?.message || 'ไม่สามารถเข้าสู่ระบบได้ กรุณาลองใหม่อีกครั้ง';
        isSubmitting = false;
        draw();
      }
    });
  }

  draw();
}

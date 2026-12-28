/**
 * Reusable Leaflet Map & Location Pin Picker Module for MyGym Diary (v2.2)
 * - Uses vendored Leaflet (/vendor/leaflet/leaflet.js + leaflet.css) — 100% CSP compliant
 * - Clean Light (CartoDB Positron) & OpenStreetMap Standard layers, persisted in mygym_ui_prefs
 * - Strict XSS safety: all strings escaped via escapeHtml() / textContent, 0 inline handlers
 * - Custom L.divIcon markers (avoids missing default Leaflet marker PNG 404s)
 */

import { CATEGORY_MAP, PREFS_STORAGE_KEY } from './constants.js';
import {
  closeModal,
  escapeHtml,
  formatNumber,
  formatThaiDate,
  openModal,
  showToast,
} from './utils.js';

export const DEFAULT_CENTER = [13.7563, 100.5018]; // Bangkok
export const DEFAULT_ZOOM = 12;

export const MAP_STYLES = {
  clean: {
    key: 'clean',
    label: 'Clean Light',
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    options: {
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors',
      maxZoom: 19,
    },
  },
  osm: {
    key: 'osm',
    label: 'OSM มาตรฐาน',
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    options: {
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors',
      maxZoom: 19,
    },
  },
};

export function getSavedMapStyle() {
  try {
    const prefs = JSON.parse(localStorage.getItem(PREFS_STORAGE_KEY) || '{}');
    return prefs.mapStyle === 'osm' ? 'osm' : 'clean';
  } catch {
    return 'clean';
  }
}

export function saveMapStyle(styleKey) {
  const normalized = styleKey === 'osm' ? 'osm' : 'clean';
  try {
    const prefs = JSON.parse(localStorage.getItem(PREFS_STORAGE_KEY) || '{}');
    localStorage.setItem(
      PREFS_STORAGE_KEY,
      JSON.stringify({ ...prefs, mapStyle: normalized })
    );
  } catch {
    // Ignore storage quota / privacy failures
  }
  return normalized;
}

export function isValidCoordPair(lat, lng) {
  const la = Number(lat);
  const lo = Number(lng);
  return (
    lat !== null &&
    lat !== undefined &&
    lng !== null &&
    lng !== undefined &&
    Number.isFinite(la) &&
    Number.isFinite(lo) &&
    la >= -90 &&
    la <= 90 &&
    lo >= -180 &&
    lo <= 180
  );
}

export function formatCoords(lat, lng) {
  if (!isValidCoordPair(lat, lng)) return '';
  return `${Number(lat).toFixed(5)}, ${Number(lng).toFixed(5)}`;
}

export function findLocationPin(pins, name) {
  const target = String(name || '').trim().toLowerCase();
  if (!target || !Array.isArray(pins)) return null;
  return (
    pins.find(
      (p) =>
        p &&
        typeof p.name === 'string' &&
        p.name.trim().toLowerCase() === target &&
        isValidCoordPair(p.latitude, p.longitude)
    ) || null
  );
}

export function upsertLocationPin(pins, pin, previousName = null) {
  const list = Array.isArray(pins) ? [...pins] : [];
  const cleanName = String(pin?.name || '').trim().slice(0, 120);
  if (!cleanName || !isValidCoordPair(pin?.latitude, pin?.longitude)) {
    return list;
  }
  const normalizedPin = {
    name: cleanName,
    latitude: Number(Number(pin.latitude).toFixed(6)),
    longitude: Number(Number(pin.longitude).toFixed(6)),
    address: pin.address ? String(pin.address).trim().slice(0, 240) || null : null,
  };
  const nextKey = cleanName.toLowerCase();
  const prevKey = previousName ? String(previousName).trim().toLowerCase() : null;

  const filtered = list.filter((item) => {
    const k = String(item?.name || '').trim().toLowerCase();
    if (!k) return false;
    if (k === nextKey) return false;
    if (prevKey && k === prevKey) return false;
    return true;
  });

  if (filtered.length >= 100) {
    filtered.pop();
  }
  filtered.push(normalizedPin);
  return filtered;
}

export function removeLocationPin(pins, name) {
  const target = String(name || '').trim().toLowerCase();
  if (!target || !Array.isArray(pins)) return Array.isArray(pins) ? [...pins] : [];
  return pins.filter((item) => String(item?.name || '').trim().toLowerCase() !== target);
}

export function filterMapLocations(mapLocations = [], filters = {}) {
  const list = Array.isArray(mapLocations) ? mapLocations : [];
  const venue = filters?.venue || 'all';
  const category = filters?.category || '';
  const membershipId = filters?.membershipId || '';

  return list.filter((loc) => {
    if (!loc || !isValidCoordPair(loc.latitude, loc.longitude)) return false;

    const total = Number(loc.total_visits || 0);
    const gymVisits = Number(loc.gym_visits || 0);
    const nonGymVisits = Number(loc.non_gym_visits || 0);

    if (venue === 'gym' && gymVisits <= 0) {
      return false;
    }
    if (venue === 'non_gym' && nonGymVisits <= 0) {
      return false;
    }
    if (category) {
      const catCount = Number((loc.categories && loc.categories[category]) || 0);
      if (catCount <= 0) return false;
    }
    if (membershipId) {
      const ids = Array.isArray(loc.membership_ids) ? loc.membership_ids : [];
      if (!ids.includes(membershipId)) return false;
    }
    // venue === 'all' with no category/member filter keeps 0-visit saved pins visible too
    return total >= 0;
  });
}

function createTileLayer(L, styleKey) {
  const def = MAP_STYLES[styleKey] || MAP_STYLES.clean;
  return L.tileLayer(def.url, def.options);
}

function createWorkoutPinIcon(L, loc) {
  const total = Number(loc.total_visits || 0);
  const gymVisits = Number(loc.gym_visits || 0);
  const nonGymVisits = Number(loc.non_gym_visits || 0);

  let variantClass = 'is-empty';
  if (total > 0) {
    if (gymVisits > 0 && nonGymVisits > 0) {
      variantClass = 'is-both';
    } else if (gymVisits > 0) {
      variantClass = 'is-gym';
    } else {
      variantClass = 'is-non-gym';
    }
  }

  let size = 32;
  if (total >= 50) size = 40;
  else if (total >= 10) size = 36;

  const badgeText = total > 0 ? escapeHtml(String(total)) : '📍';
  const sizeClass = total >= 50 ? 'is-lg' : total >= 10 ? 'is-md' : '';

  return L.divIcon({
    className: 'map-pin-icon-host',
    html: `<div class="map-pin-marker ${variantClass} ${sizeClass} tabular-nums">${badgeText}</div>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
    popupAnchor: [0, -(size / 2 + 4)],
  });
}

function createPickerPinIcon(L) {
  return L.divIcon({
    className: 'map-pin-icon-host',
    html: '<div class="map-picker-pin-marker" aria-hidden="true">📍</div>',
    iconSize: [36, 36],
    iconAnchor: [18, 32],
  });
}

function buildPopupHtml(loc) {
  const total = Number(loc.total_visits || 0);
  const gymVisits = Number(loc.gym_visits || 0);
  const nonGymVisits = Number(loc.non_gym_visits || 0);
  const latStr = Number(loc.latitude).toFixed(6);
  const lngStr = Number(loc.longitude).toFixed(6);
  const safeName = escapeHtml(loc.name || 'สถานที่ออกกำลังกาย');
  const safeAddress = loc.address ? escapeHtml(loc.address) : '';
  const topCat = loc.top_category ? CATEGORY_MAP[loc.top_category] : null;
  const lastVisitText = loc.last_visit_date
    ? formatThaiDate(loc.last_visit_date, { includeWeekday: false })
    : null;
  const memberNames = Array.isArray(loc.membership_names) ? loc.membership_names : [];

  const appleUrl = `https://maps.apple.com/?ll=${encodeURIComponent(`${latStr},${lngStr}`)}&q=${encodeURIComponent(loc.name || 'Workout Location')}`;
  const googleUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${latStr},${lngStr}`)}`;

  return `
    <div class="map-popup">
      <div class="map-popup-header">
        <strong class="map-popup-title">${safeName}</strong>
        <span class="map-popup-count tabular-nums">
          ${total > 0 ? `${formatNumber(total)} ครั้ง` : 'หมุดที่บันทึกไว้'}
        </span>
      </div>
      ${safeAddress ? `<p class="map-popup-address">${safeAddress}</p>` : ''}

      ${
        total > 0
          ? `
        <div class="map-popup-stats tabular-nums">
          ${gymVisits > 0 ? `<span class="map-popup-pill is-gym">ในยิม ${formatNumber(gymVisits)}</span>` : ''}
          ${nonGymVisits > 0 ? `<span class="map-popup-pill is-non-gym">นอกยิม ${formatNumber(nonGymVisits)}</span>` : ''}
          ${topCat ? `<span class="map-popup-pill is-cat">${escapeHtml(topCat.label)}</span>` : ''}
        </div>
      `
          : `<p class="map-popup-empty">ยังไม่มีประวัติเช็กอินที่สถานที่นี้</p>`
      }

      ${
        memberNames.length > 0
          ? `
        <div class="map-popup-members">
          ${memberNames.map((m) => `<span class="member-badge-sm">${escapeHtml(m)}</span>`).join('')}
        </div>
      `
          : ''
      }

      ${
        lastVisitText
          ? `<div class="map-popup-meta tabular-nums">ล่าสุด: ${escapeHtml(lastVisitText)}</div>`
          : ''
      }

      <div class="map-popup-actions">
        <a
          class="map-popup-link"
          href="${escapeHtml(appleUrl)}"
          target="_blank"
          rel="noopener noreferrer"
        >Apple Maps</a>
        <a
          class="map-popup-link"
          href="${escapeHtml(googleUrl)}"
          target="_blank"
          rel="noopener noreferrer"
        >Google Maps</a>
        <button type="button" class="map-popup-edit-btn" data-map-edit-pin="true">แก้ไขหมุด</button>
      </div>
    </div>
  `;
}

function renderOfflineSummaryHtml(filteredLocations) {
  if (!filteredLocations.length) {
    return `
      <div class="map-offline-banner" role="status">
        <strong>โหมดออฟไลน์</strong> — ไม่สามารถโหลดภาพแผนที่ได้ขณะนี้ และยังไม่มีหมุดที่ตรงกับตัวกรอง
      </div>
    `;
  }

  return `
    <div class="map-offline-banner" role="status">
      <strong>โหมดออฟไลน์</strong> — ไม่สามารถโหลดภาพแผนที่ได้ขณะนี้ แสดงรายการพิกัดที่บันทึกไว้แทน (${formatNumber(filteredLocations.length)} แห่ง)
    </div>
    <div class="map-offline-list">
      ${filteredLocations
        .map((loc, idx) => {
          const total = Number(loc.total_visits || 0);
          return `
            <div class="map-offline-item">
              <div class="map-offline-item-main">
                <strong class="map-offline-item-name">${escapeHtml(loc.name)}</strong>
                <span class="text-xs text-muted tabular-nums">
                  ${total > 0 ? `${formatNumber(total)} ครั้ง` : '0 ครั้ง'} · ${escapeHtml(formatCoords(loc.latitude, loc.longitude))}
                </span>
              </div>
              <button type="button" class="btn btn-ghost btn-sm" data-offline-edit-idx="${idx}">แก้ไขหมุด</button>
            </div>
          `;
        })
        .join('')}
    </div>
  `;
}

/**
 * Mount the interactive Leaflet Workout Locations Map on #stats.
 * Always call returned controller.destroy() before re-rendering or unmounting.
 */
export function mountStatsWorkoutMap(containerEl, options = {}) {
  if (!containerEl) {
    return { destroy() {}, setStyle() {}, filteredCount: 0 };
  }

  const {
    mapLocations = [],
    filters = {},
    styleKey = getSavedMapStyle(),
    onEditPin = null,
    offlineFallbackEl = null,
  } = options;

  const filtered = filterMapLocations(mapLocations, filters);
  const L = typeof window !== 'undefined' ? window.L : null;

  let destroyed = false;
  let map = null;
  let tileLayer = null;
  let invalidateTimer = null;

  function syncOfflineFallback() {
    if (!offlineFallbackEl) return;
    if (!navigator.onLine || !L) {
      offlineFallbackEl.hidden = false;
      offlineFallbackEl.innerHTML = renderOfflineSummaryHtml(filtered);
      offlineFallbackEl.querySelectorAll('[data-offline-edit-idx]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.getAttribute('data-offline-edit-idx'));
          const loc = filtered[idx];
          if (loc && typeof onEditPin === 'function') {
            onEditPin(loc);
          }
        });
      });
    } else {
      offlineFallbackEl.hidden = true;
      offlineFallbackEl.innerHTML = '';
    }
  }

  const handleOnlineState = () => {
    if (destroyed) return;
    syncOfflineFallback();
    if (navigator.onLine && map) {
      map.invalidateSize();
    }
  };

  window.addEventListener('online', handleOnlineState);
  window.addEventListener('offline', handleOnlineState);

  if (!L) {
    containerEl.innerHTML = `
      <div class="empty-state" style="padding: var(--space-6) var(--space-4);">
        <p class="empty-state-title">ไม่สามารถโหลดไลบรารีแผนที่ได้</p>
        <p class="empty-state-desc">กรุณารีเฟรชหน้าเว็บเพื่อโหลดแผนที่อีกครั้ง</p>
      </div>
    `;
    syncOfflineFallback();
    return {
      filteredCount: filtered.length,
      setStyle() {},
      destroy() {
        destroyed = true;
        window.removeEventListener('online', handleOnlineState);
        window.removeEventListener('offline', handleOnlineState);
      },
    };
  }

  containerEl.innerHTML = '';
  containerEl.classList.toggle('map-style-clean', styleKey !== 'osm');
  map = L.map(containerEl, {
    center: DEFAULT_CENTER,
    zoom: DEFAULT_ZOOM,
    zoomControl: false,
    scrollWheelZoom: false,
  });
  L.control.zoom({ position: 'bottomright' }).addTo(map);

  tileLayer = createTileLayer(L, styleKey).addTo(map);

  const boundsLatLngs = [];
  for (const loc of filtered) {
    const lat = Number(loc.latitude);
    const lng = Number(loc.longitude);
    boundsLatLngs.push([lat, lng]);

    const marker = L.marker([lat, lng], {
      icon: createWorkoutPinIcon(L, loc),
      title: String(loc.name || ''),
    }).addTo(map);

    marker.bindPopup(buildPopupHtml(loc), {
      maxWidth: 270,
      minWidth: 210,
      className: 'mygym-leaflet-popup',
    });

    marker.on('popupopen', (evt) => {
      const popupEl = evt.popup?.getElement();
      const editBtn = popupEl?.querySelector('[data-map-edit-pin]');
      if (editBtn && typeof onEditPin === 'function') {
        editBtn.addEventListener(
          'click',
          () => {
            map?.closePopup();
            onEditPin(loc);
          },
          { once: true }
        );
      }
    });
  }

  if (boundsLatLngs.length > 0) {
    const bounds = L.latLngBounds(boundsLatLngs);
    map.fitBounds(bounds, { padding: [36, 36], maxZoom: 15 });
  } else {
    map.setView(DEFAULT_CENTER, DEFAULT_ZOOM);
  }

  syncOfflineFallback();

  invalidateTimer = window.setTimeout(() => {
    if (!destroyed && map) {
      map.invalidateSize();
    }
  }, 120);

  return {
    map,
    filteredCount: filtered.length,
    setStyle(nextStyleKey) {
      if (destroyed || !map) return;
      const saved = saveMapStyle(nextStyleKey);
      containerEl.classList.toggle('map-style-clean', saved !== 'osm');
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (invalidateTimer !== null) {
        window.clearTimeout(invalidateTimer);
        invalidateTimer = null;
      }
      window.removeEventListener('online', handleOnlineState);
      window.removeEventListener('offline', handleOnlineState);
      if (map) {
        map.remove();
        map = null;
      }
      tileLayer = null;
    },
  };
}

/**
 * Open the reusable Location Pin Picker Modal supporting all 3 methods:
 * 1) Current GPS location
 * 2) Nominatim place search
 * 3) Interactive tap-on-map / draggable pin inside mini Leaflet map
 */
export function openLocationPinModal(options = {}) {
  const {
    title = 'ปักหมุดสถานที่ออกกำลังกาย',
    initialName = '',
    initialLat = null,
    initialLng = null,
    initialAddress = null,
    allowDelete = false,
    showSavePinCheckbox = false,
    defaultSavePin = true,
    onSave = null,
    onDelete = null,
  } = options;

  const hasInitialCoords = isValidCoordPair(initialLat, initialLng);
  let selectedLat = hasInitialCoords ? Number(initialLat) : null;
  let selectedLng = hasInitialCoords ? Number(initialLng) : null;
  let selectedAddress = initialAddress ? String(initialAddress).trim() : '';
  let currentStyle = getSavedMapStyle();
  let busy = false;

  openModal({
    title,
    panelClass: 'modal-panel-map',
    bodyHtml: `
      <form id="location-pin-form" class="form-stack">
        <div class="field">
          <label class="field-label" for="pin-name-input">ชื่อสถานที่ / สาขา</label>
          <input
            id="pin-name-input"
            name="name"
            type="text"
            maxlength="120"
            required
            class="input"
            placeholder="เช่น Fitness First พระราม 9, สวนลุมพินี"
            value="${escapeHtml(initialName)}"
          />
        </div>

        <!-- Method 1 & 2: GPS Button + Place Search -->
        <div class="pin-tools-stack">
          <button type="button" class="btn btn-secondary btn-block" id="btn-pin-gps">
            <span aria-hidden="true">📍</span>
            <span id="btn-pin-gps-label">ใช้ตำแหน่ง GPS ปัจจุบัน</span>
          </button>

          <div class="field">
            <label class="field-label" for="pin-search-input">ค้นหาชื่อสถานที่</label>
            <div class="inline-add-row">
              <input
                id="pin-search-input"
                type="search"
                maxlength="120"
                class="input"
                placeholder="เช่น สวนลุมพินี, Fitness First อโศก"
                value="${escapeHtml(initialName)}"
              />
              <button type="button" class="btn btn-secondary" id="btn-pin-search">
                <span aria-hidden="true">🔍</span>
                <span>ค้นหา</span>
              </button>
            </div>
            <div id="pin-search-status" class="text-xs text-muted" role="status" aria-live="polite"></div>
            <div id="pin-search-results" class="pin-search-results" hidden></div>
          </div>
        </div>

        <!-- Method 3: Interactive Mini Leaflet Map -->
        <div class="field">
          <div class="pin-map-header">
            <span class="field-label" style="margin: 0;">👆 แตะบนแผนที่เพื่อปักหมุด</span>
            <div class="map-style-toggle is-compact" role="group" aria-label="เลือกสไตล์แผนที่">
              <button
                type="button"
                class="map-style-btn ${currentStyle === 'clean' ? 'is-active' : ''}"
                data-picker-style="clean"
                aria-pressed="${currentStyle === 'clean'}"
              >Clean Light</button>
              <button
                type="button"
                class="map-style-btn ${currentStyle === 'osm' ? 'is-active' : ''}"
                data-picker-style="osm"
                aria-pressed="${currentStyle === 'osm'}"
              >OSM</button>
            </div>
          </div>

          <div id="pin-picker-map" class="pin-picker-map" aria-label="แผนที่สำหรับแตะเลือกพิกัด"></div>

          <div class="pin-coords-readout tabular-nums" id="pin-coords-readout">
            ${
              hasInitialCoords
                ? `<span>พิกัดที่เลือก: <strong>${escapeHtml(formatCoords(selectedLat, selectedLng))}</strong></span>`
                : `<span class="text-muted">ยังไม่ได้เลือกพิกัด — กดปุ่ม GPS, ค้นหา หรือแตะบนแผนที่ด้านบน</span>`
            }
          </div>
          <div class="text-xs text-muted pin-address-readout" id="pin-address-readout" ${selectedAddress ? '' : 'hidden'}>
            ${escapeHtml(selectedAddress)}
          </div>
        </div>

        ${
          showSavePinCheckbox
            ? `
          <label class="pin-save-checkbox-row" for="pin-save-reuse-checkbox">
            <input
              id="pin-save-reuse-checkbox"
              type="checkbox"
              ${defaultSavePin ? 'checked' : ''}
            />
            <span>บันทึกพิกัดนี้ไว้ใช้ครั้งถัดไปด้วย</span>
          </label>
        `
            : ''
        }

        <div class="modal-footer pin-modal-footer">
          ${
            allowDelete && typeof onDelete === 'function'
              ? `<button type="button" class="btn btn-danger-outline btn-sm" id="btn-pin-delete">ลบหมุด</button>`
              : '<span></span>'
          }
          <div class="row-inline">
            <button type="button" class="btn btn-secondary" data-modal-cancel>ยกเลิก</button>
            <button type="submit" class="btn btn-primary" id="btn-pin-save" ${hasInitialCoords ? '' : 'disabled'}>บันทึกหมุด</button>
          </div>
        </div>
      </form>
    `,
    onMount(panel) {
      let destroyed = false;
      let miniMap = null;
      let tileLayer = null;
      let marker = null;
      let invalidateTimer = null;

      const L = typeof window !== 'undefined' ? window.L : null;
      const mapEl = panel.querySelector('#pin-picker-map');
      const nameInput = panel.querySelector('#pin-name-input');
      const searchInput = panel.querySelector('#pin-search-input');
      const searchBtn = panel.querySelector('#btn-pin-search');
      const searchStatus = panel.querySelector('#pin-search-status');
      const searchResultsEl = panel.querySelector('#pin-search-results');
      const gpsBtn = panel.querySelector('#btn-pin-gps');
      const gpsLabel = panel.querySelector('#btn-pin-gps-label');
      const coordsReadout = panel.querySelector('#pin-coords-readout');
      const addressReadout = panel.querySelector('#pin-address-readout');
      const saveBtn = panel.querySelector('#btn-pin-save');
      const deleteBtn = panel.querySelector('#btn-pin-delete');
      const reuseCheckbox = panel.querySelector('#pin-save-reuse-checkbox');

      panel.querySelector('[data-modal-cancel]')?.addEventListener('click', closeModal);

      function updateReadout() {
        const hasCoords = isValidCoordPair(selectedLat, selectedLng);
        if (coordsReadout) {
          if (hasCoords) {
            coordsReadout.innerHTML = `<span>พิกัดที่เลือก: <strong>${escapeHtml(formatCoords(selectedLat, selectedLng))}</strong> (แตะหรือลากหมุดเพื่อปรับได้)</span>`;
          } else {
            coordsReadout.innerHTML = `<span class="text-muted">ยังไม่ได้เลือกพิกัด — กดปุ่ม GPS, ค้นหา หรือแตะบนแผนที่ด้านบน</span>`;
          }
        }
        if (addressReadout) {
          if (selectedAddress) {
            addressReadout.textContent = selectedAddress;
            addressReadout.hidden = false;
          } else {
            addressReadout.textContent = '';
            addressReadout.hidden = true;
          }
        }
        if (saveBtn) {
          saveBtn.disabled = busy || !hasCoords;
        }
      }

      function setPoint(lat, lng, { pan = true, zoom = 16, address = undefined } = {}) {
        if (!isValidCoordPair(lat, lng)) return;
        selectedLat = Number(Number(lat).toFixed(6));
        selectedLng = Number(Number(lng).toFixed(6));
        if (address !== undefined) {
          selectedAddress = address ? String(address).trim().slice(0, 240) : '';
        }

        if (miniMap && L) {
          if (!marker) {
            marker = L.marker([selectedLat, selectedLng], {
              icon: createPickerPinIcon(L),
              draggable: true,
            }).addTo(miniMap);
            marker.on('dragend', () => {
              const pos = marker.getLatLng();
              selectedLat = Number(pos.lat.toFixed(6));
              selectedLng = Number(pos.lng.toFixed(6));
              updateReadout();
            });
          } else {
            marker.setLatLng([selectedLat, selectedLng]);
          }
          if (pan) {
            const targetZoom = Math.max(miniMap.getZoom() || DEFAULT_ZOOM, zoom);
            miniMap.setView([selectedLat, selectedLng], targetZoom, { animate: true });
          }
        }
        updateReadout();
      }

      // Mount interactive mini Leaflet map
      if (L && mapEl) {
        const startCenter = hasInitialCoords
          ? [selectedLat, selectedLng]
          : DEFAULT_CENTER;
        const startZoom = hasInitialCoords ? 15 : DEFAULT_ZOOM;

        mapEl.classList.toggle('map-style-clean', currentStyle !== 'osm');
        miniMap = L.map(mapEl, {
          center: startCenter,
          zoom: startZoom,
          zoomControl: false,
        });
        L.control.zoom({ position: 'bottomright' }).addTo(miniMap);
        tileLayer = createTileLayer(L, currentStyle).addTo(miniMap);

        if (hasInitialCoords) {
          setPoint(selectedLat, selectedLng, { pan: false });
        }

        miniMap.on('click', (evt) => {
          setPoint(evt.latlng.lat, evt.latlng.lng, { pan: false });
        });

        invalidateTimer = window.setTimeout(() => {
          if (!destroyed && miniMap) {
            miniMap.invalidateSize();
          }
        }, 120);
      } else if (mapEl) {
        mapEl.innerHTML = `<div class="empty-state" style="padding: var(--space-4);"><p class="empty-state-desc">ไม่สามารถแสดงแผนที่ได้ในขณะนี้</p></div>`;
      }

      // Style toggle inside modal
      panel.querySelectorAll('[data-picker-style]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const next = btn.getAttribute('data-picker-style');
          if (!next || next === currentStyle) return;
          currentStyle = saveMapStyle(next);
          panel.querySelectorAll('[data-picker-style]').forEach((b) => {
            const active = b.getAttribute('data-picker-style') === currentStyle;
            b.classList.toggle('is-active', active);
            b.setAttribute('aria-pressed', String(active));
          });
          if (miniMap && mapEl) {
            mapEl.classList.toggle('map-style-clean', currentStyle !== 'osm');
          }
        });
      });

      // Method 1: Current GPS location
      gpsBtn?.addEventListener('click', () => {
        if (!('geolocation' in navigator)) {
          showToast('เบราว์เซอร์นี้ไม่รองรับการระบุตำแหน่ง GPS กรุณาค้นหาหรือแตะบนแผนที่แทน', 'error');
          return;
        }
        gpsBtn.disabled = true;
        if (gpsLabel) gpsLabel.textContent = 'กำลังค้นหาตำแหน่ง GPS...';

        navigator.geolocation.getCurrentPosition(
          (pos) => {
            if (destroyed) return;
            gpsBtn.disabled = false;
            if (gpsLabel) gpsLabel.textContent = 'ใช้ตำแหน่ง GPS ปัจจุบัน';
            setPoint(pos.coords.latitude, pos.coords.longitude, {
              pan: true,
              zoom: 16,
            });
            showToast('ดึงพิกัด GPS ปัจจุบันเรียบร้อยแล้ว', 'success');
          },
          (err) => {
            if (destroyed) return;
            gpsBtn.disabled = false;
            if (gpsLabel) gpsLabel.textContent = 'ใช้ตำแหน่ง GPS ปัจจุบัน';
            let msg = 'ไม่สามารถดึงตำแหน่ง GPS ได้ กรุณาค้นหาชื่อสถานที่หรือแตะบนแผนที่แทน';
            if (err?.code === 1) {
              msg = 'ไม่ได้รับสิทธิ์เข้าถึง GPS กรุณาอนุญาตตำแหน่งในเบราว์เซอร์ หรือแตะปักหมุดบนแผนที่แทน';
            } else if (err?.code === 2) {
              msg = 'ไม่พบสัญญาณตำแหน่ง GPS ในขณะนี้ ลองค้นหาชื่อสถานที่หรือแตะบนแผนที่แทน';
            } else if (err?.code === 3) {
              msg = 'หมดเวลาการค้นหา GPS กรุณาลองอีกครั้งหรือแตะบนแผนที่แทน';
            }
            showToast(msg, 'error');
          },
          { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
        );
      });

      // Method 2: Nominatim place search
      async function runPlaceSearch() {
        const query = String(searchInput?.value || '').trim();
        if (!query) {
          showToast('กรุณาพิมพ์ชื่อสถานที่ที่ต้องการค้นหา', 'info');
          searchInput?.focus();
          return;
        }
        if (!navigator.onLine) {
          if (searchStatus) {
            searchStatus.textContent = 'ออฟไลน์อยู่ ไม่สามารถค้นหาสถานที่ออนไลน์ได้';
          }
          return;
        }

        if (searchBtn) searchBtn.disabled = true;
        if (searchStatus) searchStatus.textContent = 'กำลังค้นหาสถานที่...';
        if (searchResultsEl) {
          searchResultsEl.hidden = true;
          searchResultsEl.innerHTML = '';
        }

        try {
          const url = `https://nominatim.openstreetmap.org/search?format=json&limit=5&accept-language=th,en&q=${encodeURIComponent(query)}`;
          const res = await fetch(url, {
            headers: { Accept: 'application/json' },
          });
          if (!res.ok) {
            throw new Error(`HTTP ${res.status}`);
          }
          const items = await res.json();
          if (destroyed) return;

          if (!Array.isArray(items) || items.length === 0) {
            if (searchStatus) {
              searchStatus.textContent = 'ไม่พบสถานที่ที่ตรงกัน ลองใช้คำค้นที่สั้นลงหรือแตะบนแผนที่โดยตรง';
            }
            return;
          }

          if (searchStatus) {
            searchStatus.textContent = `พบ ${items.length} รายการ — แตะเพื่อเลือกพิกัด`;
          }

          if (searchResultsEl) {
            searchResultsEl.innerHTML = items
              .map((item, idx) => {
                const titlePart =
                  (item.name && String(item.name).trim()) ||
                  String(item.display_name || '').split(',')[0].trim() ||
                  query;
                return `
                  <button type="button" class="pin-search-result-item" data-search-result-idx="${idx}">
                    <strong class="pin-search-result-title">${escapeHtml(titlePart)}</strong>
                    <span class="pin-search-result-sub">${escapeHtml(item.display_name || '')}</span>
                  </button>
                `;
              })
              .join('');
            searchResultsEl.hidden = false;

            searchResultsEl.querySelectorAll('[data-search-result-idx]').forEach((btn) => {
              btn.addEventListener('click', () => {
                const idx = Number(btn.getAttribute('data-search-result-idx'));
                const picked = items[idx];
                if (!picked) return;
                const lat = Number(picked.lat);
                const lng = Number(picked.lon);
                const fullAddr = String(picked.display_name || '').trim();
                const shortName =
                  (picked.name && String(picked.name).trim()) ||
                  fullAddr.split(',')[0].trim();

                if (nameInput && !String(nameInput.value || '').trim() && shortName) {
                  nameInput.value = shortName.slice(0, 120);
                }
                setPoint(lat, lng, { pan: true, zoom: 16, address: fullAddr });
                searchResultsEl.hidden = true;
                if (searchStatus) {
                  searchStatus.textContent = 'เลือกพิกัดจากผลการค้นหาแล้ว (สามารถลากหมุดเพื่อปรับละเอียดได้)';
                }
              });
            });
          }
        } catch {
          if (destroyed) return;
          if (searchStatus) {
            searchStatus.textContent = 'ไม่สามารถเชื่อมต่อบริการค้นหาได้ชั่วคราว กรุณาแตะปักหมุดบนแผนที่แทน';
          }
        } finally {
          if (!destroyed && searchBtn) {
            searchBtn.disabled = false;
          }
        }
      }

      searchBtn?.addEventListener('click', runPlaceSearch);
      searchInput?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          runPlaceSearch();
        }
      });

      // Delete existing pin
      deleteBtn?.addEventListener('click', async () => {
        if (busy || typeof onDelete !== 'function') return;
        const targetName = String(initialName || nameInput?.value || '').trim();
        busy = true;
        deleteBtn.disabled = true;
        if (saveBtn) saveBtn.disabled = true;
        try {
          await onDelete(targetName);
          closeModal();
        } catch (err) {
          busy = false;
          deleteBtn.disabled = false;
          updateReadout();
          showToast(err?.message || 'ไม่สามารถลบหมุดได้', 'error');
        }
      });

      // Save pin
      panel.querySelector('#location-pin-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (busy) return;
        const cleanName = String(nameInput?.value || '').trim();
        if (!cleanName) {
          showToast('กรุณากรอกชื่อสถานที่ก่อนบันทึกหมุด', 'error');
          nameInput?.focus();
          return;
        }
        if (!isValidCoordPair(selectedLat, selectedLng)) {
          showToast('กรุณาเลือกพิกัดบนแผนที่ หรือกดปุ่ม GPS / ค้นหาสถานที่ก่อนบันทึก', 'error');
          return;
        }

        busy = true;
        if (saveBtn) saveBtn.disabled = true;
        if (deleteBtn) deleteBtn.disabled = true;

        try {
          if (typeof onSave === 'function') {
            await onSave({
              name: cleanName.slice(0, 120),
              latitude: selectedLat,
              longitude: selectedLng,
              address: selectedAddress || null,
              savePin: reuseCheckbox ? Boolean(reuseCheckbox.checked) : true,
            });
          }
          closeModal();
        } catch (err) {
          busy = false;
          if (deleteBtn) deleteBtn.disabled = false;
          updateReadout();
          showToast(err?.message || 'ไม่สามารถบันทึกหมุดได้', 'error');
        }
      });

      return () => {
        destroyed = true;
        if (invalidateTimer !== null) {
          window.clearTimeout(invalidateTimer);
          invalidateTimer = null;
        }
        if (miniMap) {
          miniMap.remove();
          miniMap = null;
        }
        tileLayer = null;
        marker = null;
      };
    },
  });
}

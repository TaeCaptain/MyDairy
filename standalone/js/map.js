/**
 * MyGym Diary Standalone v2.2 — Interactive Workout Locations Map & Pin Picker (Leaflet)
 * - Vendored Leaflet (no CDN dependency for JS/CSS)
 * - Base layers: Clean Light (CartoDB Positron) <-> OSM มาตรฐาน (OpenStreetMap), persisted in UI prefs
 * - Strict XSS-safe popups (escapeHtml on every user-supplied field)
 * - Graceful offline fallback list when !navigator.onLine
 * - 3-method Pin Picker Modal: Current GPS, Manual Nominatim Search, Tap-on-Map
 */

import { CATEGORIES, CATEGORY_MAP, PREFS_STORAGE_KEY } from './constants.js';
import {
  closeModal,
  escapeHtml,
  formatNumber,
  formatThaiDate,
  openModal,
  showToast,
} from './utils.js';

const MAP_DEFAULT_CENTER = [13.7563, 100.5018]; // Bangkok
const MAP_DEFAULT_ZOOM = 12;
const NOMINATIM_SEARCH_URL = 'https://nominatim.openstreetmap.org/search';

const MAP_BASE_LAYERS = {
  clean_light: {
    key: 'clean_light',
    label: 'Clean Light',
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    options: {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap contributors',
    },
  },
  osm: {
    key: 'osm',
    label: 'OSM มาตรฐาน',
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    options: {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap contributors',
    },
  },
};

function loadMapStylePref() {
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_STORAGE_KEY) || '{}');
    if (raw && (raw.mapBaseStyle === 'clean_light' || raw.mapBaseStyle === 'osm')) {
      return raw.mapBaseStyle;
    }
  } catch {
    // Ignore storage read errors
  }
  return 'clean_light';
}

function saveMapStylePref(styleKey) {
  const safeKey = styleKey === 'osm' ? 'osm' : 'clean_light';
  try {
    const current = JSON.parse(localStorage.getItem(PREFS_STORAGE_KEY) || '{}');
    localStorage.setItem(
      PREFS_STORAGE_KEY,
      JSON.stringify({ ...current, mapBaseStyle: safeKey })
    );
  } catch {
    // Ignore storage write errors
  }
  return safeKey;
}

function createMapTileLayer(LRef, styleKey) {
  const cfg = MAP_BASE_LAYERS[styleKey] || MAP_BASE_LAYERS.clean_light;
  return LRef.tileLayer(cfg.url, cfg.options);
}

function formatCoordPair(lat, lng) {
  if (typeof lat !== 'number' || !Number.isFinite(lat) || typeof lng !== 'number' || !Number.isFinite(lng)) {
    return '';
  }
  return `${lat.toFixed(6)}, ${lng.toFixed(6)}`;
}

function buildAppleMapsUrl(lat, lng, label) {
  const latStr = Number(lat).toFixed(6);
  const lngStr = Number(lng).toFixed(6);
  const q = encodeURIComponent(String(label || 'Workout Location'));
  return `https://maps.apple.com/?ll=${latStr},${lngStr}&q=${q}`;
}

function buildGoogleMapsUrl(lat, lng) {
  const latStr = Number(lat).toFixed(6);
  const lngStr = Number(lng).toFixed(6);
  return `https://www.google.com/maps/search/?api=1&query=${latStr},${lngStr}`;
}

function getMarkerVariant(loc) {
  const total = Number(loc.total_visits || 0);
  const gym = Number(loc.gym_visits || 0);
  const nonGym = Number(loc.non_gym_visits || 0);
  if (total <= 0) return 'saved';
  if (gym > 0 && nonGym > 0) return 'mixed';
  if (gym > 0) return 'gym';
  return 'non_gym';
}

function getMarkerSize(totalVisits) {
  const visits = Number(totalVisits || 0);
  if (visits >= 50) return 44;
  if (visits >= 15) return 40;
  if (visits >= 5) return 36;
  return 32;
}

function createWorkoutMarkerIcon(LRef, loc) {
  const variant = getMarkerVariant(loc);
  const size = getMarkerSize(loc.total_visits);
  const visits = Number(loc.total_visits || 0);
  const label = visits > 0 ? (visits > 999 ? '999+' : String(visits)) : '📍';
  const variantClass =
    variant === 'gym'
      ? 'map-pin-gym'
      : variant === 'non_gym'
        ? 'map-pin-non-gym'
        : variant === 'mixed'
          ? 'map-pin-mixed'
          : 'map-pin-saved';

  return LRef.divIcon({
    className: 'map-pin-icon-wrapper',
    html: `<div class="map-pin-marker ${variantClass}" style="width:${size}px;height:${size}px;"><span>${escapeHtml(label)}</span></div>`,
    iconSize: [size, size],
    iconAnchor: [Math.round(size / 2), Math.round(size / 2)],
    popupAnchor: [0, -Math.round(size / 2) - 4],
  });
}

function createPickerPinIcon(LRef) {
  return LRef.divIcon({
    className: 'map-pin-icon-wrapper',
    html: '<div class="map-picker-marker"><span>📍</span></div>',
    iconSize: [36, 36],
    iconAnchor: [18, 18],
  });
}

function buildLocationPopupHtml(loc) {
  const safeName = escapeHtml(loc.name || 'สถานที่ออกกำลังกาย');
  const safeAddress = loc.address ? escapeHtml(loc.address) : '';
  const total = Number(loc.total_visits || 0);
  const gym = Number(loc.gym_visits || 0);
  const nonGym = Number(loc.non_gym_visits || 0);
  const topCatObj = loc.top_category ? CATEGORY_MAP[loc.top_category] : null;
  const safeTopCat = topCatObj ? escapeHtml(topCatObj.label) : '';
  const safeMembers = Array.isArray(loc.membership_names) && loc.membership_names.length > 0
    ? loc.membership_names.map((m) => escapeHtml(m)).join(', ')
    : '';
  const safeLastVisit = loc.last_visit_date
    ? escapeHtml(formatThaiDate(loc.last_visit_date, { includeWeekday: false }))
    : '';

  const appleUrl = escapeHtml(buildAppleMapsUrl(loc.latitude, loc.longitude, loc.name));
  const googleUrl = escapeHtml(buildGoogleMapsUrl(loc.latitude, loc.longitude));
  const coordsText = escapeHtml(formatCoordPair(loc.latitude, loc.longitude));

  return `
    <div class="map-popup-content">
      <div class="map-popup-title">${safeName}</div>
      ${safeAddress ? `<div class="map-popup-address">${safeAddress}</div>` : ''}
      <div class="map-popup-stats tabular-nums">
        ${
          total > 0
            ? `<strong>${escapeHtml(formatNumber(total))} ครั้ง</strong> • ในยิม ${escapeHtml(formatNumber(gym))} • นอกยิม ${escapeHtml(formatNumber(nonGym))}`
            : 'หมุดที่บันทึกไว้ (ยังไม่เคยเช็กอิน)'
        }
      </div>
      ${
        safeTopCat || safeMembers || safeLastVisit
          ? `
        <div class="map-popup-meta">
          ${safeTopCat ? `<div>ประเภทหลัก: <strong>${safeTopCat}</strong></div>` : ''}
          ${safeMembers ? `<div>สมาชิกยิม: ${safeMembers}</div>` : ''}
          ${safeLastVisit ? `<div>ล่าสุด: ${safeLastVisit}</div>` : ''}
        </div>
      `
          : ''
      }
      <div class="map-popup-coords tabular-nums">${coordsText}</div>
      <div class="map-popup-actions">
        <a href="${appleUrl}" target="_blank" rel="noopener noreferrer" class="map-nav-link">Apple Maps</a>
        <a href="${googleUrl}" target="_blank" rel="noopener noreferrer" class="map-nav-link">Google Maps</a>
        <button type="button" class="btn btn-secondary btn-sm map-popup-edit-btn" data-map-edit-pin="${escapeHtml(loc.key)}">แก้ไขหมุด</button>
      </div>
    </div>
  `;
}

function filterMapLocations(locations, { venue, category, memberId }) {
  return (locations || []).filter((loc) => {
    const visits = Number(loc.total_visits || 0);
    const gym = Number(loc.gym_visits || 0);
    const nonGym = Number(loc.non_gym_visits || 0);

    if (venue === 'gym' && gym <= 0) return false;
    if (venue === 'non_gym' && nonGym <= 0) return false;

    if (category && category !== 'all') {
      const catCounts = loc.categories || {};
      if (!catCounts[category] || Number(catCounts[category]) <= 0) return false;
    }

    if (memberId && memberId !== 'all') {
      const memberIds = Array.isArray(loc.membership_ids) ? loc.membership_ids : [];
      if (!memberIds.includes(memberId)) return false;
    }

    // When all filters are 'all', include 0-visit saved pins too
    if (venue === 'all' && (!category || category === 'all') && (!memberId || memberId === 'all')) {
      return visits >= 0;
    }
    return true;
  });
}

/**
 * Mount the interactive Workout Locations Map inside Stats view.
 * Returns { destroy(), invalidateSize() }.
 */
export function mountStatsWorkoutMap(containerEl, options = {}) {
  if (!containerEl) {
    return { destroy() {}, invalidateSize() {} };
  }

  const mapLocations = Array.isArray(options.mapLocations) ? options.mapLocations : [];
  const memberships = Array.isArray(options.memberships) ? options.memberships : [];
  const onEditPin = typeof options.onEditPin === 'function' ? options.onEditPin : null;

  const mapState = {
    baseStyle: loadMapStylePref(),
    venue: options.initialVenueFilter || 'all',
    category: options.initialCategoryFilter || 'all',
    memberId: options.initialMemberFilter || 'all',
  };

  let leafletMap = null;
  let activeTileLayer = null;
  let markerLayer = null;
  let destroyed = false;
  let resizeTimer = null;

  function teardownLeaflet() {
    if (resizeTimer) {
      clearTimeout(resizeTimer);
      resizeTimer = null;
    }
    if (leafletMap) {
      try {
        leafletMap.remove();
      } catch {
        // Ignore teardown errors
      }
      leafletMap = null;
      activeTileLayer = null;
      markerLayer = null;
    }
  }

  function isMapRuntimeReady() {
    const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
    const hasLeaflet = typeof window !== 'undefined' && Boolean(window.L && typeof window.L.map === 'function');
    return isOnline && hasLeaflet;
  }

  function renderOfflineFallback(hostEl, filtered) {
    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    const noticeText = isOffline
      ? 'คุณกำลังใช้งานแบบออฟไลน์ — แสดงรายการพิกัดสถานที่ออกกำลังกายแทนแผนที่ (เมื่อเชื่อมต่อเน็ตจะโหลดแผนที่อัตโนมัติ)'
      : 'แผนที่ไม่พร้อมใช้งานในขณะนี้ — แสดงรายการพิกัดสถานที่ออกกำลังกายแทน';

    hostEl.innerHTML = `
      <div class="map-offline-box">
        <div class="map-offline-banner" role="status">
          <span>📡 ${escapeHtml(noticeText)}</span>
        </div>
        ${
          filtered.length === 0
            ? `<div class="empty-state" style="padding: var(--space-5) var(--space-3);">
                <p class="empty-state-title">ยังไม่มีสถานที่ที่ปักหมุดตามตัวกรองนี้</p>
                <p class="empty-state-desc">กดปุ่ม "+ ปักหมุดสถานที่" หรือแตะ 📍 ที่สาขาและสถานที่ด้านล่างเพื่อเพิ่มพิกัด</p>
              </div>`
            : `<div class="map-fallback-list">
                ${filtered
                  .map((loc) => {
                    const variant = getMarkerVariant(loc);
                    const total = Number(loc.total_visits || 0);
                    const appleUrl = escapeHtml(buildAppleMapsUrl(loc.latitude, loc.longitude, loc.name));
                    const googleUrl = escapeHtml(buildGoogleMapsUrl(loc.latitude, loc.longitude));
                    return `
                      <div class="map-fallback-item">
                        <div class="map-fallback-main">
                          <div class="row-inline" style="gap: 8px;">
                            <span class="map-pin-badge map-pin-${escapeHtml(variant === 'non_gym' ? 'non-gym' : variant)} tabular-nums">
                              ${total > 0 ? escapeHtml(formatNumber(total)) : '📍'}
                            </span>
                            <strong class="text-sm">${escapeHtml(loc.name)}</strong>
                          </div>
                          ${loc.address ? `<div class="text-xs text-muted">${escapeHtml(loc.address)}</div>` : ''}
                          <div class="text-xs text-secondary tabular-nums">
                            ${
                              total > 0
                                ? `รวม ${escapeHtml(formatNumber(total))} ครั้ง (ยิม ${escapeHtml(formatNumber(loc.gym_visits))} • นอกยิม ${escapeHtml(formatNumber(loc.non_gym_visits))})`
                                : 'หมุดที่บันทึกไว้ (0 ครั้ง)'
                            }
                            • ${escapeHtml(formatCoordPair(loc.latitude, loc.longitude))}
                          </div>
                        </div>
                        <div class="map-fallback-actions">
                          <a href="${appleUrl}" target="_blank" rel="noopener noreferrer" class="map-nav-link">Apple Maps</a>
                          <a href="${googleUrl}" target="_blank" rel="noopener noreferrer" class="map-nav-link">Google Maps</a>
                          <button type="button" class="btn btn-secondary btn-sm" data-fallback-edit-key="${escapeHtml(loc.key)}">แก้ไขหมุด</button>
                        </div>
                      </div>
                    `;
                  })
                  .join('')}
              </div>`
        }
      </div>
    `;

    hostEl.querySelectorAll('[data-fallback-edit-key]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-fallback-edit-key');
        const loc = filtered.find((item) => item.key === key);
        if (loc && onEditPin) onEditPin(loc);
      });
    });
  }

  function syncMarkers() {
    const filtered = filterMapLocations(mapLocations, mapState);
    const countBadge = containerEl.querySelector('[data-map-filtered-count]');
    if (countBadge) {
      countBadge.textContent = `แสดง ${formatNumber(filtered.length)} จาก ${formatNumber(mapLocations.length)} แห่ง`;
    }

    const canvasHost = containerEl.querySelector('[data-map-canvas-host]');
    if (!canvasHost) return;

    if (!isMapRuntimeReady()) {
      teardownLeaflet();
      renderOfflineFallback(canvasHost, filtered);
      return;
    }

    const LRef = window.L;

    if (!leafletMap) {
      canvasHost.innerHTML = `<div class="workout-map-canvas ${mapState.baseStyle !== 'osm' ? 'map-style-clean' : ''}" data-leaflet-canvas="true"></div>`;
      const mapEl = canvasHost.querySelector('[data-leaflet-canvas]');
      if (!mapEl) return;

      leafletMap = LRef.map(mapEl, {
        center: MAP_DEFAULT_CENTER,
        zoom: MAP_DEFAULT_ZOOM,
        zoomControl: false,
        scrollWheelZoom: false,
      });
      LRef.control.zoom({ position: 'bottomright' }).addTo(leafletMap);

      activeTileLayer = createMapTileLayer(LRef, mapState.baseStyle).addTo(leafletMap);
      markerLayer = LRef.layerGroup().addTo(leafletMap);

      resizeTimer = setTimeout(() => {
        if (!destroyed && leafletMap) {
          leafletMap.invalidateSize();
        }
      }, 80);
    }

    if (markerLayer) {
      markerLayer.clearLayers();
    }

    const emptyOverlay = containerEl.querySelector('[data-map-empty-hint]');
    if (emptyOverlay) {
      emptyOverlay.style.display = filtered.length === 0 ? '' : 'none';
    }

    if (filtered.length === 0) {
      leafletMap.setView(MAP_DEFAULT_CENTER, MAP_DEFAULT_ZOOM);
      return;
    }

    const bounds = [];
    for (const loc of filtered) {
      if (
        typeof loc.latitude !== 'number' ||
        !Number.isFinite(loc.latitude) ||
        typeof loc.longitude !== 'number' ||
        !Number.isFinite(loc.longitude)
      ) {
        continue;
      }

      const marker = LRef.marker([loc.latitude, loc.longitude], {
        icon: createWorkoutMarkerIcon(LRef, loc),
        title: loc.name || '',
      });

      marker.bindPopup(buildLocationPopupHtml(loc), {
        maxWidth: 270,
        minWidth: 210,
      });

      marker.on('popupopen', (evt) => {
        const popupEl = evt.popup?.getElement?.();
        const editBtn = popupEl?.querySelector('[data-map-edit-pin]');
        if (editBtn && onEditPin) {
          editBtn.addEventListener(
            'click',
            () => {
              leafletMap?.closePopup();
              onEditPin(loc);
            },
            { once: true }
          );
        }
      });

      marker.addTo(markerLayer);
      bounds.push([loc.latitude, loc.longitude]);
    }

    if (bounds.length === 1) {
      leafletMap.setView(bounds[0], 14);
    } else if (bounds.length > 1) {
      leafletMap.fitBounds(bounds, { padding: [36, 36], maxZoom: 15 });
    }
  }

  function renderShell() {
    containerEl.innerHTML = `
      <div class="map-toolbar">
        <div class="pill-group" role="group" aria-label="กรองสถานที่บนแผนที่ตามประเภทสถานที่">
          <button type="button" class="filter-pill ${mapState.venue === 'all' ? 'is-active' : ''}" data-map-venue="all">ทั้งหมด</button>
          <button type="button" class="filter-pill ${mapState.venue === 'gym' ? 'is-active' : ''}" data-map-venue="gym">ในยิม</button>
          <button type="button" class="filter-pill ${mapState.venue === 'non_gym' ? 'is-active' : ''}" data-map-venue="non_gym">นอกยิม</button>
        </div>

        <div class="map-style-toggle" role="radiogroup" aria-label="สลับรูปแบบแผนที่">
          <button
            type="button"
            role="radio"
            aria-checked="${mapState.baseStyle === 'clean_light'}"
            class="map-style-btn ${mapState.baseStyle === 'clean_light' ? 'is-active' : ''}"
            data-map-style="clean_light"
          >Clean Light</button>
          <button
            type="button"
            role="radio"
            aria-checked="${mapState.baseStyle === 'osm'}"
            class="map-style-btn ${mapState.baseStyle === 'osm' ? 'is-active' : ''}"
            data-map-style="osm"
          >OSM มาตรฐาน</button>
        </div>
      </div>

      <div class="map-filters-row">
        <div class="field map-filter-field">
          <label class="sr-only" for="map-filter-category">กรองตามประเภทกีฬา</label>
          <select id="map-filter-category" class="select map-filter-select">
            <option value="all" ${mapState.category === 'all' ? 'selected' : ''}>ทุกประเภทกีฬา (7 ประเภท)</option>
            ${CATEGORIES.map(
              (cat) => `
              <option value="${escapeHtml(cat.key)}" ${mapState.category === cat.key ? 'selected' : ''}>
                ${escapeHtml(cat.label)}
              </option>
            `
            ).join('')}
          </select>
        </div>

        ${
          memberships.length > 0
            ? `
          <div class="field map-filter-field">
            <label class="sr-only" for="map-filter-member">กรองตามสมาชิกยิม</label>
            <select id="map-filter-member" class="select map-filter-select">
              <option value="all" ${mapState.memberId === 'all' ? 'selected' : ''}>ทุกสมาชิกยิม</option>
              ${memberships
                .map(
                  (m) => `
                <option value="${escapeHtml(m.id)}" ${mapState.memberId === m.id ? 'selected' : ''}>
                  ${escapeHtml(m.name)}${m.is_active ? '' : ' (เก็บถาวร)'}
                </option>
              `
                )
                .join('')}
            </select>
          </div>
        `
            : ''
        }

        <span class="text-xs text-muted tabular-nums map-count-caption" data-map-filtered-count></span>
      </div>

      <div class="workout-map-stage">
        <div data-map-canvas-host></div>
        <div class="map-empty-hint" data-map-empty-hint style="display: none;">
          ยังไม่มีสถานที่ปักหมุดที่ตรงกับตัวกรอง — กด "+ ปักหมุดสถานที่" หรือเลือกจากสถานที่ด้านล่าง
        </div>
      </div>

      <div class="map-legend-row" aria-label="คำอธิบายสัญลักษณ์หมุดบนแผนที่">
        <span class="map-legend-item"><span class="map-legend-dot is-gym"></span>ในยิม</span>
        <span class="map-legend-item"><span class="map-legend-dot is-non-gym"></span>นอกยิม</span>
        <span class="map-legend-item"><span class="map-legend-dot is-mixed"></span>ผสม</span>
        <span class="map-legend-item"><span class="map-legend-dot is-saved"></span>ปักหมุดไว้ (0 ครั้ง)</span>
      </div>
    `;

    // Bind Venue Filters
    containerEl.querySelectorAll('[data-map-venue]').forEach((btn) => {
      btn.addEventListener('click', () => {
        mapState.venue = btn.getAttribute('data-map-venue') || 'all';
        containerEl.querySelectorAll('[data-map-venue]').forEach((b) => {
          b.classList.toggle('is-active', b.getAttribute('data-map-venue') === mapState.venue);
        });
        syncMarkers();
      });
    });

    // Bind Base Layer Switcher
    containerEl.querySelectorAll('[data-map-style]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextStyle = btn.getAttribute('data-map-style') === 'osm' ? 'osm' : 'clean_light';
        if (nextStyle === mapState.baseStyle) return;
        mapState.baseStyle = saveMapStylePref(nextStyle);
        containerEl.querySelectorAll('[data-map-style]').forEach((b) => {
          const active = b.getAttribute('data-map-style') === mapState.baseStyle;
          b.classList.toggle('is-active', active);
          b.setAttribute('aria-checked', String(active));
        });
        const mapEl = containerEl.querySelector('[data-leaflet-canvas]');
        if (mapEl) {
          mapEl.classList.toggle('map-style-clean', mapState.baseStyle !== 'osm');
        }
      });
    });

    // Bind Category Filter
    containerEl.querySelector('#map-filter-category')?.addEventListener('change', (e) => {
      mapState.category = e.target.value || 'all';
      syncMarkers();
    });

    // Bind Member Filter
    containerEl.querySelector('#map-filter-member')?.addEventListener('change', (e) => {
      mapState.memberId = e.target.value || 'all';
      syncMarkers();
    });

    syncMarkers();
  }

  const handleNetworkChange = () => {
    if (destroyed) return;
    teardownLeaflet();
    syncMarkers();
  };

  window.addEventListener('online', handleNetworkChange);
  window.addEventListener('offline', handleNetworkChange);

  renderShell();

  return {
    invalidateSize() {
      if (!destroyed && leafletMap) {
        leafletMap.invalidateSize();
      }
    },
    destroy() {
      destroyed = true;
      window.removeEventListener('online', handleNetworkChange);
      window.removeEventListener('offline', handleNetworkChange);
      teardownLeaflet();
    },
  };
}

/**
 * Open the 3-method Location Pin Picker Modal:
 * 1. Current GPS (navigator.geolocation)
 * 2. Manual Nominatim Search (explicit button/Enter)
 * 3. Tap / Drag on interactive mini Leaflet map (Clean Light / OSM toggle)
 */
export function openLocationPinModal(options = {}) {
  const initialName = typeof options.initialName === 'string' ? options.initialName.trim() : '';
  const hasInitialCoords =
    typeof options.initialLat === 'number' &&
    Number.isFinite(options.initialLat) &&
    typeof options.initialLng === 'number' &&
    Number.isFinite(options.initialLng);

  const modalState = {
    name: initialName,
    address: typeof options.initialAddress === 'string' ? options.initialAddress.trim() : '',
    latitude: hasInitialCoords ? options.initialLat : null,
    longitude: hasInitialCoords ? options.initialLng : null,
    baseStyle: loadMapStylePref(),
    saveToPins: options.defaultSaveToPins !== undefined ? Boolean(options.defaultSaveToPins) : true,
    searching: false,
    locating: false,
  };

  const isExistingPin = Boolean(options.isExistingPin);
  const showSavePinCheckbox = Boolean(options.showSavePinCheckbox);
  const nameRequired = options.nameRequired !== false;
  const onSave = typeof options.onSave === 'function' ? options.onSave : null;
  const onDelete = typeof options.onDelete === 'function' ? options.onDelete : null;

  let miniMap = null;
  let miniTileLayer = null;
  let miniMarker = null;
  let openTimer = null;

  function cleanupMiniMap() {
    if (openTimer) {
      clearTimeout(openTimer);
      openTimer = null;
    }
    if (miniMap) {
      try {
        miniMap.remove();
      } catch {
        // Ignore teardown errors
      }
      miniMap = null;
      miniTileLayer = null;
      miniMarker = null;
    }
  }

  const title =
    options.title ||
    (isExistingPin
      ? `แก้ไขหมุดสถานที่${initialName ? ` — ${initialName}` : ''}`
      : 'ปักหมุดสถานที่ออกกำลังกาย');

  openModal({
    title,
    onClose: cleanupMiniMap,
    bodyHtml: `
      <form id="location-pin-form" class="form-stack">
        <div class="field">
          <label class="field-label" for="pin-name-input">
            ชื่อสถานที่${nameRequired ? '' : ' (ไม่บังคับหากติดพิกัด GPS เฉพาะครั้งนี้)'}
          </label>
          <input
            id="pin-name-input"
            name="name"
            type="text"
            maxlength="120"
            ${nameRequired ? 'required' : ''}
            class="input"
            placeholder="เช่น Fitness First พระราม 9, สวนลุมพินี"
            value="${escapeHtml(modalState.name)}"
          />
        </div>

        <!-- Method 1 & 2: GPS Button + Manual Nominatim Search -->
        <div class="pin-methods-box">
          <div class="pin-gps-row">
            <button type="button" class="btn btn-teal-outline btn-sm" id="pin-btn-gps">
              <span>📍 ใช้ตำแหน่ง GPS ปัจจุบัน</span>
            </button>
            <div class="map-style-toggle map-style-toggle-sm" role="radiogroup" aria-label="สลับรูปแบบแผนที่ปักหมุด">
              <button
                type="button"
                role="radio"
                aria-checked="${modalState.baseStyle === 'clean_light'}"
                class="map-style-btn ${modalState.baseStyle === 'clean_light' ? 'is-active' : ''}"
                data-pin-map-style="clean_light"
              >Clean Light</button>
              <button
                type="button"
                role="radio"
                aria-checked="${modalState.baseStyle === 'osm'}"
                class="map-style-btn ${modalState.baseStyle === 'osm' ? 'is-active' : ''}"
                data-pin-map-style="osm"
              >OSM</button>
            </div>
          </div>

          <div class="inline-add-row">
            <label for="pin-search-input" class="sr-only">ค้นหาชื่อสถานที่บนแผนที่</label>
            <input
              id="pin-search-input"
              type="text"
              maxlength="120"
              class="input"
              placeholder="🔍 ค้นหาชื่อสถานที่ เช่น สวนเบญจกิติ, เซ็นทรัลพระราม 9..."
              value="${escapeHtml(modalState.name)}"
            />
            <button type="button" class="btn btn-secondary btn-sm" id="pin-btn-search">ค้นหา</button>
          </div>
          <div id="pin-search-status" class="text-xs text-muted" role="status" aria-live="polite"></div>
          <div id="pin-search-results" class="pin-search-results"></div>
        </div>

        <!-- Method 3: Interactive Mini Map (Tap or Drag Pin) -->
        <div class="field">
          <div class="row-between">
            <span class="field-label">👆 แตะบนแผนที่เพื่อปักหมุด (หรือลากหมุดเพื่อปรับตำแหน่ง)</span>
          </div>
          <div id="pin-mini-map-host" class="pin-mini-map-host">
            <div id="pin-mini-map" class="pin-modal-map"></div>
          </div>
          <div class="pin-coords-readout tabular-nums" id="pin-coords-readout" role="status">
            ${
              hasInitialCoords
                ? `พิกัดที่เลือก: <strong>${escapeHtml(formatCoordPair(modalState.latitude, modalState.longitude))}</strong>`
                : 'ยังไม่ได้เลือกพิกัด — แตะบนแผนที่ กด GPS หรือค้นหาสถานที่ด้านบน'
            }
          </div>
        </div>

        <div class="field">
          <label class="field-label" for="pin-address-input">ที่อยู่ / รายละเอียดตำแหน่ง (ไม่บังคับ)</label>
          <input
            id="pin-address-input"
            name="address"
            type="text"
            maxlength="240"
            class="input"
            placeholder="เช่น ถนนพระราม 9 กรุงเทพฯ"
            value="${escapeHtml(modalState.address)}"
          />
        </div>

        ${
          showSavePinCheckbox
            ? `
          <label class="pin-save-checkbox-row">
            <input type="checkbox" id="pin-save-to-pins" ${modalState.saveToPins ? 'checked' : ''} />
            <span class="text-xs text-secondary">บันทึกหมุดสถานที่นี้เก็บไว้ในแผนที่ด้วย (ใช้ซ้ำได้และดึงประวัติเดิมชื่อเดียวกันขึ้นแผนที่)</span>
          </label>
        `
            : ''
        }

        <div class="modal-footer pin-modal-footer">
          ${
            isExistingPin && onDelete
              ? `<button type="button" class="btn btn-danger-outline btn-sm" id="pin-btn-delete">ลบหมุด</button>`
              : '<span></span>'
          }
          <div class="row-inline">
            <button type="button" class="btn btn-secondary" data-modal-cancel>ยกเลิก</button>
            <button type="submit" class="btn btn-primary" id="pin-btn-save">บันทึกหมุด</button>
          </div>
        </div>
      </form>
    `,
    onMount(panel) {
      if (!panel) return;

      const nameInput = panel.querySelector('#pin-name-input');
      const addressInput = panel.querySelector('#pin-address-input');
      const searchInput = panel.querySelector('#pin-search-input');
      const searchBtn = panel.querySelector('#pin-btn-search');
      const searchStatus = panel.querySelector('#pin-search-status');
      const searchResults = panel.querySelector('#pin-search-results');
      const gpsBtn = panel.querySelector('#pin-btn-gps');
      const coordsReadout = panel.querySelector('#pin-coords-readout');
      const miniMapHost = panel.querySelector('#pin-mini-map-host');
      const saveToPinsCheckbox = panel.querySelector('#pin-save-to-pins');

      panel.querySelector('[data-modal-cancel]')?.addEventListener('click', closeModal);

      function updateCoordsReadout() {
        if (!coordsReadout) return;
        if (
          typeof modalState.latitude === 'number' &&
          Number.isFinite(modalState.latitude) &&
          typeof modalState.longitude === 'number' &&
          Number.isFinite(modalState.longitude)
        ) {
          coordsReadout.innerHTML = `พิกัดที่เลือก: <strong>${escapeHtml(formatCoordPair(modalState.latitude, modalState.longitude))}</strong>`;
          coordsReadout.classList.add('has-coords');
        } else {
          coordsReadout.textContent = 'ยังไม่ได้เลือกพิกัด — แตะบนแผนที่ กด GPS หรือค้นหาสถานที่ด้านบน';
          coordsReadout.classList.remove('has-coords');
        }
      }

      function setSelectedPosition(lat, lng, { panZoom = null } = {}) {
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
        modalState.latitude = Number(lat.toFixed(6));
        modalState.longitude = Number(lng.toFixed(6));
        updateCoordsReadout();

        const LRef = window.L;
        if (miniMap && LRef) {
          if (!miniMarker) {
            miniMarker = LRef.marker([modalState.latitude, modalState.longitude], {
              draggable: true,
              icon: createPickerPinIcon(LRef),
            }).addTo(miniMap);
            miniMarker.on('dragend', () => {
              const pos = miniMarker.getLatLng();
              modalState.latitude = Number(pos.lat.toFixed(6));
              modalState.longitude = Number(pos.lng.toFixed(6));
              updateCoordsReadout();
            });
          } else {
            miniMarker.setLatLng([modalState.latitude, modalState.longitude]);
          }
          if (panZoom !== null) {
            miniMap.setView([modalState.latitude, modalState.longitude], panZoom);
          } else {
            miniMap.panTo([modalState.latitude, modalState.longitude]);
          }
        }
      }

      // Initialize mini Leaflet map (or offline manual note)
      const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
      const LRef = typeof window !== 'undefined' ? window.L : null;

      if (isOnline && LRef && typeof LRef.map === 'function') {
        const mapEl = panel.querySelector('#pin-mini-map');
        if (mapEl) {
          const center = hasInitialCoords
            ? [modalState.latitude, modalState.longitude]
            : MAP_DEFAULT_CENTER;
          const zoom = hasInitialCoords ? 15 : MAP_DEFAULT_ZOOM;

          mapEl.classList.toggle('map-style-clean', modalState.baseStyle !== 'osm');
          miniMap = LRef.map(mapEl, {
            center,
            zoom,
            zoomControl: false,
          });
          LRef.control.zoom({ position: 'bottomright' }).addTo(miniMap);
          miniTileLayer = createMapTileLayer(LRef, modalState.baseStyle).addTo(miniMap);

          if (hasInitialCoords) {
            setSelectedPosition(modalState.latitude, modalState.longitude);
          }

          miniMap.on('click', (evt) => {
            if (evt?.latlng) {
              setSelectedPosition(evt.latlng.lat, evt.latlng.lng);
            }
          });

          requestAnimationFrame(() => {
            if (miniMap) miniMap.invalidateSize();
          });
          openTimer = setTimeout(() => {
            if (miniMap) miniMap.invalidateSize();
          }, 160);
        }
      } else if (miniMapHost) {
        miniMapHost.innerHTML = `
          <div class="map-offline-banner" role="status">
            <span>📡 ออฟไลน์: ไม่สามารถโหลดภาพแผนที่ได้ แต่ยังกดปุ่ม 📍 GPS เพื่อดึงพิกัดปัจจุบันได้ทันที</span>
          </div>
        `;
      }

      // Mini-map style toggle
      panel.querySelectorAll('[data-pin-map-style]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const nextStyle = btn.getAttribute('data-pin-map-style') === 'osm' ? 'osm' : 'clean_light';
          if (nextStyle === modalState.baseStyle) return;
          modalState.baseStyle = saveMapStylePref(nextStyle);
          panel.querySelectorAll('[data-pin-map-style]').forEach((b) => {
            const active = b.getAttribute('data-pin-map-style') === modalState.baseStyle;
            b.classList.toggle('is-active', active);
            b.setAttribute('aria-checked', String(active));
          });
          const miniEl = panel.querySelector('#pin-mini-map');
          if (miniEl) {
            miniEl.classList.toggle('map-style-clean', modalState.baseStyle !== 'osm');
          }
        });
      });

      // Method 1: GPS Geolocation
      gpsBtn?.addEventListener('click', () => {
        if (modalState.locating) return;
        if (typeof navigator === 'undefined' || !navigator.geolocation) {
          showToast('อุปกรณ์หรือเบราว์เซอร์นี้ไม่รองรับการดึงพิกัด GPS', 'error');
          return;
        }
        modalState.locating = true;
        gpsBtn.disabled = true;
        gpsBtn.textContent = '⏳ กำลังหาตำแหน่ง GPS...';

        navigator.geolocation.getCurrentPosition(
          (pos) => {
            modalState.locating = false;
            gpsBtn.disabled = false;
            gpsBtn.textContent = '📍 ใช้ตำแหน่ง GPS ปัจจุบัน';
            const lat = pos?.coords?.latitude;
            const lng = pos?.coords?.longitude;
            if (Number.isFinite(lat) && Number.isFinite(lng)) {
              setSelectedPosition(lat, lng, { panZoom: 16 });
              showToast('ดึงพิกัด GPS ปัจจุบันเรียบร้อยแล้ว', 'success');
            } else {
              showToast('ไม่สามารถอ่านพิกัดจาก GPS ได้', 'error');
            }
          },
          (err) => {
            modalState.locating = false;
            gpsBtn.disabled = false;
            gpsBtn.textContent = '📍 ใช้ตำแหน่ง GPS ปัจจุบัน';
            let msg = 'ไม่สามารถดึงตำแหน่ง GPS ได้';
            if (err && err.code === 1) {
              msg = 'ไม่ได้รับอนุญาตให้เข้าถึงตำแหน่ง กรุณาเปิดสิทธิ์ Location หรือแตะบนแผนที่แทน';
            } else if (err && err.code === 2) {
              msg = 'ไม่พบสัญญาณตำแหน่งในขณะนี้ กรุณาลองใหม่หรือแตะบนแผนที่แทน';
            } else if (err && err.code === 3) {
              msg = 'หมดเวลารอสัญญาณ GPS กรุณาลองใหม่หรือแตะบนแผนที่แทน';
            }
            showToast(msg, 'error', 4500);
          },
          { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 }
        );
      });

      // Method 2: Manual Nominatim Search
      async function runNominatimSearch() {
        const query = String(searchInput?.value || '').trim();
        if (!query) {
          showToast('กรุณาพิมพ์ชื่อสถานที่ที่ต้องการค้นหา', 'error');
          return;
        }
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          if (searchStatus) {
            searchStatus.textContent = 'ไม่สามารถค้นหาชื่อสถานที่ได้ขณะออฟไลน์ กรุณาใช้ GPS หรือต่ออินเทอร์เน็ต';
          }
          return;
        }
        if (modalState.searching) return;

        modalState.searching = true;
        if (searchBtn) searchBtn.disabled = true;
        if (searchStatus) searchStatus.textContent = 'กำลังค้นหาสถานที่...';
        if (searchResults) searchResults.innerHTML = '';

        try {
          const url = `${NOMINATIM_SEARCH_URL}?format=json&limit=5&accept-language=th,en&q=${encodeURIComponent(query)}`;
          const res = await fetch(url, {
            method: 'GET',
            headers: { Accept: 'application/json' },
          });
          if (!res.ok) {
            throw new Error(`HTTP ${res.status}`);
          }
          const items = await res.json();
          if (!Array.isArray(items) || items.length === 0) {
            if (searchStatus) {
              searchStatus.textContent = 'ไม่พบสถานที่ที่ตรงกับคำค้น ลองใช้คำค้นอื่นหรือแตะบนแผนที่โดยตรง';
            }
            return;
          }

          if (searchStatus) {
            searchStatus.textContent = `พบ ${formatNumber(items.length)} สถานที่ — แตะเพื่อเลือกพิกัด`;
          }

          if (searchResults) {
            searchResults.innerHTML = items
              .map((item, idx) => {
                const displayName = String(item.display_name || '');
                const shortTitle = displayName.split(',')[0] || query;
                return `
                  <button
                    type="button"
                    class="pin-search-item"
                    data-search-idx="${idx}"
                  >
                    <strong class="pin-search-item-title">${escapeHtml(shortTitle)}</strong>
                    <span class="pin-search-item-sub">${escapeHtml(displayName)}</span>
                  </button>
                `;
              })
              .join('');

            searchResults.querySelectorAll('[data-search-idx]').forEach((btn) => {
              btn.addEventListener('click', () => {
                const idx = Number(btn.getAttribute('data-search-idx'));
                const picked = items[idx];
                if (!picked) return;
                const lat = Number(picked.lat);
                const lng = Number(picked.lon);
                if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;

                setSelectedPosition(lat, lng, { panZoom: 16 });

                const display = String(picked.display_name || '').trim();
                const cleanAddr = display.slice(0, 240);
                if (addressInput) {
                  addressInput.value = cleanAddr;
                  modalState.address = cleanAddr;
                }
                if (nameInput && !String(nameInput.value || '').trim()) {
                  const firstPart = (display.split(',')[0] || query).trim().slice(0, 120);
                  nameInput.value = firstPart;
                  modalState.name = firstPart;
                }
                searchResults.innerHTML = '';
                if (searchStatus) searchStatus.textContent = 'เลือกตำแหน่งเรียบร้อยแล้ว สามารถลากหมุดเพื่อปรับละเอียดได้';
              });
            });
          }
        } catch {
          if (searchStatus) {
            searchStatus.textContent = 'เชื่อมต่อบริการค้นหาไม่สำเร็จ กรุณาลองใหม่หรือแตะบนแผนที่โดยตรง';
          }
        } finally {
          modalState.searching = false;
          if (searchBtn) searchBtn.disabled = false;
        }
      }

      searchBtn?.addEventListener('click', runNominatimSearch);
      searchInput?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          runNominatimSearch();
        }
      });

      // Delete existing pin
      panel.querySelector('#pin-btn-delete')?.addEventListener('click', () => {
        if (!onDelete) return;
        const targetName = initialName || String(nameInput?.value || '').trim();
        cleanupMiniMap();
        closeModal();
        onDelete(targetName);
      });

      // Save pin
      panel.querySelector('#location-pin-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const nameVal = String(nameInput?.value || '').trim();
        const addrVal = String(addressInput?.value || '').trim() || null;
        const saveToPinsVal = saveToPinsCheckbox ? Boolean(saveToPinsCheckbox.checked) : true;

        if (nameRequired && !nameVal) {
          showToast('กรุณากรอกชื่อสถานที่ก่อนบันทึกหมุด', 'error');
          nameInput?.focus();
          return;
        }
        if (nameVal.length > 120) {
          showToast('ชื่อสถานที่ต้องมีความยาวไม่เกิน 120 ตัวอักษร', 'error');
          return;
        }
        if (
          typeof modalState.latitude !== 'number' ||
          !Number.isFinite(modalState.latitude) ||
          typeof modalState.longitude !== 'number' ||
          !Number.isFinite(modalState.longitude)
        ) {
          showToast('กรุณาเลือกพิกัดบนแผนที่ กด GPS หรือค้นหาสถานที่ก่อนบันทึก', 'error');
          return;
        }

        const result = {
          name: nameVal,
          latitude: modalState.latitude,
          longitude: modalState.longitude,
          address: addrVal ? addrVal.slice(0, 240) : null,
          saveToPins: saveToPinsVal,
        };

        cleanupMiniMap();
        closeModal();
        if (onSave) {
          onSave(result);
        }
      });

      return cleanupMiniMap;
    },
  });
}

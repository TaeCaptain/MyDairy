/**
 * Lightweight, accessible inline SVG charts & 52-week heatmap renderers.
 * Zero external chart dependencies — crisp light styling aligned with tokens.css.
 */

import { CATEGORY_MAP, THAI_MONTHS_SHORT } from './constants.js';
import {
  escapeHtml,
  formatCurrency,
  formatMonthShort,
  formatThaiDate,
  getMondayWeekday,
  parseISODate,
} from './utils.js';

/**
 * Circular SVG progress ring for Weekly Goal (64x64 / 72x72)
 */
export function renderWeeklyRingSvg(done, goal) {
  const safeGoal = Math.max(1, Number(goal) || 1);
  const safeDone = Math.max(0, Number(done) || 0);
  const pct = Math.min(1, safeDone / safeGoal);
  const radius = 28;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference * (1 - pct);
  const strokeColor = safeDone >= safeGoal ? '#059669' : '#0D9488';

  return `
    <div class="ring-wrap" aria-label="ทำได้ ${safeDone} จาก ${safeGoal} ครั้งในสัปดาห์นี้">
      <svg width="72" height="72" viewBox="0 0 72 72" aria-hidden="true">
        <circle cx="36" cy="36" r="${radius}" fill="none" stroke="#E2E8F0" stroke-width="6.5"></circle>
        <circle
          cx="36"
          cy="36"
          r="${radius}"
          fill="none"
          stroke="${strokeColor}"
          stroke-width="6.5"
          stroke-linecap="round"
          stroke-dasharray="${circumference.toFixed(2)}"
          stroke-dashoffset="${offset.toFixed(2)}"
          transform="rotate(-90 36 36)"
        ></circle>
      </svg>
      <div class="ring-center-label tabular-nums">
        <span>${safeDone}/${safeGoal}</span>
      </div>
    </div>
  `;
}

/**
 * Inline SVG Cost-per-Visit ROI Trend Line + Area Chart
 */
export function renderRoiTrendChartSvg(monthlyTrend = [], targetCost = null, currency = 'THB') {
  const points = (monthlyTrend || []).filter(
    (item) => item.cumulative_cost_per_visit !== null && item.cumulative_cost_per_visit !== undefined
  );

  if (points.length === 0) {
    return `
      <div class="empty-state">
        <p class="empty-state-title">ยังไม่มีกราฟแนวโน้มต้นทุนต่อครั้ง</p>
        <p class="empty-state-desc">เริ่มเช็กอินแบบ "สมาชิกยิม" เพื่อดูเส้นกราฟต้นทุนต่อครั้งที่ค่อยๆ ลดลงทุกเดือน</p>
      </div>
    `;
  }

  const width = 620;
  const height = 228;
  const padLeft = 58;
  const padRight = 22;
  const padTop = 22;
  const padBottom = 34;
  const innerW = width - padLeft - padRight;
  const innerH = height - padTop - padBottom;

  const values = points.map((p) => Number(p.cumulative_cost_per_visit));
  if (targetCost && Number(targetCost) > 0) {
    values.push(Number(targetCost));
  }
  const maxVal = Math.max(...values) * 1.12;
  const minVal = Math.max(0, Math.min(...values) * 0.8);
  const span = Math.max(1, maxVal - minVal);

  const xFor = (idx) => {
    if (points.length === 1) return padLeft + innerW / 2;
    return padLeft + (idx / (points.length - 1)) * innerW;
  };
  const yFor = (val) => padTop + innerH - ((val - minVal) / span) * innerH;

  const coords = points.map((p, idx) => ({
    x: xFor(idx),
    y: yFor(Number(p.cumulative_cost_per_visit)),
    item: p,
  }));

  const linePath = coords
    .map((pt, i) => `${i === 0 ? 'M' : 'L'} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`)
    .join(' ');

  const baselineY = (padTop + innerH).toFixed(1);
  const areaPath =
    coords.length > 1
      ? `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${baselineY} L ${coords[0].x.toFixed(1)} ${baselineY} Z`
      : '';

  // 4 horizontal gridlines
  const yTicks = [0, 0.33, 0.66, 1].map((ratio) => {
    const val = minVal + span * ratio;
    const y = yFor(val);
    return { val, y };
  });

  let targetLineSvg = '';
  if (targetCost && Number(targetCost) > 0) {
    const ty = yFor(Number(targetCost));
    if (ty >= padTop - 4 && ty <= padTop + innerH + 4) {
      targetLineSvg = `
        <line x1="${padLeft}" y1="${ty.toFixed(1)}" x2="${width - padRight}" y2="${ty.toFixed(1)}"
              stroke="#D97706" stroke-width="1.5" stroke-dasharray="5 4" />
        <text x="${width - padRight - 2}" y="${(ty - 6).toFixed(1)}" text-anchor="end"
              fill="#B45309" font-size="11" font-weight="600">
          เป้าหมาย ${escapeHtml(formatCurrency(targetCost, currency, 0))}
        </text>
      `;
    }
  }

  const xStep = Math.max(1, Math.ceil(coords.length / 6));

  return `
    <div class="chart-wrap">
      <svg class="chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="กราฟแนวโน้มต้นทุนเฉลี่ยต่อครั้งของสมาชิกยิม">
        <defs>
          <linearGradient id="roiAreaGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#0D9488" stop-opacity="0.22" />
            <stop offset="100%" stop-color="#0D9488" stop-opacity="0.01" />
          </linearGradient>
        </defs>

        ${yTicks
          .map(
            (t) => `
          <line x1="${padLeft}" y1="${t.y.toFixed(1)}" x2="${width - padRight}" y2="${t.y.toFixed(1)}"
                stroke="#E2E8F0" stroke-width="1" />
          <text x="${padLeft - 8}" y="${(t.y + 4).toFixed(1)}" text-anchor="end"
                fill="#64748B" font-size="11">
            ${escapeHtml(formatCurrency(Math.round(t.val), currency, 0))}
          </text>
        `
          )
          .join('')}

        ${targetLineSvg}

        ${areaPath ? `<path d="${areaPath}" fill="url(#roiAreaGrad)" />` : ''}
        ${
          coords.length > 1
            ? `<path d="${linePath}" fill="none" stroke="#0D9488" stroke-width="2.75" stroke-linecap="round" stroke-linejoin="round" />`
            : ''
        }

        ${coords
          .map((pt, idx) => {
            const label = formatMonthShort(pt.item.month);
            const showXLabel = idx % xStep === 0 || idx === coords.length - 1;
            const tooltipText = `${label}: ${formatCurrency(pt.item.cumulative_cost_per_visit, currency, 0)}/ครั้ง (สะสม ${pt.item.cumulative_gym_visits} ครั้ง)`;
            return `
              <g>
                <circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="4.5"
                        fill="#FFFFFF" stroke="#0D9488" stroke-width="2.5">
                  <title>${escapeHtml(tooltipText)}</title>
                </circle>
                ${
                  showXLabel
                    ? `<text x="${pt.x.toFixed(1)}" y="${height - 10}" text-anchor="middle" fill="#64748B" font-size="11">${escapeHtml(label)}</text>`
                    : ''
                }
              </g>
            `;
          })
          .join('')}
      </svg>
    </div>
  `;
}

/**
 * 52-Week (or compact recent 12-week) Activity Heatmap renderer
 */
export function renderHeatmapHtml(
  heatmapDays = [],
  startDateIso,
  endDateIso,
  { filterVenue = 'all', compact = false } = {}
) {
  const dayMap = new Map();
  for (const item of heatmapDays || []) {
    dayMap.set(item.date, item);
  }

  const endDate = parseISODate(endDateIso) || new Date();
  let startDate = parseISODate(startDateIso);
  if (!startDate || compact) {
    startDate = new Date(endDate.getTime());
    startDate.setDate(startDate.getDate() - (compact ? 83 : 363));
  }

  // Align start to Monday so rows are strictly Mon(0)..Sun(6)
  const startWeekday = getMondayWeekday(startDate);
  const alignedStart = new Date(startDate.getTime());
  alignedStart.setDate(alignedStart.getDate() - startWeekday);

  const cells = [];
  const monthLabels = [];
  let lastMonth = -1;
  let colIndex = 0;

  const cursor = new Date(alignedStart.getTime());
  while (cursor <= endDate || getMondayWeekday(cursor) !== 0) {
    const iso = `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, '0')}-${String(cursor.getDate()).padStart(2, '0')}`;
    const wd = getMondayWeekday(cursor);
    if (wd === 0) {
      const m = cursor.getMonth();
      if (m !== lastMonth && cursor <= endDate) {
        monthLabels.push({ col: colIndex, label: THAI_MONTHS_SHORT[m] });
        lastMonth = m;
      } else {
        monthLabels.push({ col: colIndex, label: '' });
      }
      colIndex += 1;
    }

    const inRange = cursor >= startDate && cursor <= endDate;
    const entry = dayMap.get(iso);

    let count = 0;
    let levelClass = '';
    if (entry && inRange) {
      if (filterVenue === 'gym') {
        count = entry.gym_count || 0;
        if (count >= 3) levelClass = 'level-4';
        else if (count === 2) levelClass = 'level-3';
        else if (count === 1) levelClass = 'level-2';
      } else if (filterVenue === 'non_gym') {
        count = entry.non_gym_count || 0;
        if (count >= 3) levelClass = 'nongym-3';
        else if (count === 2) levelClass = 'nongym-2';
        else if (count === 1) levelClass = 'nongym-1';
      } else {
        count = entry.count || 0;
        const onlyNonGym = entry.gym_count === 0 && entry.non_gym_count > 0;
        if (onlyNonGym) {
          levelClass = count >= 2 ? 'nongym-3' : 'nongym-2';
        } else if (count >= 3) {
          levelClass = 'level-4';
        } else if (count === 2) {
          levelClass = 'level-3';
        } else if (count === 1) {
          levelClass = 'level-2';
        }
      }
    }

    const cats = (entry?.categories || [])
      .map((k) => CATEGORY_MAP[k]?.shortLabel || k)
      .join(', ');
    const summaryText =
      count > 0
        ? `${formatThaiDate(iso)}: ${count} ครั้ง${cats ? ` (${cats})` : ''}`
        : `${formatThaiDate(iso)}: ไม่มีบันทึก`;

    cells.push(
      inRange
        ? `<button type="button" class="heat-cell ${levelClass}" data-heat-date="${escapeHtml(iso)}" data-heat-tip="${escapeHtml(summaryText)}" title="${escapeHtml(summaryText)}" aria-label="${escapeHtml(summaryText)}"></button>`
        : `<span class="heat-cell" style="opacity:0;pointer-events:none" aria-hidden="true"></span>`
    );

    cursor.setDate(cursor.getDate() + 1);
    if (colIndex > 55) break;
  }

  return `
    <div class="heatmap-scroll">
      <div class="heatmap-inner">
        <div class="heatmap-months" aria-hidden="true">
          ${monthLabels.map((m) => `<span>${escapeHtml(m.label)}</span>`).join('')}
        </div>
        <div class="heatmap-body">
          <div class="heatmap-day-labels" aria-hidden="true">
            <span>จ</span><span></span><span>พ</span><span></span><span>ศ</span><span></span><span>อา</span>
          </div>
          <div class="heatmap-grid" role="grid" aria-label="แผนที่ความสม่ำเสมอการออกกำลังกาย">
            ${cells.join('')}
          </div>
        </div>
      </div>
    </div>
    <div class="heatmap-footer">
      <div class="heatmap-tooltip-bar" data-heatmap-tip-output>แตะหรือวางเมาส์บนช่องเพื่อดูรายละเอียดแต่ละวัน</div>
      <div class="heatmap-legend" aria-label="ระดับความถี่">
        <span>น้อย</span>
        <span class="heat-cell" aria-hidden="true"></span>
        <span class="heat-cell ${filterVenue === 'non_gym' ? 'nongym-1' : 'level-1'}" aria-hidden="true"></span>
        <span class="heat-cell ${filterVenue === 'non_gym' ? 'nongym-2' : 'level-2'}" aria-hidden="true"></span>
        <span class="heat-cell ${filterVenue === 'non_gym' ? 'nongym-3' : 'level-4'}" aria-hidden="true"></span>
        <span>มาก</span>
      </div>
    </div>
  `;
}

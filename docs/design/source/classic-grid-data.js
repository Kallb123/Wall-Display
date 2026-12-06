// Classic day grid (architecture §4.8a) and Classic star chart (§4.8b): mock data + layout (PR 5.7d).
// Mirrors what the layout engines hand the views (`dayGridLayout`, `starChartLayout`) and the sizing of
// app/utils/dayGrid.ts and app/utils/starChart.ts, with Classic's own sizes (ruled cells, no tiles).
// Today = Wed 28 Oct 2026 14:24, weeks start Monday; the takeover mocks use Sat 31 Oct.
import { THEMES, CALS, ALLDAY, TIMED, idx, iso, paint, G, DAY, TODAY } from './wall-data.js';
import { EXTRA, wx } from './portrait-data.js';

const NOW_M = 14 * 60 + 24;
const mins = at => +at.slice(0, 2) * 60 + +at.slice(3, 5);
const DUR = { GP: 30, 'Call with Sam': 45, Ballet: 60, Swimming: 45, '5-a-side': 60, Yoga: 60, Football: 90, 'Rhyme time': 45, Cinema: 150, 'Pumpkin carving': 120, 'Costume shop': 60, 'Trick or treat': 120, 'Sunday roast': 120, 'Nursery visit': 60 };
const ALL_T = TIMED.concat(EXTRA).map(e => ({ ...e, m: mins(e.at), dur: e.dur || DUR[e.t] || 60 }));
const dateOf = i => new Date(G + i * DAY);
const SHORT_MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const WEEKDAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const themeFor = (theme, occasion) => THEMES[occasion === 'halloween' ? 'halloween' : theme] || THEMES.light;
const todayFor = occasion => occasion === 'halloween' ? '2026-10-31' : TODAY;
const DECOR = { '2026-10-31': 'halloween', '2026-10-21': 'birthday' };
const tintOf = occ => occ === 'halloween' ? 'var(--color-accent-400)' : occ === 'birthday' ? CALS.theo.color : null;

// ---------------------------------------------------------------------------------------------
// Day grid. Sizes in px on the stage. One cell = 2px rule above (rows after the first) and left of
// it (columns after the first), 4px inset, a 50px date row, a 26px "N events" line, then lines of
// 34px with 5px between (as the month's lanes), 6px below.
export const CLASSIC_DAY = { pad: 24, rule: 2, top: 4, dateRow: 50, countRow: 26, gap: 5, line: 34, bottom: 6 };
export const DAY_FIXED = CLASSIC_DAY.rule + CLASSIC_DAY.top + CLASSIC_DAY.dateRow + CLASSIC_DAY.gap + CLASSIC_DAY.countRow + CLASSIC_DAY.gap + CLASSIC_DAY.bottom; // 98
/** Lines (events, or "+N more" in place of the last) a cell of `h` holds under its head. At least 1. */
export const dayCellItems = h => Math.max(1, Math.floor((h - DAY_FIXED + CLASSIC_DAY.gap) / (CLASSIC_DAY.line + CLASSIC_DAY.gap)));
/** Events a full cell shows above its "+N more" line. */
export const dayOverflowItems = h => Math.min(dayCellItems(h), Math.max(0, Math.floor((h - DAY_FIXED - CLASSIC_DAY.line) / (CLASSIC_DAY.line + CLASSIC_DAY.gap))));

const fillBg = (colors, T) => {
  const f = c => `color-mix(in oklch, ${c} ${T.mixPct}, ${T.mixBase})`;
  if (colors.length === 1) return f(colors[0]);
  const n = colors.length;
  return `linear-gradient(to right, ${colors.map((c, k) => `${f(c)} ${(k / n * 100).toFixed(2)}% ${((k + 1) / n * 100).toFixed(2)}%`).join(', ')})`;
};

export function buildDayGrid(o = {}) {
  const hw = o.occasion === 'halloween';
  const T = themeFor(o.theme ?? 'light', o.occasion);
  const rows = +(o.rows ?? 2), columns = +(o.columns ?? 7), start = o.start ?? 'week', fill = o.fill === 'on' || o.fill === true;
  const width = +(o.width ?? 2560), height = +(o.height ?? 1440), pad = o.pane ? 0 : CLASSIC_DAY.pad;
  const todayS = todayFor(o.occasion), todayI = idx(todayS);
  const dow = (dateOf(todayI).getUTCDay() + 6) % 7;
  const first = start === 'today' ? todayI : todayI - dow;
  const tileW = (width - 2 * pad) / columns, tileH = (height - 2 * pad) / rows;
  const limit = dayCellItems(tileH), fullLimit = dayOverflowItems(tileH);
  const cells = [], veils = [];
  for (let n = 0; n < rows * columns; n++) {
    const i = first + n, s = iso(i), r = Math.floor(n / columns), c = n % columns;
    const isToday = i === todayI, past = i < todayI, dt = dateOf(i), day = dt.getUTCDate();
    const occ = DECOR[s], art = occ ? tintOf(occ) : null;
    const base = isToday ? T.todayCell : null;
    const allDay = ALLDAY.filter(e => idx(e.s) <= i && idx(e.e || e.s) >= i).map(e => {
      const contL = idx(e.s) < i, contR = idx(e.e || e.s) > i;
      return { isBar: true, p: paint(e.c, T), colors: [CALS[e.c].color], title: e.t, time: '', hasTime: false,
        bg: paint(e.c, T).bg, rl: contL ? '8px' : '999px', rr: contR ? '8px' : '999px', ml: contL ? '0px' : '8px', mr: contR ? '0px' : '8px', pad: '0 14px', tc: T.barText, timeColor: T.barText, op: 1, titleWeight: 700 };
    });
    const timed = ALL_T.filter(e => e.s === s).sort((a, b) => a.m - b.m).map(e => {
      const over = past || (isToday && e.m + e.dur <= NOW_M);
      const colors = [CALS[e.c].color];
      return fill
        ? { isBar: false, colors, title: e.t, time: e.at, hasTime: true, bg: fillBg(colors, T), rl: '8px', rr: '8px', ml: '8px', mr: '8px', pad: '0 14px', tc: T.barText, timeColor: T.barText, op: over ? 0.45 : 1, titleWeight: 600 }
        : { isBar: false, colors, title: e.t, time: e.at, hasTime: true, bg: 'transparent', rl: '0px', rr: '0px', ml: '0px', mr: '0px', pad: '0 14px 0 16px', tc: T.text, timeColor: T.muted, op: over ? 0.45 : 1, titleWeight: 600 };
    });
    const all = [...allDay, ...timed];
    const full = all.length > limit;
    const shown = (full ? all.slice(0, fullLimit) : all).map(it => ({ ...it, dots: it.colors.map((color, k) => ({ color, ml: k ? '-4px' : '0px' })) }));
    const w = !past ? wx(s) : { hasWx: false };
    cells.push({
      col: c + 1, row: r + 1, isToday, day,
      weekday: WEEKDAYS[dt.getUTCDay()],
      month: n === 0 || day === 1 ? SHORT_MONTHS[dt.getUTCMonth()] : '', hasMonth: n === 0 || day === 1,
      bTop: r > 0 ? `${CLASSIC_DAY.rule}px solid ${T.line}` : '0', bLeft: c > 0 ? `${CLASSIC_DAY.rule}px solid ${T.line}` : '0',
      tint: art ? `color-mix(in oklch, ${art} 26%, ${base || T.bg})` : isToday ? T.todayCell : 'transparent',
      numBg: isToday ? T.todayNumBg : 'transparent', numFg: isToday ? T.todayNumFg : T.text,
      hasWx: !!w.hasWx, isRain: !!w.isRain, isSun: !!w.isSun, isCloudSun: !!w.isCloudSun, isCloud: !!w.isCloud, hi: w.hi,
      count: all.length === 0 ? 'No events' : all.length === 1 ? '1 event' : `${all.length} events`,
      items: shown, hasMore: full, more: `+${all.length - shown.length} more`,
      isHalloween: occ === 'halloween', isBirthday: occ === 'birthday',
    });
  }
  // one veil per run of consecutive past cells in a row
  for (let r = 0; r < rows; r++) for (let c = 0; c < columns; c++) {
    if (first + r * columns + c >= todayI) continue;
    let e = c; while (e + 1 < columns && first + r * columns + e + 1 < todayI) e++;
    veils.push({ col: `${c + 1} / span ${e - c + 1}`, row: r + 1 }); c = e;
  }
  return {
    t: T, cells, veils, pad: `${pad}px`, cols: `repeat(${columns}, minmax(0, 1fr))`, rowsCss: `repeat(${rows}, minmax(0, 1fr))`,
    info: { tileW, tileH, limit, fullLimit, hw },
  };
}

// ---------------------------------------------------------------------------------------------
// Star chart. Sizes as app/utils/starChart.ts, with Classic's section in place of the card: a 2px rule
// (rows after the first / columns after the first), 20px padding, the same 84px head, 16px gaps, a
// 48px minimum progress area and the 96px week strip. The icon-fitting maths is the app's.
export const CLASSIC_STAR = { pad: 24, rule: 2, inner: 20, head: 84, gap: 16, progressMin: 48, week: 96, extraW: 70, iconMin: 36, iconGapMin: 6, iconMax: 160, maxGoal: 10 };
const S = CLASSIC_STAR;
export const STAR_BASE = S.rule + 2 * S.inner + S.head + S.gap + S.progressMin; // 190
export const starWeekFits = h => h >= STAR_BASE + S.gap + S.week;
const iconGap = size => Math.max(S.iconGapMin, Math.floor(size / 6));
function iconGrid(count, w, h) {
  if (count <= 0) return { size: S.iconMin, gap: iconGap(S.iconMin), perRow: 0, rows: 0 };
  let best = { size: -1, perRow: count, rows: 1 };
  for (let rows = 1; rows <= count; rows++) {
    const perRow = Math.ceil(count / rows);
    const size = Math.floor(Math.min(w / (perRow + (perRow - 1) / 6), h / (rows + (rows - 1) / 6)));
    if (size > best.size) best = { size, perRow, rows };
  }
  const size = Math.min(S.iconMax, Math.max(S.iconMin, best.size));
  return { size, gap: iconGap(size), perRow: best.perRow, rows: best.rows };
}
const fitCount = a => Math.max(1, Math.floor((a.width + S.iconGapMin) / (S.iconMin + S.iconGapMin))) * Math.max(1, Math.floor((a.height + S.iconGapMin) / (S.iconMin + S.iconGapMin)));
function iconRowIn(total, goal, a) {
  const slots = Math.min(goal ?? S.maxGoal, fitCount(a));
  const g = iconGrid(slots, a.width, a.height);
  const icons = goal === null ? Math.min(total, slots) : slots, filled = Math.min(total, icons);
  return { icons, filled, extra: total - filled, ...g };
}
function iconRow(total, goal, a) {
  const whole = iconRowIn(total, goal, a);
  return whole.extra === 0 ? whole : iconRowIn(total, goal, { width: Math.max(0, a.width - S.extraW), height: a.height });
}

// Three kids, one of each progress form: Isla a goal of 10 for the week (icons, short of it), Theo a goal of
// 5 for the day (icons, reached, one over), Poppy a goal of 20 for the week (a bar).
const PEOPLE = [
  { id: 'isla', period: 'week', goal: 10, counts: [3, 2, 2, 0, 0, 0, 0] },
  { id: 'theo', period: 'day', goal: 5, counts: [5, 4, 6, 0, 0, 0, 0] },
  { id: 'poppy', period: 'week', goal: 20, counts: [5, 4, 3, 0, 0, 0, 0] },
];
// The takeover mock is Sat 31 Oct, so the same three children have the rest of the week filled in.
const PEOPLE_SAT = { isla: [2, 1, 2, 1, 1, 0, 0], theo: [5, 4, 6, 3, 5, 5, 0], poppy: [3, 2, 3, 2, 2, 0, 0] };
const WEEKI = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
const STAR = '12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2';

export function buildStarChart(o = {}) {
  const hw = o.occasion === 'halloween';
  const T = themeFor(o.theme ?? 'light', o.occasion);
  const rows = +(o.rows ?? 1), columns = +(o.columns ?? 3);
  const portrait = o.orientation === 'portrait';
  const width = +(o.width ?? (portrait ? 1440 : 2560)), height = +(o.height ?? (portrait ? 2560 : 1440));
  const pad = o.pane ? 0 : S.pad, showTitle = (o.title ?? 'on') !== 'off';
  const titleH = !showTitle ? 0 : (portrait ? 100 : 112) + (hw ? 64 : 0);
  const todayS = todayFor(o.occasion), todayI = idx(todayS);
  const weekFirst = todayI - ((dateOf(todayI).getUTCDay() + 6) % 7);
  const tileW = (width - 2 * pad) / columns, tileH = (height - 2 * pad - titleH) / rows;
  const showWeek = starWeekFits(tileH);
  const area = { width: Math.max(0, tileW - 2 * S.inner), height: Math.max(0, tileH - S.rule - 2 * S.inner - S.head - S.gap - (showWeek ? S.gap + S.week : 0)) };
  const sections = PEOPLE.slice(0, rows * columns).map((p0, n) => {
    const p = hw ? { ...p0, counts: PEOPLE_SAT[p0.id] } : p0;
    const C = CALS[p.id], r = Math.floor(n / columns), c = n % columns;
    const total = p.period === 'day' ? p.counts[todayI - weekFirst] : p.counts.reduce((a, b) => a + b, 0);
    const reached = total >= p.goal, asIcons = p.goal <= S.maxGoal;
    const row = asIcons ? iconRow(total, p.goal, area) : null;
    const sw = row ? 24 * Math.min(8, Math.max(3, row.size * 0.07)) / row.size : 0;
    const extra = row ? row.extra : Math.max(0, total - p.goal);
    return {
      color: C.color, name: C.name, total, goal: p.goal, reached, period: p.period === 'day' ? 'TODAY' : 'THIS WEEK',
      bTop: r > 0 ? `${S.rule}px solid ${T.line}` : '0', bLeft: c > 0 ? `${S.rule}px solid ${T.line}` : '0',
      band: reached ? `color-mix(in oklch, ${C.color} 16%, ${T.bg})` : 'transparent',
      isIcons: asIcons, isBar: !asIcons,
      icons: row ? Array.from({ length: row.icons }, (_, k) => ({ on: k < row.filled, off: k >= row.filled })) : [],
      iconSize: row ? row.size : 0, iconGap: row ? row.gap : 0, iconW: row ? row.perRow * row.size + (row.perRow - 1) * row.gap : 0, iconSw: sw, iconPts: STAR,
      pct: `${Math.min(100, Math.round(100 * total / p.goal))}%`, hasExtra: extra > 0, extra: `+${extra}`,
      week: p.counts.map((n2, k) => {
        const today = weekFirst + k === todayI, future = weekFirst + k > todayI, met = p.period === 'day' && n2 >= p.goal && !future;
        return { wd: WEEKI[k], count: n2, today, future, met, notMet: !met, op: future ? 0.4 : 1, tint: today ? T.todayCell : 'transparent', discBg: met ? C.color : 'transparent' };
      }),
    };
  });
  const range = '26 Oct – 1 Nov';
  return {
    t: T, sections, showWeek, showTitle, hasGreeting: hw, range, pad: `${pad}px`, titleH: `${titleH}px`,
    titleSize: portrait ? '76px' : '84px', rangeSize: portrait ? '40px' : '48px',
    cols: `repeat(${columns}, minmax(0, 1fr))`, rowsCss: `repeat(${rows}, minmax(0, 1fr))`,
    info: { tileW, tileH, area, showWeek, base: STAR_BASE },
  };
}

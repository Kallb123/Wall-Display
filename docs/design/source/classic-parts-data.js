// Classic week by part of day (PR 5.7): data and layout for `Classic Week Parts`.
// Reads the shared fixture; adds nothing to it except two extra events on Wed 28 Oct, so that
// one afternoon cell is full and shows its "+N more" line. Today = Wed 28 Oct 2026, 14:24.
import { THEMES, CALS, ALLDAY, TIMED, idx, iso, paint, G, DAY, TODAY } from './wall-data.js';
import { EXTRA, wx } from './portrait-data.js';

const FILL = [
  { c: 'dad', t: 'Parcel pickup', s: '2026-10-28', at: '14:45', dur: 20 },
  { c: 'theo', t: 'Piano lesson', s: '2026-10-28', at: '16:45', dur: 45 },
];
const DUR = { GP: 30, 'Call with Sam': 45, Ballet: 60, Swimming: 45, '5-a-side': 60, Yoga: 60, Football: 90, 'Rhyme time': 45, Cinema: 150, 'Pumpkin carving': 120, 'Costume shop': 60, 'Trick or treat': 120, 'Sunday roast': 120, 'Nursery visit': 60 };
const mins = at => +at.slice(0, 2) * 60 + +at.slice(3, 5);
const ALL_T = TIMED.concat(EXTRA, FILL).map(e => ({ ...e, m: mins(e.at), dur: e.dur || DUR[e.t] || 60 }));
const NOW_M = 14 * 60 + 24, WEEK0 = idx('2026-10-26');
const WD = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
// The parts of the day and the hours at which the afternoon and the evening begin (display settings, 12 and 17 here).
const PARTS = [{ name: 'morning', label: 'Morning', from: 0, to: 12 }, { name: 'afternoon', label: 'Afternoon', from: 12, to: 17 }, { name: 'evening', label: 'Evening', from: 17, to: 24 }];
const pad = h => String(h).padStart(2, '0');
const DECOR = { '2026-10-31': 'var(--color-accent-400)' };

export function buildParts(name = 'light', o = {}) {
  const hw = name === 'halloween';
  const T = THEMES[name] || THEMES.light;
  const portrait = o.orientation === 'portrait';
  const maxLines = o.cellItems ?? (portrait ? 8 : 4);
  const todayI = idx(o.today || TODAY);
  const nowPart = PARTS.find(p => NOW_M >= p.from * 60 && NOW_M < p.to * 60).name;
  const rows = [];
  for (let k = 0; k < 7; k++) {
    const i = WEEK0 + k, s = iso(i), isToday = i === todayI;
    // The head: all-day and multi-day events, the longest first, two bars and then "+N".
    const heads = ALLDAY.filter(e => idx(e.s) <= i && idx(e.e || e.s) >= i)
      .sort((a, b) => (idx(b.e || b.s) - idx(b.s)) - (idx(a.e || a.s) - idx(a.s)));
    const maxHead = maxLines >= 3 ? 2 : 1; // a short pane holds one head bar (the app's HEAD_ITEMS is 2)
    const bars = heads.slice(0, maxHead).map(e => {
      const L = idx(e.s) === i, R = idx(e.e || e.s) === i;
      return { ...paint(e.c, T), title: e.t, rl: L ? '999px' : '8px', rr: R ? '999px' : '8px', ml: L ? '8px' : '0px', mr: R ? '8px' : '0px' };
    });
    const hmore = heads.length > maxHead ? `+${heads.length - maxHead}` : '';
    const cells = PARTS.map((p, pi) => {
      const evs = ALL_T.filter(e => e.s === s && e.m >= p.from * 60 && e.m < p.to * 60).sort((a, b) => a.m - b.m);
      const full = evs.length > maxLines, shown = full ? evs.slice(0, maxLines - 1) : evs;
      const lines = shown.map(e => {
        const done = (isToday && e.m + e.dur <= NOW_M);
        const P = paint(e.c, T);
        return { color: P.color, bg: o.fill ? P.bg : 'transparent', time: e.at, title: e.t, op: done ? 0.45 : 1 };
      });
      return { col: pi + 2, lines, more: full ? `+${evs.length - (maxLines - 1)} more` : '', hasMore: full, now: isToday && p.name === nowPart, tail: DECOR[s] ? '110px' : '0px' };
    });
    const tint = DECOR[s];
    rows.push({
      n: new Date(G + i * DAY).getUTCDate(), wd: WD[k], isToday, isHalloween: s === '2026-10-31',
      bg: isToday ? T.todayCell : tint ? `color-mix(in oklch, ${tint} 16%, ${T.bg})` : 'transparent',
      numBg: isToday ? T.todayNumBg : 'transparent', numFg: isToday ? T.todayNumFg : T.text,
      ...wx(s), hi: wx(s).hi, bars, hmore, hasMore: !!hmore, cells,
    });
  }
  const past = Math.max(0, Math.min(7, todayI - WEEK0));
  return {
    t: T, rows, hasPast: past > 0, veilH: `calc(${past} / 7 * 100% - 8px)`,
    parts: PARTS.map((p, pi) => ({ col: pi + 2, label: p.label, hours: `${pad(p.from)}–${pad(p.to)}`, color: p.name === nowPart ? T.accentInk : T.muted })),
    headW: portrait ? '300px' : '380px',
    range: '26 October – 1 November', year: '2026', hw,
  };
}

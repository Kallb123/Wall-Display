// Classic agenda (PR 5.7): data for `Classic Agenda`. Today above tomorrow in two ruled lists, a clock,
// and the 1a weather card. Today = Wed 28 Oct 2026, 14:24, or Sat 31 Oct for the Halloween takeover.
import { THEMES, ALLDAY, TIMED, idx, iso, paint, G, DAY, TODAY } from './wall-data.js';
import { EXTRA, wx } from './portrait-data.js';

const DUR = { GP: 30, 'Call with Sam': 45, Ballet: 60, Swimming: 45, '5-a-side': 60, Yoga: 60, Football: 90, 'Rhyme time': 45, Cinema: 150, 'Pumpkin carving': 120, 'Costume shop': 60, 'Trick or treat': 120, 'Sunday roast': 120, 'Nursery visit': 60 };
const mins = at => +at.slice(0, 2) * 60 + +at.slice(3, 5);
const ALL_T = TIMED.concat(EXTRA).map(e => ({ ...e, m: mins(e.at), dur: e.dur || DUR[e.t] || 60 }));
const NOW_M = 14 * 60 + 24;
const dt = i => new Date(G + i * DAY);
const fmtDate = i => dt(i).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
const icon = k => ({ isRain: k === 'rain', isSun: k === 'sun', isCloudSun: k === 'cloudsun', isCloud: k === 'cloud' });

function day(i, T, today, fill) {
  const s = iso(i);
  const all = ALLDAY.filter(e => idx(e.s) <= i && idx(e.e || e.s) >= i).map(e => ({ ...paint(e.c, T), kind: 'allday', isTimed: false, isAllDay: true, isNow: false, time: 'All day', title: e.t, op: 1, m: -1 }));
  const tm = ALL_T.filter(e => e.s === s).sort((a, b) => a.m - b.m).map(e => {
    const end = e.m + e.dur;
    return { ...paint(e.c, T), isTimed: true, isAllDay: false, isNow: false, time: e.at, title: e.t, op: today && end <= NOW_M ? 0.45 : 1, ongoing: today && e.m <= NOW_M && end > NOW_M, m: e.m,
      bg: fill ? paint(e.c, T).bg : 'transparent', fg: fill ? T.barText : T.text, tm: fill ? T.barText : T.muted, pad: fill ? '0 16px' : '0 0' };
  });
  let rows = [...all.map(r => ({ ...r, bg: 'transparent', fg: T.text, tm: T.muted, pad: fill ? '0 16px' : '0 0' })), ...tm];
  if (today && tm.length) {
    const at = tm.findIndex(it => it.m >= NOW_M && !it.ongoing);
    const pos = all.length + (at < 0 ? tm.length : at);
    rows = [...rows.slice(0, pos), { isNow: true, isAllDay: false, isTimed: false }, ...rows.slice(pos)];
  }
  return { rows, date: fmtDate(i), ...wx(s) };
}

export function buildClassicAgenda(name = 'light', o = {}) {
  const T = THEMES[name] || THEMES.light;
  const hw = name === 'halloween', ti = idx(o.today || (hw ? '2026-10-31' : TODAY)), fill = !!o.fill;
  const d0 = day(ti, T, true, fill), d1 = day(ti + 1, T, false, fill);
  // The weather card. The mocks' fixture has the current conditions for Wed 28 only; the takeover's are the month mock's.
  const card = hw
    ? { temp: '9°', cond: 'Clear and crisp', range: 'High 11° · Low 4°', isMoon: true, ...icon('none') }
    : { temp: '12°', cond: 'Light showers', range: 'High 14° · Low 8°', isMoon: false, ...icon('rain') };
  const fc = hw
    ? [['Sun', 'cloud', 12, 6], ['Mon', 'cloudsun', 13, 7], ['Tue', 'rain', 11, 6]]
    : [['Thu', 'cloudsun', 13, 7], ['Fri', 'rain', 11, 6], ['Sat', 'sun', 14, 8]];
  return {
    t: T, clock: '14:24', hw, card,
    forecast: fc.map(([short, k, hi, lo]) => ({ short, hi, lo, ...icon(k) })),
    cols: [
      { label: 'Today', isToday: true, bg: T.todayCell, ...d0 },
      { label: 'Tomorrow', isToday: false, bg: 'transparent', ...d1 },
    ],
  };
}

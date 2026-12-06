// Classic week (PR 5.7, mocks 5f-5l, 6m). The same layout-engine output as the Soft week (architecture §4.5, §4.6):
// seven day columns, an all-day strip of three lanes ("+N more" when a day is full), timed blocks on the
// `week_hours` scale with overlaps side by side (`maxTracks`, "+N" chips past it), hours outside the scale folded
// into a band at each end, and a now line. Only the drawing differs. Reads wall-data.js and portrait-data.js, edits neither.
import { THEMES, CALS, ALLDAY, TIMED, idx, iso, paint, G, DAY, TODAY } from './wall-data.js';
import { EXTRA, wx } from './portrait-data.js';

const DUR = { GP: 30, 'Call with Sam': 45, Ballet: 60, Swimming: 45, '5-a-side': 60, Yoga: 60, Football: 90, 'Rhyme time': 45, Cinema: 150, 'Pumpkin carving': 120, 'Costume shop': 60, 'Trick or treat': 120, 'Sunday roast': 120, 'Nursery visit': 60 };
// Mock-only additions so every part of the layout shows in one week: a short event before the first hour and one
// after the last (the folded bands), one at 07:30 (in the band in portrait, on the scale in landscape) and three
// all-day events on Thursday (a fourth lane's worth, so the strip shows "+2 more").
const DEMO_TIMED = [
  { c: 'dad', t: 'School run', s: '2026-10-26', at: '07:30', dur: 30 },
  { c: 'dad', t: 'Early train', s: '2026-10-29', at: '06:15', dur: 45 },
  { c: 'mum', t: 'Late film', s: '2026-10-30', at: '21:15', dur: 90 },
];
const DEMO_ALLDAY = [
  { c: 'isla', t: 'School trip', s: '2026-10-29' }, { c: 'home', t: 'Parcel due', s: '2026-10-29' }, { c: 'dad', t: 'Day off', s: '2026-10-29' },
];
// An event with several people (a hard-stop fill, up to three dots side by side).
const SHARED = { 'Pumpkin carving': ['home', 'theo', 'isla'] };
const mins = at => +at.slice(0, 2) * 60 + +at.slice(3, 5);
const fmt = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const WEEK0 = idx('2026-10-26'), NOW_M = 14 * 60 + 24, MIN_BLOCK = 30;
const WD = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const dateOf = i => new Date(G + i * DAY);

export function buildClassicWeek(name = 'light', o = {}) {
  const T = THEMES[name] || THEMES.light;
  const land = o.orientation === 'landscape';
  const H0 = o.start ?? (land ? 7 : 8), H1 = o.end ?? 21, R = (H1 - H0) * 60;
  const blkTime = land;
  const maxTracks = o.maxTracks ?? (land ? 99 : 2);
  const demo = o.demo !== false;
  const todayI = idx(o.today || TODAY);
  const pct = m => `${(Math.max(0, Math.min(R, m)) / R * 100).toFixed(3)}%`;
  const nowPos = NOW_M - H0 * 60;
  const ALL_T = TIMED.concat(EXTRA, demo ? DEMO_TIMED : []).map(e => ({ ...e, m: mins(e.at), dur: e.dur || DUR[e.t] || 60 }));
  const ALLD = ALLDAY.concat(demo ? DEMO_ALLDAY : []);
  const fillOf = ps => ps.length === 1 ? paint(ps[0], T).bg : `linear-gradient(to right, ${ps.map((c, k) => `${paint(c, T).bg} ${(k * 100 / ps.length).toFixed(2)}% ${((k + 1) * 100 / ps.length).toFixed(2)}%`).join(', ')})`;
  const dotsOf = ps => ps.slice(0, 3).map((c, k) => ({ color: CALS[c].color, ml: k ? '-4px' : '0px' }));

  const hours = [];
  for (let h = H0; h <= H1; h++) hours.push({ label: `${String(h).padStart(2, '0')}:00`, top: pct((h - H0) * 60), ty: h === H0 ? '-20%' : h === H1 ? '-92%' : '-50%', vis: Math.abs((h - H0) * 60 - nowPos) < 25 ? 'hidden' : 'visible' });

  // Which days are decorated: the first (and only, here) occasion tints the day and puts its art in the corner.
  const SPECIAL = { '2026-10-31': 'var(--color-accent-400)' };
  let anyEarly = false, anyLate = false;
  const days = [];
  for (let k = 0; k < 7; k++) {
    const i = WEEK0 + k, s = iso(i), isToday = i === todayI, past = i < todayI;
    const evs = ALL_T.filter(e => e.s === s).sort((a, b) => a.m - b.m);
    const inside = evs.filter(e => e.m + e.dur > H0 * 60 && e.m < H1 * 60);
    const earlyEvs = evs.filter(e => e.m + e.dur <= H0 * 60), lateEvs = evs.filter(e => e.m >= H1 * 60);
    if (earlyEvs.length) anyEarly = true;
    if (lateEvs.length) anyLate = true;
    const tint = isToday ? T.todayCell : SPECIAL[s] ? `color-mix(in oklch, ${SPECIAL[s]} 16%, ${T.bg})` : 'transparent';
    const ring = tint === 'transparent' ? T.bg : tint;
    // Past days are dimmed by their veil alone (veil plus 0.45 made them unreadable); on today, ended events are at 0.45.
    const doneOf = e => isToday && e.m + e.dur <= NOW_M;
    const peopleOf = e => SHARED[e.t] || [e.c];
    const ends = [], placed = [];
    let cluster = [], cEnd = -1;
    const close = () => { const n = Math.min(maxTracks, Math.max(0, ...cluster.map(p => p.t + 1))); cluster.forEach(p => { p.tracks = n; }); cluster = []; };
    for (const e of inside) {
      const d = Math.max(e.dur, MIN_BLOCK);
      if (e.m >= cEnd) { close(); ends.length = 0; }
      let t = 0; while (ends[t] > e.m) t++;
      ends[t] = e.m + d; const p = { e, t, d }; placed.push(p); cluster.push(p); cEnd = Math.max(cEnd, e.m + d);
    }
    close();
    const blocks = placed.filter(p => p.t < maxTracks).map(({ e, t, tracks, d }) => {
      const top = Math.max(e.m, H0 * 60), end = Math.min(e.m + d, H1 * 60), h = end - top;
      const rt = e.m < H0 * 60 ? '3px' : '8px', rb = e.m + d > H1 * 60 ? '3px' : '8px';
      const ps = peopleOf(e);
      return { bg: fillOf(ps), dots: dotsOf(ps), title: e.t, time: e.at, top: '', height: '', radius: `${rt} ${rt} ${rb} ${rb}`,
        left: `${t / tracks * 100}%`, width: `${100 / tracks}%`, oneLine: h < 50, multi: h >= 50, showTime: blkTime &&  !(h < 50 && tracks > 1), op: doneOf(e) ? 0.45 : 1, _h: h, _top: top };
    });
    blocks.forEach(b => { b.height = `${(b._h / R * 100).toFixed(3)}%`; b.top = pct(b._top - H0 * 60); });
    const over = {};
    placed.filter(p => p.t >= maxTracks).forEach(({ e }) => { over[e.m] = (over[e.m] || 0) + 1; });
    const chips = Object.entries(over).map(([m, n]) => ({ top: pct(+m - H0 * 60), label: `+${n}` }));
    const band = list => {
      if (!list.length) return { has: false };
      const e = list[0], ps = peopleOf(e);
      return { has: true, dots: dotsOf(ps), time: e.at, title: e.t, op: doneOf(e) ? 0.45 : 1, hasMore: list.length > 1, more: `+${list.length - 1}` };
    };
    days.push({
      n: dateOf(i).getUTCDate(), wd: WD[k], col: k + 2, isToday, past, tint, ring, ...wx(s),
      blocks, chips, hasNow: isToday, nowTop: pct(nowPos),
      early: band(earlyEvs), late: band(lateEvs), isHalloween: s === '2026-10-31',
      numBg: isToday ? T.todayNumBg : 'transparent', numFg: isToday ? T.todayNumFg : T.text,
    });
  }

  // The all-day strip: three lanes; a day with more than three gives its last lane to "+N more".
  const segs = ALLD.map(e => {
    const s0 = idx(e.s), e0 = idx(e.e || e.s), a = Math.max(s0, WEEK0), b = Math.min(e0, WEEK0 + 6);
    return a <= b ? { e, a: a - WEEK0, b: b - WEEK0, contL: s0 < WEEK0, contR: e0 > WEEK0 + 6 } : null;
  }).filter(Boolean).sort((x, y) => x.a - y.a || (y.b - y.a) - (x.b - x.a));
  const lanes = [];
  segs.forEach(sg => { let l = 0; while ((lanes[l] || []).some(o2 => o2.a <= sg.b && o2.b >= sg.a)) l++; (lanes[l] = lanes[l] || []).push(sg); sg.lane = l; });
  const count = Array.from({ length: 7 }, (_, d) => segs.filter(sg => sg.a <= d && sg.b >= d).length);
  const limit = count.map(n => n > 3 ? 2 : 3);
  const bars = [];
  segs.forEach(sg => {
    let run = null;
    const flush = () => {
      if (!run) return;
      const L = run.a === sg.a && !sg.contL, Rr = run.b === sg.b && !sg.contR;
      bars.push({ ...paint(sg.e.c, T), title: sg.e.t, col: `${run.a + 1} / span ${run.b - run.a + 1}`, row: sg.lane + 1,
        rl: L ? '999px' : '8px', rr: Rr ? '999px' : '8px', ml: L ? '8px' : '0px', mr: Rr ? '8px' : '0px' });
      run = null;
    };
    for (let d = sg.a; d <= sg.b; d++) { if (sg.lane < limit[d]) { if (!run) run = { a: d, b: d }; else run.b = d; } else flush(); }
    flush();
  });
  const more = [];
  for (let d = 0; d < 7; d++) if (limit[d] === 2) more.push({ col: d + 1, row: 3, label: `+${count[d] - 2} more` });
  const laneCount = Math.min(3, lanes.length);
  const past = days.filter(d => d.past).length;
  return {
    t: T, days, bars, more, hours, laneCount, hasLanes: laneCount > 0, hasEarly: anyEarly, hasLate: anyLate,
    earlyLabel: `00–${String(H0).padStart(2, '0')}`, lateLabel: `${H1}–24`,
    hasVeil: past > 0, veilCol: `2 / span ${past}`, nowTop: pct(nowPos), nowTime: fmt(NOW_M),
    range: '26 October – 1 November', rangeShort: '26 Oct – 1 Nov', year: '2026',
  };
}

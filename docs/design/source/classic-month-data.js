// Classic month helpers (PR 5.7). Wraps the Soft builders in wall-data.js / portrait-data.js and adds what
// the Classic drawing needs: special-day tints on the Classic ground, the flat "fill_events" strip, the
// weather-card text for a takeover day and the portrait today band. Nothing here edits those modules.
import { CALS, buildMonth } from './wall-data.js';
import { buildPortraitMonth } from './portrait-data.js';

const NONE = { isRain: false, isSun: false, isCloudSun: false, isCloud: false, isMoon: false };

// Hard-stop gradient of several people's fills, left to right (a shared event). One person: a flat fill.
export function fillBg(fills) {
  if (fills.length < 2) return fills[0];
  const n = fills.length;
  return `linear-gradient(90deg, ${fills.map((c, i) => `${c} ${(i / n * 100).toFixed(2)}% ${((i + 1) / n * 100).toFixed(2)}%`).join(', ')})`;
}

// Weather card text. Normal day: today's fixture (12° · Light showers). Takeover (Sat 31 Oct): 9° · Clear and crisp, moon.
export function weatherCard(halloween) {
  return halloween
    ? { wxTemp: '9°', wxCond: 'Clear and crisp', wxHiLo: 'High 11° · Low 4°', ...NONE, isMoon: true, todayDate: 'Sat 31 Oct' }
    : { wxTemp: '12°', wxCond: 'Light showers', wxHiLo: 'High 14° · Low 8°', ...NONE, isRain: true, todayDate: 'Wed 28 Oct' };
}

// Post-process month weeks for Classic. decor: tint decorated days (cake / pumpkin) as one rounded tint on
// the ground; fill: timed rows become flat strips (radius 8). Defaults leave 1a / 1b exactly as they were.
export function classicize(d, { fill = false, decor = false } = {}) {
  const T = d.t;
  const tintOf = day => day.isHalloween ? 'var(--color-accent-400)' : day.isBirthday ? CALS.theo.color : null;
  const weeks = d.weeks.map(w => ({
    ...w,
    days: w.days.map(day => {
      const tint = decor && !day.isToday ? tintOf(day) : null;
      return { ...day, cellBg: tint ? `color-mix(in oklch, ${tint} 26%, ${T.bg})` : day.cellBg, isHalloween: decor && day.isHalloween, isBirthday: decor && day.isBirthday };
    }),
    timed: w.timed.map(e => fill
      ? { ...e, rowBg: fillBg([e.bg]), rowFg: T.barText, rowMuted: T.barText, rowM: '0 4px', rowR: '8px', rowPad: '0 10px 0 12px' }
      : { ...e, rowBg: 'transparent', rowFg: 'inherit', rowMuted: T.muted, rowM: '0', rowR: '0', rowPad: '0 14px 0 16px' }),
  }));
  return { ...d, weeks };
}

export function buildClassicMonth(theme = 'light', { today, fill = false, decor = false, halloween = false } = {}) {
  const d = buildMonth(theme, today ? { today } : {});
  const out = classicize(d, { fill, decor });
  if (halloween) out.agenda[0] = { ...out.agenda[0], isRain: false, isSun: true, isCloudSun: false, hi: 11, lo: 4 };
  return { ...out, ...weatherCard(halloween) };
}

// Portrait Classic month: six lanes, a today band (weather card + today's list), the next three days below.
export function buildClassicPortraitMonth(theme = 'light', { today, fill = false, halloween = false } = {}) {
  const d = buildPortraitMonth(theme, today ? { today } : {});
  const out = classicize(d, { fill, decor: true });
  // portrait grid rows show dot + title only; the strip and the today list keep the time
  const strip = d.strip.map((a, i) => ({ ...a, rule: i ? `2px solid ${d.t.line}` : '0 solid transparent' }));
  return { ...out, strip, ...weatherCard(halloween), isHalloweenDay: halloween };
}

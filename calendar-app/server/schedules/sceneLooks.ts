import type { SceneLook } from '../../shared/display'
import { todayIn } from '../../shared/dates'
import type { Schedule } from '../../shared/schedules'
import { resolvePreview } from '../../shared/special-days'
import type { SpecialDay, SpecialDayPerson, SpecialDayScene } from '../../shared/special-days'

/** The ids of the scenes a scene step of any schedule shows, in the week or in an override (PR P.10), each once. */
export function sceneIdsShown(schedules: readonly Schedule[]): string[] {
  const ids = new Set<string>()
  for (const schedule of schedules) {
    for (const entry of [...schedule.entries, ...schedule.overrides.flatMap(override => override.entries)]) {
      if (entry.action.type !== 'playlist') continue
      for (const step of entry.action.steps) {
        if (step.view === 'scene' && step.scene !== undefined) ids.add(step.scene)
      }
    }
  }
  return [...ids]
}

/**
 * What the wall draws for each scene a step of the library shows, by scene id:
 * the scene's name and the same resolution `GET /api/special-days/preview?scene=<id>`
 * gives, worked out as if today (in `timeZone`) were the day the scene falls on.
 * A scene that does not exist is left out. The days, scenes and people are read
 * only when some step shows a scene. Pure: a test passes the clock.
 */
export function sceneLooksOfLibrary(
  schedules: readonly Schedule[],
  read: () => { days: readonly SpecialDay[], scenes: readonly SpecialDayScene[], people: readonly SpecialDayPerson[] },
  timeZone: string,
  now: Date,
): Record<string, SceneLook> {
  const ids = sceneIdsShown(schedules)
  if (ids.length === 0) return {}
  const { days, scenes, people } = read()
  const today = todayIn(now, timeZone)
  const looks: Record<string, SceneLook> = {}
  for (const id of ids) {
    const scene = scenes.find(candidate => candidate.id === id)
    if (!scene) continue
    looks[id] = { name: scene.name, special_days: resolvePreview(days, scenes, { scene: id }, today, people) }
  }
  return looks
}

import { overridesFollowingScene, schedulesShowingScene } from '../../schedules/checks'
import { removeUnreferencedArt } from '../../special-days/files'
import { deleteScene, getScene } from '../../special-days/scenes'

// Deletes a scene and answers 204, or 404 if there is no such scene. A scene
// that days still use is a 409 naming them, unless `?detach=true`, which first
// copies the scene's look into those days so the wall doesn't change. The
// scene's art files go too, unless a day or another scene still uses them
// (which, after a detach, the days do). A scene that a schedule's override follows
// is a 409 naming the schedule and the override, with or without a detach, and so
// is one that a schedule's scene step shows (PR P.10), naming the schedule.
export default defineEventHandler((event): null => {
  const id = getRouterParam(event, 'id') ?? ''
  const detach = getQuery(event).detach === 'true'
  const db = useDb()
  // An override that follows the scene would be left with nothing to follow, so not even a detach deletes it.
  const followers = getScene(db, id) ? overridesFollowingScene(useSchedules().get(), id) : []
  if (followers.length > 0) throw createError({ statusCode: 409, statusMessage: 'Conflict', message: `Scene "${getScene(db, id)!.name}" is followed by ${followers.join(', ')}` })
  const showing = getScene(db, id) ? schedulesShowingScene(useSchedules().get(), id) : []
  if (showing.length > 0) throw createError({ statusCode: 409, statusMessage: 'Conflict', message: `Scene "${getScene(db, id)!.name}" is shown by ${showing.map(name => `schedule "${name}"`).join(', ')}` })
  const art = answeringSpecialDayErrors(() => deleteScene(db, id, { detach }))
  if (art === null) throw createError({ statusCode: 404, statusMessage: 'Not Found', message: `Unknown scene "${id}"` })
  removeUnreferencedArt(db, useSpecialDayArtDir(), art)
  useSpecialDays()?.refresh()
  setResponseStatus(event, 204)
  return null
})

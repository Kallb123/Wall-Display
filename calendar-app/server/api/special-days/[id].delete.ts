import { overridesFollowingSpecialDay } from '../../schedules/checks'
import { removeUnreferencedArt } from '../../special-days/files'
import { deleteSpecialDay, getSpecialDay } from '../../special-days/store'

// Deletes a special day and answers 204, or 404 if there is no such day. Its art
// files go too, unless a scene or another day (a copy shares them) still uses them.
// A day that a schedule's override follows is a 409 naming the schedule and the override.
export default defineEventHandler((event): null => {
  const id = getRouterParam(event, 'id') ?? ''
  const db = useDb()
  // An override that follows the day would be left with nothing to follow.
  const day = getSpecialDay(db, id)
  const followers = day ? overridesFollowingSpecialDay(useSchedules().get(), id) : []
  if (day && followers.length > 0) throw createError({ statusCode: 409, statusMessage: 'Conflict', message: `Special day "${day.name}" is followed by ${followers.join(', ')}` })
  const art = deleteSpecialDay(db, id)
  if (art === null) throw createError({ statusCode: 404, statusMessage: 'Not Found', message: `Unknown special day "${id}"` })
  removeUnreferencedArt(db, useSpecialDayArtDir(), art)
  useSpecialDays()?.refresh()
  setResponseStatus(event, 204)
  return null
})

import { librarySchedulesUsingLayout } from '../../layouts/checks'
import { deleteLayout, getLayout } from '../../layouts/store'

// Deletes a layout and answers 204, or 404 if there is no such layout. One that
// a library schedule's step shows, or auto brightness shows in a dark room, is a
// 409 naming the use, because deleting it would leave that with nothing to show. A display
// showing it falls back to the month view.
export default defineEventHandler((event): null => {
  const id = getRouterParam(event, 'id') ?? ''
  const db = useDb()
  const layout = getLayout(db, id)
  if (!layout) throw createError({ statusCode: 404, statusMessage: 'Not Found', message: `Unknown layout "${id}"` })

  const { night_action: nightAction, night_layout: nightLayout } = useConfig().policies.auto_brightness
  const uses = [
    ...librarySchedulesUsingLayout(useSchedules().get(), id).map(name => `schedule "${name}"`),
    ...(nightAction === 'night_view' && nightLayout === id ? ['"When the room is dark" on the Displays tab'] : []),
  ]
  if (uses.length > 0) {
    throw createError({ statusCode: 409, statusMessage: 'Conflict', message: `Layout "${layout.name}" is used by ${uses.join(', ')}` })
  }

  // Chosen for a dark room but not in use: the choice goes with the layout.
  if (nightLayout === id) useSettings().updateShared({ set: { night_layout: null } })
  deleteLayout(db, id)
  useLayouts().changed()
  setResponseStatus(event, 204)
  return null
})

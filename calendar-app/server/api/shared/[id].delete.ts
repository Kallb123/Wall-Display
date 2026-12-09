import { SHARED_PHOTO_ID_PATTERN } from '../../../shared/display'

// Deletes a shared photo (PR W.1): out of the table and the folder, out of the Shared
// feed, and off every display's share that holds it (which moves on, or ends if it was
// the last). 400 for an id that isn't one, 404 for one that isn't stored, 204 on success.
// The PIN middleware guards it like every other write.
export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id') ?? ''
  if (!SHARED_PHOTO_ID_PATTERN.test(id)) throw createError({ statusCode: 400, statusMessage: 'Bad Request', message: 'id must be the id of a shared photo' })
  const sharing = useSharing()
  if (!sharing) throw createError({ statusCode: 404, statusMessage: 'Not Found', message: 'Sharing is turned off' })
  if (!await sharing.remove(id)) throw createError({ statusCode: 404, statusMessage: 'Not Found', message: 'No such shared photo' })
  setResponseStatus(event, 204)
  return null
})

import type { PhotoSourceSettings } from '../../../../shared/settings'
import { applyPhotoFeedCreate } from '../../../settings/photos'

// Adds a feed to `photos.feeds`: a named pool of photos from one source, which
// a layout, a schedule or a pool can show by its id.
export default defineEventHandler(async (event): Promise<PhotoSourceSettings> => {
  const body: unknown = await readBody(event)
  saveSettingsChange(raw => applyPhotoFeedCreate(raw, body))
  return readPhotoSourceSettings()
})

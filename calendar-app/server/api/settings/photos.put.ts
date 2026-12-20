import type { PhotoSourceSettings } from '../../../shared/settings'
import { applyPhotoFrame } from '../../settings/photos'

// Sets the photo frame: whether photos of the other shape are left out, the
// cache's size and how videos are made. Makes the `photos` block if there is
// none. The photo service starts again on the new settings.
export default defineEventHandler(async (event): Promise<PhotoSourceSettings> => {
  const body: unknown = await readBody(event)
  saveSettingsChange(raw => applyPhotoFrame(raw, body))
  return readPhotoSourceSettings()
})

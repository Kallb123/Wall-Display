import type { PhotoSourceSettings } from '../../../../shared/settings'
import { applyLocal } from '../../../settings/photos'

// Sets up the local folder, and whether its videos and animations play.
// The photo service starts again and lists it.
export default defineEventHandler(async (event): Promise<PhotoSourceSettings> => {
  const body: unknown = await readBody(event)
  saveSettingsChange(raw => applyLocal(raw, body))
  return readPhotoSourceSettings()
})

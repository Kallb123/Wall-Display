import type { PhotoSourceSettings } from '../../../../shared/settings'
import { applyUnsplash } from '../../../settings/photos'

// Sets up Unsplash: the access key and what it shows. The key left out keeps the saved one.
// The photo service starts again and lists it.
export default defineEventHandler(async (event): Promise<PhotoSourceSettings> => {
  const body: unknown = await readBody(event)
  saveSettingsChange(raw => applyUnsplash(raw, body))
  return readPhotoSourceSettings()
})

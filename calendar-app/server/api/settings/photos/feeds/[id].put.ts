import type { PhotoSourceSettings } from '../../../../../shared/settings'
import { applyPhotoFeedUpdate } from '../../../../settings/photos'

// Replaces a feed of `photos.feeds`. Its id stays.
export default defineEventHandler(async (event): Promise<PhotoSourceSettings> => {
  const id = getRouterParam(event, 'id') ?? ''
  const body: unknown = await readBody(event)
  saveSettingsChange(raw => applyPhotoFeedUpdate(raw, id, body))
  return readPhotoSourceSettings()
})

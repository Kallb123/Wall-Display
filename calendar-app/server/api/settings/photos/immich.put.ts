import type { PhotoSourceSettings } from '../../../../shared/settings'
import { applyImmich } from '../../../settings/photos'

// Sets up Immich: the address, the API key and what it shows. The address and key left out keep the saved ones.
// The photo service starts again and lists it.
export default defineEventHandler(async (event): Promise<PhotoSourceSettings> => {
  const body: unknown = await readBody(event)
  saveSettingsChange(raw => applyImmich(raw, body))
  return readPhotoSourceSettings()
})

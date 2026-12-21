import type { HomeAssistantFeatureSettings } from '../../../shared/settings'

// The weather, the next alarm, kitchen timers, cameras and triggers as they are
// saved, for the Home Assistant tab's forms. A camera's address is never in it, only
// its host and path.
export default defineEventHandler((): HomeAssistantFeatureSettings => readHomeAssistantFeatureSettings())

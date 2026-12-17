import type { PreferencesStatus } from '../../../shared/settings'

// Every editable preference, as the config has it now, for the settings page's
// Displays tab. Reading is open.
export default defineEventHandler((): PreferencesStatus => useSettings().status())

import type { DisplaySetupStatus } from '../../../shared/settings'

// Each display's name, where it starts and its monitor, for the Displays tab's
// Setup panels, with what the forms need to know is set up. No secret is in it.
export default defineEventHandler((): DisplaySetupStatus => readDisplaySetupStatus())

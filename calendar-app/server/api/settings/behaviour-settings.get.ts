import type { BehaviourSettings } from '../../../shared/settings'

// The time zone, the events kept, the button and the brightness curve as they
// are saved, for the Setup tab's forms.
export default defineEventHandler((): BehaviourSettings => readBehaviourSettings())

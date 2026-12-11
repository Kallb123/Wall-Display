import type { PeopleStatus } from '../../../shared/settings'

// Each person's colour and initial: in force, as config.yaml has them, and which
// were changed on the settings page. Only those, the id and the name: no aliases or anything else.
export default defineEventHandler((): PeopleStatus => useSettings().peopleStatus())

import type { PeopleStatus } from '../../../shared/settings'

// Each person's colour and initial, as the config has them now. Only those, the
// id and the name: no aliases or anything else.
export default defineEventHandler((): PeopleStatus => useSettings().peopleStatus())

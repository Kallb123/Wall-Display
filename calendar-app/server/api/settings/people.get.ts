import type { PeopleStatus } from '../../../shared/settings'

// Everyone and every group, as the config has them now: name, aliases, colour
// and initial, and each group's members. Nothing secret is in it.
export default defineEventHandler((): PeopleStatus => readPeopleStatus())

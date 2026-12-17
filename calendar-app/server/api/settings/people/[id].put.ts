import type { PeopleStatus } from '../../../../shared/settings'

// Saves (`set`) a person's colour or initial into the config, and answers with
// everyone's. The change is live: the walls
// reload their events, star chart and special days. 404 for a person who is not
// in the config, and a refused value is a 400 with a message per key as
// `data.fields`, with nothing saved. The PIN middleware already guards every PUT under /api.
export default defineEventHandler(async (event): Promise<PeopleStatus> => {
  const id = getRouterParam(event, 'id') ?? ''
  const body = await readBody<unknown>(event)
  return answeringPreferenceErrors(() => useSettings().updatePerson(id, body))
})

import { isConfigKind } from '../../../shared/config-kinds'
import { configSchema } from '../../schemas/catalogue'

// The JSON Schema of one kind's body (issue 202), such as /api/schemas/tile.
// Reading is open and holds no secret.
export default defineEventHandler((event): Record<string, unknown> => {
  const kind = getRouterParam(event, 'kind') ?? ''
  if (!isConfigKind(kind)) throw createError({ statusCode: 404, statusMessage: 'Not Found', message: `There is no schema called "${kind}"` })
  return configSchema(kind)
})

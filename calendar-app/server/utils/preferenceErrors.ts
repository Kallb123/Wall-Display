import { PreferencesRefusedError, UnknownDisplayError } from '../settings/store'

/** The value a preferences body sets for `key`, if it sets one. The store checks the rest of the body's shape. */
export function preferenceToSet(body: unknown, key: string): unknown {
  if (typeof body !== 'object' || body === null) return undefined
  const set = (body as { set?: unknown }).set
  if (typeof set !== 'object' || set === null) return undefined
  return (set as Record<string, unknown>)[key]
}

/**
 * Runs a preferences save and answers the errors the store throws as the HTTP
 * error they stand for: a refusal is a 400 with the message per key as
 * `data.fields`, an unknown display or person is a 404. Anything else passes through.
 */
export function answeringPreferenceErrors<T>(run: () => T): T {
  try {
    return run()
  } catch (error) {
    if (error instanceof PreferencesRefusedError) {
      throw createError({ statusCode: 400, statusMessage: 'Bad Request', message: error.message, data: { fields: error.fields } })
    }
    if (error instanceof UnknownDisplayError) {
      throw createError({ statusCode: 404, statusMessage: 'Not Found', message: error.message })
    }
    throw error
  }
}

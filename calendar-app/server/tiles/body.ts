import { tileBodySchema } from '../../shared/tiles'
import type { TileBody } from '../../shared/tiles'
import type { ZodType } from 'zod'

/**
 * Checks a body against `schema`. A bad one throws an error whose message names
 * the field first, like `conditions.0.above must …`, which `readValidatedBody`
 * answers as a 400.
 */
export function parseWith<T>(schema: ZodType<T>, what: string): (body: unknown) => T {
  return (body) => {
    const parsed = schema.safeParse(body)
    if (!parsed.success) {
      const issue = parsed.error.issues[0]!
      // A key the schema doesn't know has no path of its own, so name it from the issue.
      if (issue.code === 'unrecognized_keys') throw new Error(`${[...issue.path, issue.keys[0]].join('.')} is not a field of ${what}`)
      throw new Error(`${issue.path.join('.') || what} ${issue.message}`)
    }
    return parsed.data
  }
}

/** Checks the body of a create or an edit of a tile. */
export const parseTileBody: (body: unknown) => TileBody = parseWith(tileBodySchema, 'a tile')

/** The first display a tile names that is not in the config, or undefined if there is none. */
export function unknownDisplay(body: Pick<TileBody, 'displays'>, displayIds: readonly string[]): string | undefined {
  return body.displays?.find(id => !displayIds.includes(id))
}

// What can go wrong with a shared photo, as the route answers it. No imports, so
// anything can use it without pulling in sharp.

/** A share that can't be taken: a bad request (400), no such photo (404), too large (413) or not a picture (415). The message is safe to show. */
export class ShareError extends Error {
  readonly statusCode: 400 | 404 | 413 | 415

  constructor(statusCode: 400 | 404 | 413 | 415, message: string) {
    super(message)
    this.name = 'ShareError'
    this.statusCode = statusCode
  }
}

// One source of truth for the limits: the remote's share sheet checks the same numbers.
export { SHARE_LIMITS } from '../../shared/sharing'

/** The longest side a stored photo has, in pixels. */
export const SHARE_MAX_SIDE = 4096

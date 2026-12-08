import { SourceError } from '../sources/errors'

/**
 * A failed read of the monitor's entity, or a failed service call on it, in
 * Home Assistant. See SourceError: the access token is a secret and so is the
 * address of the Home Assistant server, so no message ever holds either.
 */
export class MonitorError extends SourceError {
  constructor(kind: 'fetch' | 'parse', message: string) {
    super(kind, message)
    this.name = 'MonitorError'
  }
}

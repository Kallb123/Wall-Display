/**
 * Thrown by the schedule store for a request that is well formed but not
 * allowed: a name another schedule already has (409). `server/utils/scheduleErrors.ts`
 * turns it into the HTTP error. Kept free of h3, so the store can be tested alone.
 */
export class ScheduleError extends Error {
  readonly statusCode: 409

  constructor(message: string) {
    super(message)
    this.name = 'ScheduleError'
    this.statusCode = 409
  }
}

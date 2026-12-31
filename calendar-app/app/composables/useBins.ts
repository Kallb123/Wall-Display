import type { ComputedRef, InjectionKey } from 'vue'
import type { EventBin } from '../../shared/types/events'
import type { BinReminder } from '~/utils/bins'

/** The bin days, which the wall's page gives to whatever draws a day's number or today's date. */
export interface WallBins {
  /** By date, `YYYY-MM-DD`. */
  days: ComputedRef<ReadonlyMap<string, EventBin[]>>
  /** What to say this evening, or null. */
  reminder: ComputedRef<BinReminder | null>
}

export const BINS: InjectionKey<WallBins> = Symbol('bins')

/** The bin days of the wall this is on. None outside one. */
export const useBins = (): WallBins => inject(BINS, () => ({ days: computed(() => new Map()), reminder: computed(() => null) }), true)

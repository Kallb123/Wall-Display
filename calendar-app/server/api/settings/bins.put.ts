import type { BinSettings } from '../../../shared/settings'
import { applyBins, binSettings } from '../../settings/bins'

// Replaces the bins with the body's (`BinSettings`). The walls read their events again at once.
export default defineEventHandler(async (event): Promise<BinSettings> => {
  const body = await readBody<unknown>(event)
  saveSettingsChange(raw => applyBins(raw, body))
  return binSettings(useConfig())
})

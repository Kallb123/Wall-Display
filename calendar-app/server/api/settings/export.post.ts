import { z } from 'zod'
import { backupFileName, packBackup, readBackup } from '../../backup/export'
import { piSettingsForBackup } from '../../backup/piSettings'
import { getMqttBridge } from '../../mqtt/state'

// Downloads the backup of this install (issue 207): a zip of the config, the
// settings the database holds and the special day art. A POST, so the PIN
// guards it like any write: the config names every address, and the secrets
// are in it when asked for. Left out, the backup names them, and an install
// it is imported into asks for them. The Pi agents' settings changed from the
// app are in it too, as each agent last published them (issue 219).

const bodySchema = z.strictObject({
  secrets: z.boolean().default(false),
  star_counts: z.boolean().default(false),
}).prefault({})

export default defineEventHandler(async (event) => {
  const parsed = bodySchema.safeParse((await readBody(event).catch(() => undefined)) ?? {})
  if (!parsed.success) throw createError({ statusCode: 400, statusMessage: 'Bad Request', message: 'The body may only say secrets and star_counts, each true or false' })
  const now = new Date()
  const config = useConfig()
  const manifest = readBackup(useDb(), useConfigStore().raw(), parsed.data, now, piSettingsForBackup(getMqttBridge(), config.displays.map(display => display.id)))
  const { zip, missing } = packBackup(manifest, useSpecialDayArtDir())
  if (missing.length > 0) console.warn(`[backup] ${missing.length} art ${missing.length === 1 ? 'file is' : 'files are'} missing from the art folder and left out: ${missing.join(', ')}`)
  setResponseHeaders(event, {
    'content-type': 'application/zip',
    'content-disposition': `attachment; filename="${backupFileName(now)}"`,
    'cache-control': 'no-store',
  })
  return Buffer.from(zip)
})

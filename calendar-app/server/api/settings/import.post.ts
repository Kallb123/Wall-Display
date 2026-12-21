import { z } from 'zod'
import { IMPORT_MODES } from '../../../shared/backup'
import type { ImportPreview } from '../../../shared/backup'
import { sendPiSettings } from '../../backup/piSettings'
import { getMqttBridge } from '../../mqtt/state'
import { applyImport, ImportRefusedError, listArtFiles, planImport, readImportFile, readSettingsState, savedSecrets } from '../../backup/import'

// Imports a backup from the export, or a config.yaml (alone, or zipped with its
// secrets.yaml), issue 207. A multipart form:
//
//   file     the backup zip, the config zip or config.yaml
//   mode     replace (the default) or merge
//   secrets  JSON, { name: value }, for secrets the file has no value for
//   apply    true to save; otherwise only the preview is worked out
//
// It answers the `ImportPreview`. Nothing is saved while the file has problems
// or a secret it needs has no value: asked to apply then, it answers 400 with
// the preview. A POST, so the PIN guards it like any write. Once it is saved,
// the Pi agents' settings in a backup are sent to each agent (issue 219).

const fieldsSchema = z.strictObject({
  mode: z.enum(IMPORT_MODES).default('replace'),
  apply: z.enum(['true', 'false']).default('false'),
  secrets: z.string().default('{}').transform((text, context) => {
    try {
      const value = z.record(z.string(), z.string()).parse(JSON.parse(text))
      return value
    } catch {
      context.addIssue({ code: 'custom', message: 'secrets must be a JSON object of names and values' })
      return z.NEVER
    }
  }),
})

const refuse = (message: string) => createError({ statusCode: 400, statusMessage: 'Bad Request', message })

export default defineEventHandler(async (event): Promise<ImportPreview> => {
  const parts = await readMultipartFormData(event).catch(() => undefined)
  if (!parts) throw refuse('Send the file as a multipart form')
  const file = parts.find(part => part.name === 'file')
  if (!file) throw refuse('Send the file to import as "file"')
  const fields: Record<string, string> = {}
  for (const part of parts) {
    if (part.name && part.name !== 'file') fields[part.name] = part.data.toString('utf8')
  }
  const parsed = fieldsSchema.safeParse(fields)
  if (!parsed.success) throw refuse(`The form may only say mode (${IMPORT_MODES.join(' or ')}), secrets and apply: ${parsed.error.issues.map(issue => issue.message).join('; ')}`)
  const { mode, secrets: given } = parsed.data

  const db = useDb()
  const store = useConfigStore()
  const env = process.env
  let preview: ImportPreview
  let pi: Parameters<typeof sendPiSettings>[1] | undefined
  try {
    const incoming = readImportFile(new Uint8Array(file.data))
    const current = readSettingsState(db, store.raw())
    // The values stay on the server: they are only used to check the config.
    const saved = savedSecrets(db)
    const plan = planImport(current, incoming, {
      mode,
      given,
      saved: name => saved.get(name),
      artOnDisk: listArtFiles(useSpecialDayArtDir()),
      baseDir: store.copy().baseDir,
      env,
    })
    preview = plan.preview
    if (parsed.data.apply !== 'true') return preview
    if (preview.problems.length > 0 || preview.missing_secrets.length > 0) {
      throw createError({ statusCode: 400, statusMessage: 'Bad Request', message: 'The import has problems to fix first', data: preview })
    }
    pi = plan.pi
    const { removedDisplays } = applyImport(db, store, current, plan, useSpecialDayArtDir(), new Date())
    if (removedDisplays.length > 0) console.info(`[backup] the import removed the displays ${removedDisplays.join(', ')}`)
  } catch (error) {
    if (error instanceof ImportRefusedError) throw createError({ statusCode: 400, statusMessage: 'Bad Request', message: error.problems.join('; '), data: { problems: error.problems } })
    throw error
  }

  // Tell everything that reads the library to read it again.
  useLayouts().changed()
  useSchedules().changed()
  useTileLibrary().changed()
  usePhotoPools().changed()
  await useSpecialDays()?.refresh()
  useStars().changed()
  // Last, once the rest is saved: each agent may refuse, or be away, which the answer says but doesn't undo the import.
  const piResults = await sendPiSettings(getMqttBridge(), pi ?? [], mode)
  return { ...preview, applied: true, pi_settings: piResults }
})

<script setup lang="ts">
import { Upload } from 'lucide-vue-next'
import type { ImportMode, ImportPreview, PiSettingsImport } from '../../../shared/backup'
import { importChangeLines, importChangesNothing, piImportLine, refusedImportPreview } from '~/utils/backupImport'
import { requestFailure } from '~/utils/remote'
import { SERVER_UNREACHABLE } from '~/utils/settings'
import '~/assets/setup-editors.css'
import '~/assets/special-days-form.css'

// The import on the System tab's Backup card (issue 207): a backup from the
// export, or a config.yaml (alone, or zipped with its secrets.yaml). The file
// is checked first, and the card shows what it would add, change and take
// away, any problems and the secrets it needs a value for. Nothing is saved
// until Import is pressed, and then it is saved all at once. Replace makes the
// wall what the file holds; merge keeps what the file doesn't have.

const props = defineProps<{ pin: ReturnType<typeof usePinRequest> }>()
const emit = defineEmits<{ imported: [] }>()

const file = ref<File | null>(null)
const mode = ref<ImportMode>('replace')
const preview = ref<ImportPreview | null>(null)
const secrets = ref<Record<string, string>>({})
const busy = ref(false)
const failure = ref<string | null>(null)
const failures = ref<string[]>([])
const done = ref<string | null>(null)
/** How each display's Pi agent settings fared, once applied. */
const piDone = ref<PiSettingsImport[]>([])
const ids = { file: useId(), replace: useId(), merge: useId() }

const lines = computed(() => preview.value ? importChangeLines(preview.value) : [])
const unchanged = computed(() => preview.value !== null && importChangesNothing(preview.value))
const secretsGiven = computed(() => (preview.value?.missing_secrets ?? []).every(name => (secrets.value[name] ?? '').trim() !== ''))
const canApply = computed(() => preview.value !== null && preview.value.problems.length === 0 && secretsGiven.value && !unchanged.value && !busy.value)

function reset() {
  preview.value = null
  failure.value = null
  failures.value = []
  done.value = null
  piDone.value = []
}

function choose(event: Event) {
  file.value = (event.target as HTMLInputElement).files?.[0] ?? null
  secrets.value = {}
  reset()
}

watch(mode, reset)

/** Sends the file: to see what it would do, or to save it. */
async function send(apply: boolean): Promise<void> {
  if (!file.value || busy.value) return
  busy.value = true
  failure.value = null
  failures.value = []
  done.value = null
  piDone.value = []
  const form = new FormData()
  form.append('file', file.value)
  form.append('mode', mode.value)
  form.append('apply', String(apply))
  const typed = Object.fromEntries(Object.entries(secrets.value).filter(([name, value]) => preview.value?.missing_secrets.includes(name) && value.trim() !== ''))
  form.append('secrets', JSON.stringify(typed))
  try {
    const answer = await props.pin.guard(
      headers => $fetch<ImportPreview>('/api/settings/import', { method: 'POST', body: form, headers }),
      () => send(apply),
    )
    if (!answer) return
    preview.value = answer.value
    if (answer.value.applied) {
      done.value = 'Imported. Everything on the wall now comes from the file.'
      piDone.value = answer.value.pi_settings ?? []
      preview.value = null
      file.value = null
      secrets.value = {}
      emit('imported')
    }
  } catch (caught) {
    const { status, message } = requestFailure(caught)
    const data = (caught as { data?: unknown }).data
    const refused = refusedImportPreview(data)
    if (refused) {
      preview.value = refused
      return
    }
    const problems = (data as { data?: { problems?: unknown } } | undefined)?.data?.problems
    if (status === 400 && Array.isArray(problems)) {
      preview.value = null
      failure.value = 'The file can\'t be imported:'
      failures.value = problems.map(String)
      return
    }
    failure.value = status === null ? SERVER_UNREACHABLE : message ?? 'The server couldn\'t read the file'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="se-form" data-testid="backup-import">
    <p class="se-none">
      Bring in a backup from this or another wall, or a <code>config.yaml</code> (on its own, or zipped with its <code>secrets.yaml</code>). The file is checked first, and nothing changes until you press Import.
    </p>
    <div class="sd-field">
      <label :for="ids.file" class="sd-label">File</label>
      <input :id="ids.file" class="file" type="file" accept=".zip,.yaml,.yml,application/zip" data-testid="import-file" @change="choose">
    </div>
    <fieldset class="se-ticks" :disabled="busy">
      <legend class="sd-label">
        What happens to what is here now
      </legend>
      <label class="se-tick" :for="ids.replace">
        <input :id="ids.replace" v-model="mode" type="radio" value="replace" data-testid="import-mode-replace">
        Replace it with the file
      </label>
      <label class="se-tick" :for="ids.merge">
        <input :id="ids.merge" v-model="mode" type="radio" value="merge" data-testid="import-mode-merge">
        Merge: the file's wins, the rest stays
      </label>
    </fieldset>

    <div v-if="preview" class="preview" data-testid="import-preview">
      <p class="se-sub">
        {{ preview.source === 'backup' ? `A backup${preview.exported_at ? ` made ${new Date(preview.exported_at).toLocaleString()}` : ''}` : 'A config.yaml: only the config changes' }}.
      </p>
      <p v-if="unchanged" class="se-none" data-testid="import-unchanged">
        The file holds nothing that isn't here already.
      </p>
      <ul v-else class="changes">
        <li v-for="line in lines" :key="line.kind" :data-testid="`import-change-${line.kind}`">
          <strong>{{ line.label }}:</strong> {{ [line.added && `adds ${line.added}`, line.changed && `changes ${line.changed}`].filter(Boolean).join('; ') }}<span v-if="line.removed" class="removed">{{ line.added || line.changed ? '; ' : '' }}removes {{ line.removed }}</span>
        </li>
      </ul>
      <p v-for="entry in preview.pi_settings ?? []" :key="entry.display_id" class="se-sub" data-testid="import-pi">
        {{ piImportLine(entry).text }}
      </p>
      <SettingsNotice v-if="preview.problems.length > 0" tone="error" data-testid="import-problems">
        Fix these in the file first:
        <ul class="problems">
          <li v-for="problem in preview.problems" :key="problem">
            {{ problem }}
          </li>
        </ul>
      </SettingsNotice>
      <template v-if="preview.missing_secrets.length > 0">
        <p class="se-sub">
          The file names these secrets without their values, and this wall has none for them. Type each one in.
        </p>
        <div v-for="name in preview.missing_secrets" :key="name" class="sd-field">
          <label :for="`import-secret-${name}`" class="sd-label">{{ name }}</label>
          <input :id="`import-secret-${name}`" v-model="secrets[name]" class="sd-input" type="password" autocomplete="off" :data-testid="`import-secret-${name}`">
        </div>
      </template>
    </div>

    <SettingsNotice v-if="failure" tone="error" data-testid="import-error">
      {{ failure }}
      <ul v-if="failures.length > 0" class="problems">
        <li v-for="problem in failures" :key="problem">
          {{ problem }}
        </li>
      </ul>
    </SettingsNotice>
    <SettingsNotice v-if="done" data-testid="import-done">
      {{ done }}
    </SettingsNotice>
    <SettingsNotice v-for="entry in piDone" :key="entry.display_id" :tone="piImportLine(entry).tone" data-testid="import-pi-done">
      {{ piImportLine(entry).text }}
    </SettingsNotice>
    <div class="se-row">
      <SettingsPillButton :disabled="!file || busy" data-testid="import-check" @click="send(false)">
        <AppIcon :icon="Upload" :size="18" />
        {{ busy && !preview ? 'Checking…' : 'Check the file' }}
      </SettingsPillButton>
      <SettingsPillButton v-if="preview" variant="primary" :disabled="!canApply" data-testid="import-apply" @click="send(true)">
        {{ busy ? 'Importing…' : mode === 'replace' ? 'Import, replacing what is here' : 'Import, merging' }}
      </SettingsPillButton>
    </div>
  </div>
</template>

<style scoped>
.file {
  font-size: 16px;
}

.preview {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.changes {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
  font-size: 16px;
}

.removed {
  color: var(--accent-ink);
  font-weight: 700;
}

.problems {
  margin: 6px 0 0;
  padding-left: 20px;
}
</style>

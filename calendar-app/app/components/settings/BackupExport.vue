<script setup lang="ts">
import { Download } from 'lucide-vue-next'
import { requestFailure } from '~/utils/remote'
import { SERVER_UNREACHABLE } from '~/utils/settings'
import '~/assets/setup-editors.css'

// The backup's download on the System tab (issue 207): one zip of the config,
// the layouts, tiles, schedules, special days and scenes with their art, photo
// pools and star chart settings, to bring to another install or to this one
// after a rebuild. The secrets are left out unless asked for, with a warning:
// the file then holds every token and key. The download is a write, so the PIN
// guards it.

const props = defineProps<{ pin: ReturnType<typeof usePinRequest> }>()

const secrets = ref(false)
const starCounts = ref(false)
const busy = ref(false)
const failure = ref<string | null>(null)
const done = ref<string | null>(null)

/** `wallcal-backup-2026-12-20.zip`, by the day here, as the server names it. */
function fileName(): string {
  const now = new Date()
  const pad = (value: number) => String(value).padStart(2, '0')
  return `wallcal-backup-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.zip`
}

/** Hands the browser the file to save. */
function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

async function download() {
  if (busy.value) return
  busy.value = true
  failure.value = null
  done.value = null
  try {
    const answer = await props.pin.guard(
      headers => $fetch<Blob>('/api/settings/export', { method: 'POST', body: { secrets: secrets.value, star_counts: starCounts.value }, headers, responseType: 'blob' }),
      download,
    )
    if (!answer) return
    const name = fileName()
    save(answer.value, name)
    done.value = `Downloaded ${name}.`
  } catch (caught) {
    const { status } = requestFailure(caught)
    failure.value = status === null ? SERVER_UNREACHABLE : 'The server couldn\'t make the backup'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="se-form" data-testid="backup-export">
    <p class="se-none">
      One file with the config, the layouts, tiles, schedules, special days and scenes with their art, photo pools and star chart settings. Synced events, the photo cache and shared photos are left out: the wall fetches those again.
    </p>
    <fieldset class="se-ticks">
      <label class="se-tick">
        <input v-model="starCounts" type="checkbox" data-testid="backup-stars">
        Include the star counts
      </label>
      <label class="se-tick">
        <input v-model="secrets" type="checkbox" data-testid="backup-secrets">
        Include the secrets
      </label>
    </fieldset>
    <SettingsNotice v-if="secrets" data-testid="backup-secrets-warning">
      The file will hold every token, password and key in plain text, and the calendars' private addresses. Keep it somewhere safe. Left out, they are named in the file, and the install it is brought to asks for them.
    </SettingsNotice>
    <SettingsNotice v-if="failure" tone="error" data-testid="backup-error">
      {{ failure }}
    </SettingsNotice>
    <SettingsNotice v-if="done" data-testid="backup-done">
      {{ done }}
    </SettingsNotice>
    <div>
      <SettingsPillButton variant="primary" :disabled="busy" data-testid="backup-download" @click="download">
        <AppIcon :icon="Download" :size="18" />
        {{ busy ? 'Making the backup…' : 'Download backup' }}
      </SettingsPillButton>
    </div>
  </div>
</template>

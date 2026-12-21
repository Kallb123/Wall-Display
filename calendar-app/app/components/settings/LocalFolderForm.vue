<script setup lang="ts">
import type { PhotoSourceSettings } from '../../../shared/settings'
import { sameJson } from '../../../shared/same-json'
import { localBody, localDraftFrom } from '~/utils/photoEditors'
import '~/assets/special-days-form.css'
import '~/assets/setup-editors.css'

// The local folder on the Photos tab (issue 207): a folder of pictures on the
// server, and whether its videos and animations play. A save lists it again.

const props = defineProps<{
  settings: PhotoSourceSettings
  pin: ReturnType<typeof usePinRequest>
}>()

const emit = defineEmits<{ saved: [settings: PhotoSourceSettings] }>()

const saved = computed(() => props.settings.photos?.local ?? null)
const write = useSettingsWrite<PhotoSourceSettings>(props.pin)
const removal = useSettingsWrite<PhotoSourceSettings>(props.pin)
const draft = ref(localDraftFrom(saved.value))
watch(saved, (next) => {
  draft.value = localDraftFrom(next)
})

const dirty = computed(() => saved.value === null ? draft.value.path.trim() !== '' : !sameJson(localBody(draft.value), localBody(localDraftFrom(saved.value))))
const pathId = useId()
const errors = computed(() => write.fieldErrors.value)
const outcome = computed(() => write.outcome.value ?? removal.outcome.value)

async function save() {
  removal.clear()
  await write.run(
    headers => $fetch<PhotoSourceSettings>('/api/settings/photos/local', { method: 'PUT', body: localBody(draft.value), headers }),
    answer => emit('saved', answer),
    'Saved. The folder is listed again.',
  )
}

function discard() {
  draft.value = localDraftFrom(saved.value)
  write.clear()
}

async function turnOff() {
  write.clear()
  await removal.run(
    headers => $fetch<PhotoSourceSettings>('/api/settings/photos/local', { method: 'DELETE', headers }),
    answer => emit('saved', answer),
    'Turned off.',
  )
}
</script>

<template>
  <form class="se-form" aria-label="Local folder" novalidate data-testid="local-form" @submit.prevent="save">
    <div class="sd-field">
      <label :for="pathId" class="sd-label">Folder</label>
      <input :id="pathId" v-model="draft.path" class="sd-input se-mono" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="/photos" :aria-invalid="errors.path !== undefined" data-testid="local-path">
      <p v-if="errors.path" class="sd-error" data-testid="field-error">
        Folder {{ errors.path }}
      </p>
      <p v-else class="sd-hint">
        A folder on the server (in Docker, one mounted into the container). Its subfolders are included.
      </p>
    </div>
    <fieldset class="se-ticks">
      <label class="se-tick">
        <input v-model="draft.videos" type="checkbox" data-testid="local-videos">
        Show videos
      </label>
      <label class="se-tick">
        <input v-model="draft.animations" type="checkbox" data-testid="local-animations">
        Play animations
      </label>
    </fieldset>
    <SettingsNotice v-for="text in [...write.problems.value, ...removal.problems.value]" :key="text" tone="error" data-testid="local-problem">
      {{ text }}
    </SettingsNotice>
    <SettingsNotice v-if="outcome" :tone="outcome.tone" data-testid="local-outcome">
      {{ outcome.text }}
    </SettingsNotice>
    <div class="se-foot">
      <SettingsPreferenceActions class="se-grow" :dirty="dirty" :saving="write.saving.value" @save="save" @discard="discard" />
      <SettingsPillButton v-if="saved" :disabled="removal.saving.value || write.saving.value" data-testid="local-off" @click="turnOff">
        Turn off
      </SettingsPillButton>
    </div>
  </form>
</template>

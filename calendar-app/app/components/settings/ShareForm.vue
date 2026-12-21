<script setup lang="ts">
import type { PhotoSourceSettings } from '../../../shared/settings'
import { sameJson } from '../../../shared/same-json'
import { shareBody, shareDraftFrom } from '~/utils/photoEditors'
import '~/assets/special-days-form.css'
import '~/assets/setup-editors.css'

// Sharing to the wall on the Photos tab (issue 207): photos and videos sent from
// a phone. On or off, how long a share holds the wall, and how much is kept.
// Turning it off is refused while a layout, schedule or pool shows the Shared
// feed; the server says which.

const props = defineProps<{
  settings: PhotoSourceSettings
  pin: ReturnType<typeof usePinRequest>
}>()

const emit = defineEmits<{ saved: [settings: PhotoSourceSettings] }>()

const write = useSettingsWrite<PhotoSourceSettings>(props.pin)
const draft = ref(shareDraftFrom(props.settings.share))
watch(() => props.settings.share, (next) => {
  draft.value = shareDraftFrom(next)
})

const dirty = computed(() => !sameJson(shareBody(draft.value), shareBody(shareDraftFrom(props.settings.share))))
const ids = { hold: useId(), keep: useId(), size: useId(), video: useId() }
const errors = computed(() => write.fieldErrors.value)

async function save() {
  await write.run(
    headers => $fetch<PhotoSourceSettings>('/api/settings/share', { method: 'PUT', body: shareBody(draft.value), headers }),
    answer => emit('saved', answer),
    'Saved.',
  )
}

function discard() {
  draft.value = shareDraftFrom(props.settings.share)
  write.clear()
}
</script>

<template>
  <form class="se-form" aria-label="Sharing" novalidate data-testid="share-form" @submit.prevent="save">
    <label class="se-tick">
      <input v-model="draft.enabled" type="checkbox" data-testid="share-enabled">
      Let phones share photos and videos to the wall
    </label>
    <div class="se-grid">
      <div class="sd-field">
        <label :for="ids.hold" class="sd-label">A share holds the wall for (minutes)</label>
        <input :id="ids.hold" v-model="draft.holdMinutes" class="sd-input" type="number" inputmode="numeric" min="1" max="1440" :aria-invalid="errors.hold_minutes !== undefined" data-testid="share-hold">
        <p v-if="errors.hold_minutes" class="sd-error" data-testid="field-error">
          Holds the wall for {{ errors.hold_minutes }}
        </p>
        <p v-else class="sd-hint">
          Unless the phone says otherwise. From 1 to 1440.
        </p>
      </div>
      <div class="sd-field">
        <label :for="ids.keep" class="sd-label">Keep shared photos for (days)</label>
        <input :id="ids.keep" v-model="draft.keepDays" class="sd-input" type="number" inputmode="numeric" min="0" :aria-invalid="errors.keep_days !== undefined" data-testid="share-keep">
        <p v-if="errors.keep_days" class="sd-error" data-testid="field-error">
          Keep for {{ errors.keep_days }}
        </p>
        <p v-else class="sd-hint">
          0 keeps them for ever.
        </p>
      </div>
      <div class="sd-field">
        <label :for="ids.size" class="sd-label">Most they may take up (MB)</label>
        <input :id="ids.size" v-model="draft.maxMb" class="sd-input" type="number" inputmode="numeric" min="1" :aria-invalid="errors.max_mb !== undefined" data-testid="share-max-mb">
        <p v-if="errors.max_mb" class="sd-error" data-testid="field-error">
          Most they may take up {{ errors.max_mb }}
        </p>
        <p v-else class="sd-hint">
          The oldest are deleted first.
        </p>
      </div>
      <div class="sd-field">
        <label :for="ids.video" class="sd-label">Longest video (seconds)</label>
        <input :id="ids.video" v-model="draft.maxVideoSeconds" class="sd-input" type="number" inputmode="numeric" min="1" max="600" :aria-invalid="errors.max_video_seconds !== undefined" data-testid="share-video">
        <p v-if="errors.max_video_seconds" class="sd-error" data-testid="field-error">
          Longest video {{ errors.max_video_seconds }}
        </p>
        <p v-else class="sd-hint">
          A longer one is refused. From 1 to 600.
        </p>
      </div>
    </div>
    <SettingsNotice v-for="text in write.problems.value" :key="text" tone="error" data-testid="share-problem">
      {{ text }}
    </SettingsNotice>
    <SettingsNotice v-if="write.outcome.value" :tone="write.outcome.value.tone" data-testid="share-outcome">
      {{ write.outcome.value.text }}
    </SettingsNotice>
    <SettingsPreferenceActions :dirty="dirty" :saving="write.saving.value" @save="save" @discard="discard" />
  </form>
</template>

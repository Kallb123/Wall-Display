<script setup lang="ts">
import { ChevronDown } from 'lucide-vue-next'
import type { PhotoSourceSettings } from '../../../shared/settings'
import { sameJson } from '../../../shared/same-json'
import { photoFrameBody, photoFrameDraftFrom } from '~/utils/photoEditors'
import '~/assets/special-days-form.css'
import '~/assets/setup-editors.css'

// The photo frame on the Photos tab (issue 207): how long each photo stays,
// whether photos of the other shape are left out, how big the cache may grow, and how videos are made fit
// to play. The first save makes the config's photos block. The photo service
// starts again on the new settings.

const props = defineProps<{
  settings: PhotoSourceSettings
  pin: ReturnType<typeof usePinRequest>
}>()

const emit = defineEmits<{ saved: [settings: PhotoSourceSettings] }>()

const write = useSettingsWrite<PhotoSourceSettings>(props.pin)
const draft = ref(photoFrameDraftFrom(props.settings.photos))
watch(() => props.settings.photos, (next) => {
  draft.value = photoFrameDraftFrom(next)
})

const dirty = computed(() => props.settings.photos === null || !sameJson(photoFrameBody(draft.value), photoFrameBody(photoFrameDraftFrom(props.settings.photos))))
const ids = { interval: useId(), cache: useId(), seconds: useId(), long: useId(), height: useId() }
const errors = computed(() => write.fieldErrors.value)
const advancedProblem = computed(() => ['cache_max_mb', 'video.max_height', 'video.max_seconds'].some(key => errors.value[key] !== undefined))

async function save() {
  await write.run(
    headers => $fetch<PhotoSourceSettings>('/api/settings/photos', { method: 'PUT', body: photoFrameBody(draft.value), headers }),
    answer => emit('saved', answer),
    'Saved. The photo frame uses it straight away.',
  )
}

function discard() {
  draft.value = photoFrameDraftFrom(props.settings.photos)
  write.clear()
}
</script>

<template>
  <form class="se-form" aria-label="Photo frame" novalidate data-testid="photo-frame-form" @submit.prevent="save">
    <p v-if="!settings.photos" class="se-none" data-testid="photo-frame-off">
      The photo frame isn't set up yet. Save here, or set up a source below, to turn it on.
    </p>
    <div class="se-grid">
      <div class="sd-field">
        <label :for="ids.interval" class="sd-label">Each photo stays for (seconds)</label>
        <input :id="ids.interval" v-model="draft.intervalSeconds" class="sd-input" type="number" inputmode="numeric" min="5" :aria-invalid="errors.interval_seconds !== undefined" data-testid="photo-interval">
        <p v-if="errors.interval_seconds" class="sd-error" data-testid="field-error">
          Each photo stays for {{ errors.interval_seconds }}
        </p>
        <p v-else class="sd-hint">
          At least 5. The same on every display.
        </p>
      </div>
    </div>
    <label class="se-tick">
      <input v-model="draft.matchOrientation" type="checkbox" data-testid="photo-match-orientation">
      Show each display only photos of its own shape
    </label>
    <label class="se-tick">
      <input v-model="draft.loopShort" type="checkbox" data-testid="photo-video-loop">
      Loop a short clip until it is time for the next photo
    </label>
    <SettingsAdvanced about="Cache limit, and the size and length of videos" :problem="advancedProblem">
      <div class="se-grid">
        <div class="sd-field">
          <label :for="ids.cache" class="sd-label">Cache limit (MB)</label>
          <input :id="ids.cache" v-model="draft.cacheMaxMb" class="sd-input" type="number" inputmode="numeric" min="1" :aria-invalid="errors.cache_max_mb !== undefined" data-testid="photo-cache-mb">
          <p v-if="errors.cache_max_mb" class="sd-error" data-testid="field-error">
            Cache limit {{ errors.cache_max_mb }}
          </p>
          <p v-else class="sd-hint">
            The photos are kept rendered. When the cache is full, the ones shown longest ago go first.
          </p>
        </div>
        <div class="sd-field">
          <label :for="ids.height" class="sd-label">Video size (pixels high)</label>
          <input :id="ids.height" v-model="draft.maxHeight" class="sd-input" type="number" inputmode="numeric" min="240" max="2160" step="2" :aria-invalid="errors['video.max_height'] !== undefined" data-testid="photo-video-height">
          <p v-if="errors['video.max_height']" class="sd-error" data-testid="field-error">
            Video size {{ errors['video.max_height'] }}
          </p>
          <p v-else class="sd-hint">
            An even number from 240 to 2160. 1080 suits most walls; less is quicker to make.
          </p>
        </div>
        <div class="sd-field">
          <label :for="ids.seconds" class="sd-label">Longest clip (seconds)</label>
          <input :id="ids.seconds" v-model="draft.maxSeconds" class="sd-input" type="number" inputmode="numeric" min="1" max="600" :aria-invalid="errors['video.max_seconds'] !== undefined" data-testid="photo-video-seconds">
          <p v-if="errors['video.max_seconds']" class="sd-error" data-testid="field-error">
            Longest clip {{ errors['video.max_seconds'] }}
          </p>
        </div>
        <div class="sd-field">
          <label :for="ids.long" class="sd-label">A longer clip is</label>
          <span class="sd-select">
            <select :id="ids.long" v-model="draft.long" class="sd-input" data-testid="photo-video-long">
              <option value="trim">Trimmed</option>
              <option value="skip">Left out</option>
            </select>
            <AppIcon :icon="ChevronDown" :size="20" />
          </span>
        </div>
      </div>
    </SettingsAdvanced>
    <SettingsNotice v-for="text in write.problems.value" :key="text" tone="error" data-testid="photo-frame-problem">
      {{ text }}
    </SettingsNotice>
    <SettingsNotice v-if="write.outcome.value" :tone="write.outcome.value.tone" data-testid="photo-frame-outcome">
      {{ write.outcome.value.text }}
    </SettingsNotice>
    <SettingsPreferenceActions :dirty="dirty" :saving="write.saving.value" @save="save" @discard="discard" />
  </form>
</template>

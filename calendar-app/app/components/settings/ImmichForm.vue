<script setup lang="ts">
import { ChevronDown } from 'lucide-vue-next'
import type { PhotoSourceSettings } from '../../../shared/settings'
import { sameJson } from '../../../shared/same-json'
import { IMMICH_MODE_CHOICES, immichBody, immichDraftFrom } from '~/utils/photoEditors'
import '~/assets/special-days-form.css'
import '~/assets/setup-editors.css'

// Immich on the Photos tab (issue 207): the server's address and API key, and
// what it shows (albums, random photos with filters, or memories). The address
// and key are write-only: blank keeps the saved ones. A save starts the photo
// service again, which lists it. The feeds from Immich take its address and
// key, so it can't be turned off while one does.

const props = defineProps<{
  settings: PhotoSourceSettings
  pin: ReturnType<typeof usePinRequest>
}>()

const emit = defineEmits<{ saved: [settings: PhotoSourceSettings] }>()

const saved = computed(() => props.settings.photos?.immich ?? null)
const write = useSettingsWrite<PhotoSourceSettings>(props.pin)
const removal = useSettingsWrite<PhotoSourceSettings>(props.pin)
const draft = ref(immichDraftFrom(saved.value))
watch(saved, (next) => {
  draft.value = immichDraftFrom(next)
})

const dirty = computed(() => saved.value === null
  ? draft.value.url.trim() !== '' || draft.value.apiKey.text !== ''
  : !sameJson(immichBody(saved.value, draft.value), immichBody(saved.value, immichDraftFrom(saved.value))))
const ids = { url: useId(), mode: useId(), albums: useId(), count: useId(), people: useId(), after: useId(), before: useId(), live: useId() }
const errors = computed(() => write.fieldErrors.value)
const outcome = computed(() => write.outcome.value ?? removal.outcome.value)
const random = computed(() => draft.value.mode === 'random' || (draft.value.mode === '' && draft.value.albumIds.trim() === ''))

async function save() {
  removal.clear()
  await write.run(
    headers => $fetch<PhotoSourceSettings>('/api/settings/photos/immich', { method: 'PUT', body: immichBody(saved.value, draft.value), headers }),
    answer => emit('saved', answer),
    'Saved. Immich is listed again; see the Photos tab for how it went.',
  )
}

function discard() {
  draft.value = immichDraftFrom(saved.value)
  write.clear()
}

async function turnOff() {
  write.clear()
  await removal.run(
    headers => $fetch<PhotoSourceSettings>('/api/settings/photos/immich', { method: 'DELETE', headers }),
    answer => emit('saved', answer),
    'Turned off.',
  )
}
</script>

<template>
  <form class="se-form" aria-label="Immich" novalidate data-testid="immich-form" @submit.prevent="save">
    <div class="se-grid">
      <div class="sd-field">
        <label :for="ids.url" class="sd-label">Address</label>
        <input :id="ids.url" v-model="draft.url" class="sd-input se-mono" type="url" autocomplete="off" autocapitalize="none" spellcheck="false" :placeholder="saved ? 'Blank keeps the saved one' : 'http://immich.local:2283'" :aria-invalid="errors.url !== undefined" data-testid="immich-url">
        <p v-if="errors.url" class="sd-error" data-testid="field-error">
          Address {{ errors.url }}
        </p>
        <p v-else class="sd-hint">
          <template v-if="saved?.where">
            Saved: {{ saved.where }}.
          </template>
          Never shown again.
        </p>
      </div>
      <SettingsSecretField
        v-model="draft.apiKey"
        label="API key"
        name="immich-key"
        :state="saved?.api_key ?? 'not_set'"
        :error="errors.api_key"
        :disabled="write.saving.value"
        hint="Made in Immich under Account Settings, API Keys."
      />
      <div class="sd-field">
        <label :for="ids.mode" class="sd-label">Shows</label>
        <span class="sd-select">
          <select :id="ids.mode" v-model="draft.mode" class="sd-input" data-testid="immich-mode">
            <option v-for="choice in IMMICH_MODE_CHOICES" :key="choice.value" :value="choice.value">{{ choice.label }}</option>
          </select>
          <AppIcon :icon="ChevronDown" :size="20" />
        </span>
        <p v-if="errors.mode" class="sd-error" data-testid="field-error">
          {{ errors.mode }}
        </p>
      </div>
      <div class="sd-field">
        <label :for="ids.albums" class="sd-label">Album ids</label>
        <input :id="ids.albums" v-model="draft.albumIds" class="sd-input se-mono" autocomplete="off" autocapitalize="none" spellcheck="false" :aria-invalid="errors.album_ids !== undefined" data-testid="immich-albums">
        <p v-if="errors.album_ids" class="sd-error" data-testid="field-error">
          Album ids {{ errors.album_ids }}
        </p>
        <p v-else class="sd-hint">
          Separated by commas. An album's id is the end of its address in Immich.
        </p>
      </div>
    </div>
    <div v-if="random" class="se-grid" data-testid="immich-random">
      <div class="sd-field">
        <label :for="ids.count" class="sd-label">Random photos at a time</label>
        <input :id="ids.count" v-model="draft.count" class="sd-input" type="number" inputmode="numeric" min="1" max="1000" :aria-invalid="errors['random.count'] !== undefined" data-testid="immich-count">
        <p v-if="errors['random.count']" class="sd-error" data-testid="field-error">
          Random photos {{ errors['random.count'] }}
        </p>
      </div>
      <div class="sd-field">
        <label :for="ids.people" class="sd-label">Only of these people (ids)</label>
        <input :id="ids.people" v-model="draft.personIds" class="sd-input se-mono" autocomplete="off" autocapitalize="none" spellcheck="false" :aria-invalid="errors['random.person_ids'] !== undefined" data-testid="immich-people">
        <p v-if="errors['random.person_ids']" class="sd-error" data-testid="field-error">
          People {{ errors['random.person_ids'] }}
        </p>
        <p v-else class="sd-hint">
          Separated by commas; blank is everyone.
        </p>
      </div>
      <div class="sd-field">
        <label :for="ids.after" class="sd-label">Taken after</label>
        <input :id="ids.after" v-model="draft.takenAfter" class="sd-input" type="date" :aria-invalid="errors['random.taken_after'] !== undefined" data-testid="immich-after">
        <p v-if="errors['random.taken_after']" class="sd-error" data-testid="field-error">
          Taken after {{ errors['random.taken_after'] }}
        </p>
      </div>
      <div class="sd-field">
        <label :for="ids.before" class="sd-label">Taken before</label>
        <input :id="ids.before" v-model="draft.takenBefore" class="sd-input" type="date" :aria-invalid="errors['random.taken_before'] !== undefined" data-testid="immich-before">
        <p v-if="errors['random.taken_before']" class="sd-error" data-testid="field-error">
          Taken before {{ errors['random.taken_before'] }}
        </p>
      </div>
    </div>
    <div class="se-grid">
      <div class="sd-field">
        <label :for="ids.live" class="sd-label">Live Photos</label>
        <span class="sd-select">
          <select :id="ids.live" v-model="draft.livePhotos" class="sd-input" data-testid="immich-live">
            <option value="still">Show the still</option>
            <option value="motion">Play the motion</option>
          </select>
          <AppIcon :icon="ChevronDown" :size="20" />
        </span>
      </div>
      <fieldset class="se-ticks">
        <label class="se-tick">
          <input v-model="draft.videos" type="checkbox" data-testid="immich-videos">
          Show videos
        </label>
        <label class="se-tick">
          <input v-model="draft.animations" type="checkbox" data-testid="immich-animations">
          Play animations
        </label>
      </fieldset>
    </div>
    <SettingsNotice v-for="text in [...write.problems.value, ...removal.problems.value]" :key="text" tone="error" data-testid="immich-problem">
      {{ text }}
    </SettingsNotice>
    <SettingsNotice v-if="outcome" :tone="outcome.tone" data-testid="immich-outcome">
      {{ outcome.text }}
    </SettingsNotice>
    <div class="se-foot">
      <SettingsPreferenceActions class="se-grow" :dirty="dirty" :saving="write.saving.value" @save="save" @discard="discard" />
      <SettingsPillButton v-if="saved" :disabled="removal.saving.value || write.saving.value" data-testid="immich-off" @click="turnOff">
        Turn off
      </SettingsPillButton>
    </div>
  </form>
</template>

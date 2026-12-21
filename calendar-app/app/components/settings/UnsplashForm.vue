<script setup lang="ts">
import { ChevronDown } from 'lucide-vue-next'
import type { PhotoSourceSettings } from '../../../shared/settings'
import { sameJson } from '../../../shared/same-json'
import { UNSPLASH_ORIENTATION_CHOICES, UNSPLASH_WHAT_CHOICES, unsplashBody, unsplashDraftFrom } from '~/utils/photoEditors'
import '~/assets/special-days-form.css'
import '~/assets/setup-editors.css'

// Unsplash on the Photos tab (issue 207): the access key (write-only), and what
// it shows: a search, some collections or some topics, how many, and how often
// they are listed again. A save starts the photo service again, which lists
// it. The feeds from Unsplash take its key, so it can't be turned off while
// one does.

const props = defineProps<{
  settings: PhotoSourceSettings
  pin: ReturnType<typeof usePinRequest>
}>()

const emit = defineEmits<{ saved: [settings: PhotoSourceSettings] }>()

const saved = computed(() => props.settings.photos?.unsplash ?? null)
const write = useSettingsWrite<PhotoSourceSettings>(props.pin)
const removal = useSettingsWrite<PhotoSourceSettings>(props.pin)
const draft = ref(unsplashDraftFrom(saved.value))
watch(saved, (next) => {
  draft.value = unsplashDraftFrom(next)
})

const dirty = computed(() => saved.value === null
  ? draft.value.accessKey.text !== ''
  : !sameJson(unsplashBody(saved.value, draft.value), unsplashBody(saved.value, unsplashDraftFrom(saved.value))))
const ids = { what: useId(), value: useId(), orientation: useId(), filter: useId(), count: useId(), pick: useId(), refresh: useId() }
const errors = computed(() => write.fieldErrors.value)
const outcome = computed(() => write.outcome.value ?? removal.outcome.value)
const whatError = computed(() => errors.value.query ?? errors.value.collections ?? errors.value.topics ?? Object.entries(errors.value).find(([key]) => /^(collections|topics)\[/.test(key))?.[1])

async function save() {
  removal.clear()
  await write.run(
    headers => $fetch<PhotoSourceSettings>('/api/settings/photos/unsplash', { method: 'PUT', body: unsplashBody(saved.value, draft.value), headers }),
    answer => emit('saved', answer),
    'Saved. Unsplash is listed again; its status above says how it went.',
  )
}

function discard() {
  draft.value = unsplashDraftFrom(saved.value)
  write.clear()
}

async function turnOff() {
  write.clear()
  await removal.run(
    headers => $fetch<PhotoSourceSettings>('/api/settings/photos/unsplash', { method: 'DELETE', headers }),
    answer => emit('saved', answer),
    'Turned off.',
  )
}
</script>

<template>
  <form class="se-form" aria-label="Unsplash" novalidate data-testid="unsplash-form" @submit.prevent="save">
    <SettingsSecretField
      v-model="draft.accessKey"
      label="Access key"
      name="unsplash-key"
      :state="saved?.access_key ?? 'not_set'"
      :error="errors.access_key"
      :disabled="write.saving.value"
      hint="An app's access key, from unsplash.com/developers. A demo key may make 50 requests an hour."
    />
    <div class="se-grid">
      <div class="sd-field">
        <label :for="ids.what" class="sd-label">Shows</label>
        <span class="sd-select">
          <select :id="ids.what" v-model="draft.what" class="sd-input" data-testid="unsplash-what">
            <option v-for="choice in UNSPLASH_WHAT_CHOICES" :key="choice.value" :value="choice.value">{{ choice.label }}</option>
          </select>
          <AppIcon :icon="ChevronDown" :size="20" />
        </span>
      </div>
      <div v-if="draft.what !== 'default'" class="sd-field">
        <label :for="ids.value" class="sd-label">{{ draft.what === 'query' ? 'Search for' : draft.what === 'collections' ? 'Collection ids' : 'Topics' }}</label>
        <input v-if="draft.what === 'query'" :id="ids.value" v-model="draft.query" class="sd-input" autocomplete="off" :aria-invalid="whatError !== undefined" data-testid="unsplash-value">
        <input v-else-if="draft.what === 'collections'" :id="ids.value" v-model="draft.collections" class="sd-input se-mono" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="317099" :aria-invalid="whatError !== undefined" data-testid="unsplash-value">
        <input v-else :id="ids.value" v-model="draft.topics" class="sd-input se-mono" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="nature, travel" :aria-invalid="whatError !== undefined" data-testid="unsplash-value">
        <p v-if="whatError" class="sd-error" data-testid="field-error">
          {{ whatError }}
        </p>
        <p v-else-if="draft.what !== 'query'" class="sd-hint">
          Separated by commas.
        </p>
      </div>
      <div class="sd-field">
        <label :for="ids.orientation" class="sd-label">Shape</label>
        <span class="sd-select">
          <select :id="ids.orientation" v-model="draft.orientation" class="sd-input" data-testid="unsplash-orientation">
            <option v-for="choice in UNSPLASH_ORIENTATION_CHOICES" :key="choice.value" :value="choice.value">{{ choice.label }}</option>
          </select>
          <AppIcon :icon="ChevronDown" :size="20" />
        </span>
      </div>
      <div class="sd-field">
        <label :for="ids.count" class="sd-label">Photos in the pool</label>
        <input :id="ids.count" v-model="draft.count" class="sd-input" type="number" inputmode="numeric" min="1" max="300" :aria-invalid="errors.count !== undefined" data-testid="unsplash-count">
        <p v-if="errors.count" class="sd-error" data-testid="field-error">
          Photos {{ errors.count }}
        </p>
      </div>
      <div class="sd-field">
        <label :for="ids.pick" class="sd-label">At each listing</label>
        <span class="sd-select">
          <select :id="ids.pick" v-model="draft.pick" class="sd-input" data-testid="unsplash-pick">
            <option value="random">Pick new photos</option>
            <option value="fixed">Keep the top photos</option>
          </select>
          <AppIcon :icon="ChevronDown" :size="20" />
        </span>
      </div>
    </div>
    <SettingsAdvanced about="Content filter, and how often it is listed" :problem="errors.refresh_minutes !== undefined">
      <div class="se-grid">
        <div class="sd-field">
          <label :for="ids.filter" class="sd-label">Content filter</label>
          <span class="sd-select">
            <select :id="ids.filter" v-model="draft.contentFilter" class="sd-input" data-testid="unsplash-filter">
              <option value="high">High (safest)</option>
              <option value="low">Low</option>
            </select>
            <AppIcon :icon="ChevronDown" :size="20" />
          </span>
        </div>
        <div class="sd-field">
          <label :for="ids.refresh" class="sd-label">List again every (minutes)</label>
          <input :id="ids.refresh" v-model="draft.refreshMinutes" class="sd-input" type="number" inputmode="numeric" min="10" max="10080" :aria-invalid="errors.refresh_minutes !== undefined" data-testid="unsplash-refresh">
          <p v-if="errors.refresh_minutes" class="sd-error" data-testid="field-error">
            List again every {{ errors.refresh_minutes }}
          </p>
          <p v-else class="sd-hint">
            From 10 minutes to a week.
          </p>
        </div>
      </div>
    </SettingsAdvanced>
    <SettingsNotice v-for="text in [...write.problems.value, ...removal.problems.value]" :key="text" tone="error" data-testid="unsplash-problem">
      {{ text }}
    </SettingsNotice>
    <SettingsNotice v-if="outcome" :tone="outcome.tone" data-testid="unsplash-outcome">
      {{ outcome.text }}
    </SettingsNotice>
    <div class="se-foot">
      <SettingsPreferenceActions class="se-grow" :dirty="dirty" :saving="write.saving.value" @save="save" @discard="discard" />
      <SettingsPillButton v-if="saved" :disabled="removal.saving.value || write.saving.value" data-testid="unsplash-off" @click="turnOff">
        Turn off
      </SettingsPillButton>
    </div>
  </form>
</template>

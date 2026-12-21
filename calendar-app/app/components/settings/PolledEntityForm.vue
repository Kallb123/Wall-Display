<script setup lang="ts">
import type { HomeAssistantFeatureSettings } from '../../../shared/settings'
import { sameJson } from '../../../shared/same-json'
import { polledBody, polledDraftFrom } from '~/utils/setupEditors'
import '~/assets/special-days-form.css'
import '~/assets/setup-editors.css'

// The weather or the next alarm on the Home Assistant tab (issue 207): the Home
// Assistant entity, and how often it is read. A save reads it again at once;
// Turn off takes it off the wall.

const props = defineProps<{
  feature: 'weather' | 'alarm'
  settings: HomeAssistantFeatureSettings
  pin: ReturnType<typeof usePinRequest>
}>()

const emit = defineEmits<{ saved: [settings: HomeAssistantFeatureSettings] }>()

const COPY = {
  weather: { label: 'Weather', entity: 'weather.home', defaultPoll: 600, minPoll: 60, hint: 'A weather entity that can give a daily forecast.' },
  alarm: { label: 'Next alarm', entity: 'sensor.phone_next_alarm', defaultPoll: 300, minPoll: 30, hint: 'A timestamp sensor, such as the companion app\'s next alarm, or an input_datetime with a date.' },
} as const

const copy = computed(() => COPY[props.feature])
const saved = computed(() => props.settings[props.feature])
const write = useSettingsWrite<HomeAssistantFeatureSettings>(props.pin)
const removal = useSettingsWrite<HomeAssistantFeatureSettings>(props.pin)
const draft = ref(polledDraftFrom(saved.value, copy.value.defaultPoll))
watch(saved, (next) => {
  draft.value = polledDraftFrom(next, copy.value.defaultPoll)
})

const dirty = computed(() => saved.value === null ? draft.value.entityId.trim() !== '' : !sameJson(polledBody(draft.value), polledBody(polledDraftFrom(saved.value, copy.value.defaultPoll))))
const ids = { entity: useId(), poll: useId() }
const errors = computed(() => write.fieldErrors.value)

async function save() {
  removal.clear()
  await write.run(
    headers => $fetch<HomeAssistantFeatureSettings>(`/api/settings/${props.feature}`, { method: 'PUT', body: polledBody(draft.value), headers }),
    answer => emit('saved', answer),
    'Saved. The wall reads it straight away.',
  )
}

function discard() {
  draft.value = polledDraftFrom(saved.value, copy.value.defaultPoll)
  write.clear()
}

async function turnOff() {
  write.clear()
  await removal.run(
    headers => $fetch<HomeAssistantFeatureSettings>(`/api/settings/${props.feature}`, { method: 'DELETE', headers }),
    answer => emit('saved', answer),
    'Turned off.',
  )
}
</script>

<template>
  <form class="se-form" :aria-label="copy.label" novalidate :data-testid="`${feature}-form`" @submit.prevent="save">
    <p v-if="!settings.homeassistant" class="se-none" :data-testid="`${feature}-needs-ha`">
      Needs Home Assistant: set it up above first.
    </p>
    <template v-else>
      <div class="sd-field">
        <label :for="ids.entity" class="sd-label">Entity</label>
        <input :id="ids.entity" v-model="draft.entityId" class="sd-input se-mono" autocomplete="off" autocapitalize="none" spellcheck="false" :placeholder="copy.entity" :aria-invalid="errors.entity_id !== undefined" :data-testid="`${feature}-entity`">
        <p v-if="errors.entity_id" class="sd-error" data-testid="field-error">
          Entity {{ errors.entity_id }}
        </p>
        <p v-else class="sd-hint">
          {{ copy.hint }}
        </p>
      </div>
      <SettingsAdvanced about="How often it is read" :problem="errors.poll_seconds !== undefined">
        <div class="sd-field">
          <label :for="ids.poll" class="sd-label">Read every (seconds)</label>
          <input :id="ids.poll" v-model="draft.pollSeconds" class="sd-input" type="number" inputmode="numeric" :min="copy.minPoll" :aria-invalid="errors.poll_seconds !== undefined" :data-testid="`${feature}-poll`">
          <p v-if="errors.poll_seconds" class="sd-error" data-testid="field-error">
            Read every {{ errors.poll_seconds }}
          </p>
          <p v-else class="sd-hint">
            At least {{ copy.minPoll }}. Changes Home Assistant reports come sooner where the token allows it.
          </p>
        </div>
      </SettingsAdvanced>
      <SettingsNotice v-for="text in [...write.problems.value, ...removal.problems.value]" :key="text" tone="error" :data-testid="`${feature}-problem`">
        {{ text }}
      </SettingsNotice>
      <SettingsNotice v-if="write.outcome.value ?? removal.outcome.value" :tone="(write.outcome.value ?? removal.outcome.value)!.tone" :data-testid="`${feature}-outcome`">
        {{ (write.outcome.value ?? removal.outcome.value)!.text }}
      </SettingsNotice>
      <div class="se-foot">
        <SettingsPreferenceActions class="se-grow" :dirty="dirty" :saving="write.saving.value" @save="save" @discard="discard" />
        <SettingsPillButton v-if="saved" :disabled="removal.saving.value || write.saving.value" :data-testid="`${feature}-off`" @click="turnOff">
          Turn off
        </SettingsPillButton>
      </div>
    </template>
  </form>
</template>

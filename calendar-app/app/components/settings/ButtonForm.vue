<script setup lang="ts">
import { ChevronDown } from 'lucide-vue-next'
import type { BehaviourSettings, ButtonUpdate } from '../../../shared/settings'
import { sameJson } from '../../../shared/same-json'
import { buttonActionLabel } from '~/utils/settings'
import { SETUP_BUTTON_ACTIONS, SETUP_GESTURES } from '~/utils/setupEditors'
import '~/assets/special-days-form.css'
import '~/assets/setup-editors.css'

// What each press of the Pi's button does, on the Displays tab (issue 207). The
// presses reach the app over MQTT, which picks up a save at once.

const props = defineProps<{
  settings: BehaviourSettings
  pin: ReturnType<typeof usePinRequest>
}>()

const emit = defineEmits<{ saved: [settings: BehaviourSettings] }>()

const write = useSettingsWrite<BehaviourSettings>(props.pin)
const draft = ref<ButtonUpdate>({ ...props.settings.button })
watch(() => props.settings, (next) => {
  draft.value = { ...next.button }
})

const dirty = computed(() => !sameJson(draft.value, props.settings.button))
const fieldId = (key: string) => `button-${key}`

async function save() {
  await write.run(
    headers => $fetch<BehaviourSettings>('/api/settings/button', { method: 'PUT', body: { ...draft.value }, headers }),
    answer => emit('saved', answer),
    'Saved.',
  )
}

function discard() {
  draft.value = { ...props.settings.button }
  write.clear()
}
</script>

<template>
  <form class="se-form" aria-label="Button" novalidate data-testid="button-form" @submit.prevent="save">
    <div v-for="gesture in SETUP_GESTURES" :key="gesture.key" class="sd-field">
      <label :for="fieldId(gesture.key)" class="sd-label">{{ gesture.label }}</label>
      <span class="sd-select">
        <select :id="fieldId(gesture.key)" v-model="draft[gesture.key]" class="sd-input" :data-testid="`button-${gesture.key}`">
          <option v-for="action in SETUP_BUTTON_ACTIONS" :key="action" :value="action">{{ buttonActionLabel(action) }}</option>
        </select>
        <AppIcon :icon="ChevronDown" :size="20" />
      </span>
      <p v-if="write.fieldErrors.value[gesture.key]" class="sd-error" data-testid="field-error">
        {{ write.fieldErrors.value[gesture.key] }}
      </p>
    </div>
    <p v-if="!settings.mqtt" class="sd-hint" data-testid="button-no-mqtt">
      The button reaches the app over MQTT, which is off.
    </p>
    <SettingsNotice v-for="text in write.problems.value" :key="text" tone="error">
      {{ text }}
    </SettingsNotice>
    <SettingsNotice v-if="write.outcome.value" :tone="write.outcome.value.tone" data-testid="button-outcome">
      {{ write.outcome.value.text }}
    </SettingsNotice>
    <SettingsPreferenceActions :dirty="dirty" :saving="write.saving.value" @save="save" @discard="discard" />
  </form>
</template>

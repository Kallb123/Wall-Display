<script setup lang="ts">
import type { BehaviourSettings, GeneralUpdate } from '../../../shared/settings'
import { knownTimeZones } from '~/utils/setupEditors'
import '~/assets/special-days-form.css'
import '~/assets/setup-editors.css'

// The time zone, on the System tab (issue 207). A save applies at once: the
// walls, the schedules and the calendars follow.

const props = defineProps<{
  settings: BehaviourSettings
  pin: ReturnType<typeof usePinRequest>
}>()

const emit = defineEmits<{ saved: [settings: BehaviourSettings] }>()

const write = useSettingsWrite<BehaviourSettings>(props.pin)
const draft = ref(props.settings.timezone)
watch(() => props.settings, (next) => {
  draft.value = next.timezone
})

const dirty = computed(() => draft.value.trim() !== props.settings.timezone)
const zones = knownTimeZones()
const ids = { zone: useId(), zones: useId() }

async function save() {
  await write.run(
    headers => $fetch<BehaviourSettings>('/api/settings/general', { method: 'PUT', body: { timezone: draft.value.trim() } satisfies GeneralUpdate, headers }),
    answer => emit('saved', answer),
    'Saved. The wall picks it up straight away.',
  )
}

function discard() {
  draft.value = props.settings.timezone
  write.clear()
}
</script>

<template>
  <form class="se-form" aria-label="Time zone" novalidate data-testid="time-zone-form" @submit.prevent="save">
    <div class="sd-field">
      <label :for="ids.zone" class="sd-label">Time zone</label>
      <input
        :id="ids.zone"
        v-model="draft"
        class="sd-input"
        autocomplete="off"
        autocapitalize="none"
        spellcheck="false"
        :list="ids.zones"
        :aria-invalid="write.fieldErrors.value.timezone !== undefined"
        data-testid="time-zone"
      >
      <datalist :id="ids.zones">
        <option v-for="zone in zones" :key="zone" :value="zone" />
      </datalist>
      <p v-if="write.fieldErrors.value.timezone" class="sd-error" data-testid="field-error">
        Time zone {{ write.fieldErrors.value.timezone }}
      </p>
      <p v-else-if="settings.timezone_override" class="sd-hint" data-testid="time-zone-override">
        WALLCAL_TIMEZONE sets {{ settings.timezone_override }}, which is used instead while it is set.
      </p>
      <p v-else class="sd-hint">
        An IANA name such as Europe/London. The wall shows its times in it.
      </p>
    </div>
    <SettingsNotice v-for="text in write.problems.value" :key="text" tone="error">
      {{ text }}
    </SettingsNotice>
    <SettingsNotice v-if="write.outcome.value" :tone="write.outcome.value.tone" data-testid="time-zone-outcome">
      {{ write.outcome.value.text }}
    </SettingsNotice>
    <SettingsPreferenceActions :dirty="dirty" :saving="write.saving.value" @save="save" @discard="discard" />
  </form>
</template>

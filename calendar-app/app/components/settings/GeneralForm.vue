<script setup lang="ts">
import type { BehaviourSettings } from '../../../shared/settings'
import { sameJson } from '../../../shared/same-json'
import { generalBody, generalDraftFrom, knownTimeZones } from '~/utils/setupEditors'
import '~/assets/special-days-form.css'
import '~/assets/setup-editors.css'

// The time zone and the months of events kept, on the Setup tab (issue 207).
// A save applies at once: the walls, the schedules and the calendars follow.

const props = defineProps<{
  settings: BehaviourSettings
  pin: ReturnType<typeof usePinRequest>
}>()

const emit = defineEmits<{ saved: [settings: BehaviourSettings] }>()

const write = useSettingsWrite<BehaviourSettings>(props.pin)
const draft = ref(generalDraftFrom(props.settings))
watch(() => props.settings, (next) => {
  draft.value = generalDraftFrom(next)
})

const dirty = computed(() => !sameJson(generalBody(draft.value), generalBody(generalDraftFrom(props.settings))))
const zones = knownTimeZones()
const ids = { zone: useId(), zones: useId(), back: useId(), ahead: useId() }

async function save() {
  await write.run(
    headers => $fetch<BehaviourSettings>('/api/settings/general', { method: 'PUT', body: generalBody(draft.value), headers }),
    answer => emit('saved', answer),
    'Saved. The wall picks it up straight away.',
  )
}

function discard() {
  draft.value = generalDraftFrom(props.settings)
  write.clear()
}
</script>

<template>
  <form class="se-form" aria-label="Time zone and events kept" novalidate data-testid="general-form" @submit.prevent="save">
    <div class="se-grid">
      <div class="sd-field">
        <label :for="ids.zone" class="sd-label">Time zone</label>
        <input
          :id="ids.zone"
          v-model="draft.timezone"
          class="sd-input"
          autocomplete="off"
          autocapitalize="none"
          spellcheck="false"
          :list="ids.zones"
          :aria-invalid="write.fieldErrors.value.timezone !== undefined"
          data-testid="general-timezone"
        >
        <datalist :id="ids.zones">
          <option v-for="zone in zones" :key="zone" :value="zone" />
        </datalist>
        <p v-if="write.fieldErrors.value.timezone" class="sd-error" data-testid="field-error">
          Time zone {{ write.fieldErrors.value.timezone }}
        </p>
        <p v-else-if="settings.timezone_override" class="sd-hint" data-testid="general-override">
          WALLCAL_TIMEZONE sets {{ settings.timezone_override }}, which is used instead while it is set.
        </p>
        <p v-else class="sd-hint">
          An IANA name such as Europe/London. The wall shows its times in it.
        </p>
      </div>
      <div class="se-row">
        <div class="sd-field">
          <label :for="ids.back" class="sd-label">Months back</label>
          <input :id="ids.back" v-model="draft.monthsBack" class="sd-input" type="number" inputmode="numeric" min="0" max="60" :aria-invalid="write.fieldErrors.value['sync.months_back'] !== undefined" data-testid="general-back">
          <p v-if="write.fieldErrors.value['sync.months_back']" class="sd-error" data-testid="field-error">
            Months back {{ write.fieldErrors.value['sync.months_back'] }}
          </p>
        </div>
        <div class="sd-field">
          <label :for="ids.ahead" class="sd-label">Months ahead</label>
          <input :id="ids.ahead" v-model="draft.monthsAhead" class="sd-input" type="number" inputmode="numeric" min="0" max="60" :aria-invalid="write.fieldErrors.value['sync.months_ahead'] !== undefined" data-testid="general-ahead">
          <p v-if="write.fieldErrors.value['sync.months_ahead']" class="sd-error" data-testid="field-error">
            Months ahead {{ write.fieldErrors.value['sync.months_ahead'] }}
          </p>
        </div>
      </div>
    </div>
    <p class="sd-hint">
      The events kept are the months around this one, 0 to 60 each way. A change syncs every calendar again.
    </p>
    <SettingsNotice v-for="text in write.problems.value" :key="text" tone="error">
      {{ text }}
    </SettingsNotice>
    <SettingsNotice v-if="write.outcome.value" :tone="write.outcome.value.tone" data-testid="general-outcome">
      {{ write.outcome.value.text }}
    </SettingsNotice>
    <SettingsPreferenceActions :dirty="dirty" :saving="write.saving.value" @save="save" @discard="discard" />
  </form>
</template>

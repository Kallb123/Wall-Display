<script setup lang="ts">
import type { BehaviourSettings } from '../../../shared/settings'
import { sameJson } from '../../../shared/same-json'
import { eventsKeptBody, eventsKeptDraftFrom } from '~/utils/setupEditors'
import '~/assets/special-days-form.css'
import '~/assets/setup-editors.css'

// How many months of events are kept, on the Calendars tab (issue 207). A save
// applies at once: every calendar syncs again.

const props = defineProps<{
  settings: BehaviourSettings
  pin: ReturnType<typeof usePinRequest>
}>()

const emit = defineEmits<{ saved: [settings: BehaviourSettings] }>()

const write = useSettingsWrite<BehaviourSettings>(props.pin)
const draft = ref(eventsKeptDraftFrom(props.settings))
watch(() => props.settings, (next) => {
  draft.value = eventsKeptDraftFrom(next)
})

const dirty = computed(() => !sameJson(eventsKeptBody(draft.value), eventsKeptBody(eventsKeptDraftFrom(props.settings))))
const ids = { back: useId(), ahead: useId() }

async function save() {
  await write.run(
    headers => $fetch<BehaviourSettings>('/api/settings/general', { method: 'PUT', body: eventsKeptBody(draft.value), headers }),
    answer => emit('saved', answer),
    'Saved. Every calendar is syncing again.',
  )
}

function discard() {
  draft.value = eventsKeptDraftFrom(props.settings)
  write.clear()
}
</script>

<template>
  <form class="se-form" aria-label="Events kept" novalidate data-testid="events-kept-form" @submit.prevent="save">
    <div class="se-row">
      <div class="sd-field">
        <label :for="ids.back" class="sd-label">Months back</label>
        <input :id="ids.back" v-model="draft.monthsBack" class="sd-input" type="number" inputmode="numeric" min="0" max="60" :aria-invalid="write.fieldErrors.value['sync.months_back'] !== undefined" data-testid="events-kept-back">
        <p v-if="write.fieldErrors.value['sync.months_back']" class="sd-error" data-testid="field-error">
          Months back {{ write.fieldErrors.value['sync.months_back'] }}
        </p>
      </div>
      <div class="sd-field">
        <label :for="ids.ahead" class="sd-label">Months ahead</label>
        <input :id="ids.ahead" v-model="draft.monthsAhead" class="sd-input" type="number" inputmode="numeric" min="0" max="60" :aria-invalid="write.fieldErrors.value['sync.months_ahead'] !== undefined" data-testid="events-kept-ahead">
        <p v-if="write.fieldErrors.value['sync.months_ahead']" class="sd-error" data-testid="field-error">
          Months ahead {{ write.fieldErrors.value['sync.months_ahead'] }}
        </p>
      </div>
    </div>
    <p class="sd-hint">
      The events kept are the months around this one, 0 to 60 each way. A change syncs every calendar again.
    </p>
    <SettingsNotice v-for="text in write.problems.value" :key="text" tone="error">
      {{ text }}
    </SettingsNotice>
    <SettingsNotice v-if="write.outcome.value" :tone="write.outcome.value.tone" data-testid="events-kept-outcome">
      {{ write.outcome.value.text }}
    </SettingsNotice>
    <SettingsPreferenceActions :dirty="dirty" :saving="write.saving.value" @save="save" @discard="discard" />
  </form>
</template>

<script setup lang="ts">
import type { DisplaySetupStatus } from '../../../shared/settings'
import { blankDisplayDraft, displayCreateFrom, displayProblems } from '~/utils/displayEditor'

// "Add display" on the Displays tab: name, an id (suggested from the name, and
// editable until the display is saved: nothing can change it after), which
// display's preferences it starts with, and the same setup a card has. A save
// is applied at once: the control, MQTT and the photos follow the new display
// with no restart.

const props = defineProps<{
  status: DisplaySetupStatus
  pin: ReturnType<typeof usePinRequest>
}>()

const emit = defineEmits<{
  /** The answer, and what to tell the page. */
  saved: [status: DisplaySetupStatus, note: string]
  cancel: []
}>()

const write = useSettingsWrite<DisplaySetupStatus>(props.pin)
const draft = ref(blankDisplayDraft())
/** Add was pressed once: what is missing is shown, and kept up to date as it is filled in. */
const attempted = ref(false)

const ids = computed(() => props.status.displays.map(display => display.id))
const missing = computed(() => attempted.value ? displayProblems(draft.value, ids.value) : {})
const errors = computed(() => ({ ...write.fieldErrors.value, ...missing.value }))

async function add() {
  attempted.value = true
  write.clear()
  if (Object.keys(displayProblems(draft.value, ids.value)).length > 0) return
  const body = displayCreateFrom(draft.value)
  await write.run(
    headers => $fetch<DisplaySetupStatus>('/api/settings/displays', { method: 'POST', body, headers }),
    status => emit('saved', status, `Added ${body.name}. It starts running straight away.`),
    'Added.',
  )
}
</script>

<template>
  <form class="display-add" aria-label="Add display" novalidate data-testid="display-add-form" @submit.prevent="add">
    <SettingsDisplaySetupForm
      v-model="draft"
      :status="status"
      :adding="{ others: status.displays.map(display => ({ id: display.id, name: display.name })) }"
      :errors="errors"
      :disabled="write.saving.value"
      id-prefix="add-display"
    />

    <SettingsNotice v-for="text in write.problems.value" :key="text" tone="error" data-testid="display-add-problem">
      {{ text }}
    </SettingsNotice>
    <SettingsNotice v-if="write.outcome.value?.tone === 'error'" tone="error" data-testid="display-add-outcome">
      {{ write.outcome.value.text }}
    </SettingsNotice>

    <div class="foot">
      <SettingsPillButton variant="primary" type="submit" :disabled="write.saving.value" data-testid="display-add-save">
        {{ write.saving.value ? 'Adding…' : 'Add' }}
      </SettingsPillButton>
      <SettingsPillButton :disabled="write.saving.value" data-testid="display-add-cancel" @click="emit('cancel')">
        Cancel
      </SettingsPillButton>
    </div>
  </form>
</template>

<style scoped>
.display-add {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 20px 24px;
  border-radius: 24px;
  background: var(--bg);
}

.foot {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

@media (max-width: 520px) {
  .display-add {
    padding: 16px;
  }
}
</style>

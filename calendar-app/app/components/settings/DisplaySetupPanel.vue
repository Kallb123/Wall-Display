<script setup lang="ts">
import { Trash2 } from 'lucide-vue-next'
import type { DisplaySetup, DisplaySetupStatus } from '../../../shared/settings'
import { displayBodyFrom, displayDraftDirty, displayDraftFrom, displayProblems, displaySetupSummary } from '~/utils/displayEditor'

// A display's Setup panel on the Displays tab: a section that starts
// closed, with a summary line, and opens the form (name, where it starts, its
// monitor). Remove display asks first, and says what still uses the
// display if the server refuses. A save is applied at once, with no restart.

const props = defineProps<{
  setup: DisplaySetup & { id: string }
  status: DisplaySetupStatus
  pin: ReturnType<typeof usePinRequest>
}>()

const emit = defineEmits<{
  /** The answer, and what to tell the page when this panel is about to go (a display removed). */
  saved: [status: DisplaySetupStatus, note?: string]
}>()

const write = useSettingsWrite<DisplaySetupStatus>(props.pin)
const removal = useSettingsWrite<DisplaySetupStatus>(props.pin)
const open = ref(false)
const draft = ref(displayDraftFrom(props.setup))
const attempted = ref(false)
const confirmRemove = ref(false)

const dirty = computed(() => displayDraftDirty(props.setup, draft.value))
const missing = computed(() => attempted.value ? displayProblems(draft.value, null) : {})
const errors = computed(() => ({ ...write.fieldErrors.value, ...missing.value }))
const summary = computed(() => displaySetupSummary(props.setup))

// The form starts again from what is saved each time it is opened.
watch(open, (now) => {
  if (now) discard()
})

function discard() {
  draft.value = displayDraftFrom(props.setup)
  attempted.value = false
  write.clear()
}

async function save() {
  attempted.value = true
  write.clear()
  if (Object.keys(displayProblems(draft.value, null)).length > 0) return
  const body = displayBodyFrom(draft.value)
  const id = props.setup.id
  await write.run(
    headers => $fetch<DisplaySetupStatus>(`/api/settings/displays/${encodeURIComponent(id)}`, { method: 'PUT', body, headers }),
    (status) => {
      emit('saved', status)
      const saved = status.displays.find(display => display.id === id)
      if (saved) draft.value = displayDraftFrom(saved)
      attempted.value = false
    },
    'Saved. The wall picks it up straight away.',
  )
}

async function remove() {
  confirmRemove.value = false
  const { id, name } = props.setup
  await removal.run(
    headers => $fetch<DisplaySetupStatus>(`/api/settings/displays/${encodeURIComponent(id)}`, { method: 'DELETE', headers }),
    status => emit('saved', status, `Removed ${name}. Its wall and remotes are told it is gone.`),
    'Removed.',
  )
}
</script>

<template>
  <SettingsFold v-model:open="open" title="Setup" name="setup" :summary="summary" data-testid="display-setup">
    <form v-if="open" class="form" :aria-label="`${setup.name} setup`" novalidate data-testid="setup-form" @submit.prevent="save">
      <SettingsDisplaySetupForm
        v-model="draft"
        :status="status"
        :errors="errors"
        :disabled="write.saving.value"
        :id-prefix="`setup-${setup.id}`"
      />

      <SettingsNotice v-for="text in write.problems.value" :key="text" tone="error" data-testid="setup-problem">
        {{ text }}
      </SettingsNotice>
      <SettingsNotice v-if="write.outcome.value" :tone="write.outcome.value.tone" data-testid="setup-outcome">
        {{ write.outcome.value.text }}
      </SettingsNotice>

      <div class="foot">
        <SettingsPreferenceActions :dirty="dirty" :saving="write.saving.value" class="actions" @save="save" @discard="discard" />
      </div>
    </form>

    <SettingsNotice v-for="text in removal.problems.value" :key="text" tone="error" class="removal" data-testid="remove-problem">
      {{ text }}
    </SettingsNotice>
    <SettingsNotice v-if="removal.outcome.value?.tone === 'error'" tone="error" class="removal" data-testid="remove-outcome">
      {{ removal.outcome.value.text }}
    </SettingsNotice>
    <div v-if="open" class="remove">
      <SettingsPillButton :disabled="write.saving.value || removal.saving.value" data-testid="display-remove" @click="confirmRemove = true">
        <AppIcon :icon="Trash2" :size="18" />
        Remove display
      </SettingsPillButton>
    </div>

    <SettingsConfirmDialog
      v-if="confirmRemove"
      :title="`Remove ${setup.name}?`"
      message="Its wall page and remotes stop working, and its stored state is deleted. If a timer, trigger or tile still uses it, you will be told what."
      confirm-label="Remove display"
      tone="danger"
      @confirm="remove"
      @cancel="confirmRemove = false"
    />
  </SettingsFold>
</template>

<style scoped>
.form {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 16px;
}

.actions {
  flex: 1;
}

.remove {
  margin-top: 12px;
}

.removal {
  background: var(--surface);
}
</style>

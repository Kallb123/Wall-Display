<script setup lang="ts">
import { Pencil, Trash2 } from 'lucide-vue-next'
import type { DisplaySetup, DisplaySetupStatus } from '../../../shared/settings'
import { displayBodyFrom, displayDraftDirty, displayDraftFrom, displayProblems, displaySetupSummary } from '~/utils/displayEditor'

// A display's Setup panel on the Displays tab: a summary line, and an Edit
// button that opens the form (name, where it starts, its monitor), as the
// calendar cards do. Remove display asks first, and says what still uses the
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
const bodyId = useId()

const dirty = computed(() => displayDraftDirty(props.setup, draft.value))
const missing = computed(() => attempted.value ? displayProblems(draft.value, null) : {})
const errors = computed(() => ({ ...write.fieldErrors.value, ...missing.value }))
const summary = computed(() => displaySetupSummary(props.setup))

function toggle() {
  open.value = !open.value
  if (open.value) discard()
}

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
  <section class="panel" aria-label="Setup" data-testid="display-setup">
    <div class="head">
      <h3 class="subhead">
        Setup
      </h3>
      <button type="button" class="edit" :aria-expanded="open" :aria-controls="bodyId" data-testid="setup-edit" @click="toggle">
        <AppIcon :icon="Pencil" :size="18" />
        {{ open ? 'Close' : 'Edit' }}
      </button>
    </div>
    <p class="summary" data-testid="setup-summary">
      {{ summary }}
    </p>

    <form v-if="open" :id="bodyId" class="form" :aria-label="`${setup.name} setup`" novalidate data-testid="setup-form" @submit.prevent="save">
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
  </section>
</template>

<style scoped>
.panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 20px 24px;
  border-radius: 24px;
  background: var(--bg);
}

.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.subhead {
  margin: 0;
  font-family: var(--font-display);
  font-size: 22px;
  font-weight: 400;
}

.summary {
  margin: 0;
  overflow-wrap: anywhere;
  color: var(--muted);
  font-size: 15px;
  font-weight: 600;
}

.edit {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  padding: 0 18px;
  border: 2px solid var(--line);
  border-radius: var(--radius-pill);
  background: var(--surface);
  color: var(--text);
  font: inherit;
  font-size: 15px;
  font-weight: 700;
  cursor: pointer;
  touch-action: manipulation;
}

.edit[aria-expanded='true'] {
  border-color: var(--accent);
}

.edit:focus-visible {
  outline: 3px solid var(--accent);
  outline-offset: 2px;
}

.form {
  display: flex;
  flex-direction: column;
  gap: 16px;
  margin-top: 8px;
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
  margin-top: 4px;
}

.removal {
  background: var(--surface);
}

@media (max-width: 520px) {
  .panel {
    padding: 16px;
  }
}
</style>

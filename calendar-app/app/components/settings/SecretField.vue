<script setup lang="ts">
import type { SecretState } from '../../../shared/settings'
import { secretStateLabel } from '~/utils/connections'
import type { SecretDraft } from '~/utils/connections'
import '~/assets/special-days-form.css'

// A write-only value on a form (a token, a password): it says whether one is
// set and where it comes from, never what it is. Replace opens a box for a new
// one; Clear (where the value may be left out) removes it on the next save.
// Where nothing is saved the box is open already. Typing is kept in the
// parent's `modelValue`, so the form can tell what changed.

const props = defineProps<{
  label: string
  state: SecretState
  /** Whether Clear is offered: not for a token that Home Assistant can't do without. */
  clearable?: boolean
  /** The problem the server found with this value, worded to follow the label. */
  error?: string
  /** Where the field's text goes in the DOM id and test ids, such as `ha-token`. */
  name: string
  /** The grey line under the field. */
  hint?: string
  disabled?: boolean
}>()

const draft = defineModel<SecretDraft>({ required: true })

const inputId = useId()
const input = useTemplateRef<HTMLInputElement>('box')

const open = computed(() => props.state === 'not_set' ? draft.value.mode !== 'clear' : draft.value.mode === 'replace')

async function replace() {
  draft.value = { mode: 'replace', text: draft.value.text }
  await nextTick()
  input.value?.focus()
}

function keep() {
  draft.value = { mode: 'keep', text: '' }
}

function clear() {
  draft.value = { mode: 'clear', text: '' }
}

function type(event: Event) {
  draft.value = { ...draft.value, text: (event.target as HTMLInputElement).value }
}
</script>

<template>
  <div class="sd-field secret" :data-testid="`secret-${name}`" :data-state="state">
    <label :for="open ? inputId : undefined" class="sd-label">{{ label }}</label>

    <div v-if="open" class="box">
      <input
        :id="inputId"
        ref="box"
        class="sd-input"
        type="password"
        autocomplete="new-password"
        spellcheck="false"
        :value="draft.text"
        :disabled="disabled"
        :placeholder="state === 'not_set' ? 'Not set' : 'New value'"
        :aria-invalid="error !== undefined"
        :data-testid="`${name}-input`"
        @input="type"
      >
      <SettingsPillButton v-if="state !== 'not_set'" :disabled="disabled" :data-testid="`${name}-cancel`" @click="keep">
        Cancel
      </SettingsPillButton>
    </div>
    <div v-else class="state">
      <p class="words" :data-testid="`${name}-state`">
        <template v-if="draft.mode === 'clear'">
          Will be cleared when you save
        </template>
        <template v-else>
          {{ secretStateLabel(state) }}
        </template>
      </p>
      <div class="buttons">
        <SettingsPillButton v-if="draft.mode === 'clear'" :disabled="disabled" :data-testid="`${name}-undo`" @click="keep">
          Undo
        </SettingsPillButton>
        <template v-else>
          <SettingsPillButton :disabled="disabled" :data-testid="`${name}-replace`" @click="replace">
            Replace
          </SettingsPillButton>
          <SettingsPillButton v-if="clearable && state === 'saved'" :disabled="disabled" :data-testid="`${name}-clear`" @click="clear">
            Clear
          </SettingsPillButton>
        </template>
      </div>
    </div>

    <p v-if="open && state === 'environment'" class="sd-hint" :data-testid="`${name}-env-note`">
      The environment's value is the one in use. Saving here changes only what is stored.
    </p>
    <p v-if="error" class="sd-error" data-testid="field-error">
      {{ label }} {{ error }}
    </p>
    <p v-else-if="hint" class="sd-hint">
      {{ hint }}
    </p>
  </div>
</template>

<style scoped>
.box,
.state {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
}

.box .sd-input {
  flex: 1;
  min-width: 160px;
  width: auto;
}

.state {
  justify-content: space-between;
  min-height: 48px;
}

.words {
  margin: 0;
  min-width: 0;
  overflow-wrap: anywhere;
  font-size: 17px;
  font-weight: 700;
}

.buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.state :deep(.button),
.box :deep(.button) {
  min-height: 44px;
  padding: 0 18px;
}
</style>

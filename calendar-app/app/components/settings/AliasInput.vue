<script setup lang="ts">
import { X } from 'lucide-vue-next'
import { addAliases } from '~/utils/people'
import '~/assets/special-days-form.css'

// The other names a person or group goes by, as chips in a box with a text
// field after them: Enter or a comma adds what was typed, Backspace on an empty
// field takes the last one back, and a chip's × removes it. An alias is not
// added twice (ignoring case). What is typed and not yet added counts when the
// field loses focus, so Save never leaves it behind.

const props = withDefaults(defineProps<{
  label: string
  /** Prefixes the test ids, ids and names, so two of these on a page don't clash. */
  name: string
  /** The server's problem with each alias, by its position. */
  errors?: Record<number, string>
  /** A problem with the list as a whole. */
  error?: string
  hint?: string
  disabled?: boolean
}>(), { errors: () => ({}), error: undefined, hint: undefined, disabled: false })

const aliases = defineModel<string[]>({ required: true })
const text = ref('')
const inputId = useId()

function commit() {
  if (text.value.trim() === '') {
    text.value = ''
    return
  }
  aliases.value = addAliases(aliases.value, text.value)
  text.value = ''
}

function remove(index: number) {
  aliases.value = aliases.value.filter((_, at) => at !== index)
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Enter' || event.key === ',') {
    event.preventDefault()
    commit()
  } else if (event.key === 'Backspace' && text.value === '' && aliases.value.length > 0) {
    remove(aliases.value.length - 1)
  }
}

/** A comma typed or pasted in the middle of the text splits it. */
function onInput() {
  if (text.value.includes(',')) commit()
}

const problems = computed(() => Object.entries(props.errors).map(([index, message]) => ({ index: Number(index), message })))
</script>

<template>
  <div class="sd-field alias-input">
    <label :for="inputId" class="sd-label">{{ label }}</label>
    <div class="box" :class="{ invalid: error !== undefined || problems.length > 0, disabled }">
      <span
        v-for="(alias, index) in aliases"
        :key="alias"
        class="chip"
        :class="{ bad: errors[index] !== undefined }"
        :data-testid="`${name}-chip`"
      >
        {{ alias }}
        <button type="button" class="x" :disabled="disabled" :aria-label="`Remove ${alias}`" :data-testid="`${name}-remove`" @click="remove(index)">
          <AppIcon :icon="X" :size="16" />
        </button>
      </span>
      <input
        :id="inputId"
        v-model="text"
        class="text"
        autocomplete="off"
        spellcheck="false"
        :disabled="disabled"
        :placeholder="aliases.length === 0 ? 'Type a name, then Enter' : 'Add another'"
        :data-testid="`${name}-input`"
        @keydown="onKeydown"
        @input="onInput"
        @blur="commit"
      >
    </div>
    <p v-for="problem in problems" :key="problem.index" class="sd-error" data-testid="field-error">
      "{{ aliases[problem.index] ?? '' }}" {{ problem.message }}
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
.box {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-height: 48px;
  padding: 6px 10px;
  border: 2px solid var(--line);
  border-radius: 16px;
  background: var(--bg);
}

.box:focus-within {
  outline: 3px solid var(--accent);
  outline-offset: 2px;
}

.box.invalid {
  border-color: var(--accent-ink);
}

.box.disabled {
  opacity: 0.6;
}

.chip {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  min-height: 36px;
  padding: 0 4px 0 14px;
  border-radius: var(--radius-pill);
  background: var(--surface);
  font-size: 16px;
  font-weight: 700;
}

.chip.bad {
  outline: 2px solid var(--accent-ink);
}

.x {
  display: inline-grid;
  place-items: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: none;
  color: var(--muted);
  cursor: pointer;
  touch-action: manipulation;
}

.x:focus-visible {
  outline: 3px solid var(--accent);
}

.text {
  flex: 1;
  min-width: 140px;
  min-height: 36px;
  padding: 0 6px;
  border: 0;
  background: none;
  color: var(--text);
  font: inherit;
  font-size: 17px;
  font-weight: 600;
}

.text:focus-visible {
  outline: none;
}

.text::placeholder {
  color: var(--muted);
  opacity: 0.8;
}
</style>

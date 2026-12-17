<script setup lang="ts">
// One preference in the Displays tab's forms: its label, the control (the
// slot), and beneath it a hint and the server's message if it refused the
// value.
defineProps<{
  label: string
  /** The id of the control the label names. Leave out for a group, which is named by `labelId`. */
  labelFor?: string
  labelId?: string
  hint?: string | null
  error?: string | null
  /** The key, for test ids. */
  name: string
  /** Whose form it is (a display's id or `shared`), so the ids of the hint and error are unique on the page. */
  scope: string
}>()
</script>

<template>
  <div class="sd-field" :data-pref="name">
    <span class="sd-label">
      <label v-if="labelFor" :for="labelFor">{{ label }}</label>
      <span v-else :id="labelId">{{ label }}</span>
    </span>
    <slot />
    <p v-if="hint" :id="`pref-${scope}-${name}-hint`" class="sd-hint">
      {{ hint }}
    </p>
    <p v-if="error" :id="`pref-${scope}-${name}-error`" class="sd-error" data-testid="field-error">
      {{ error }}
    </p>
  </div>
</template>

<script setup lang="ts">
import { Braces, SlidersHorizontal } from 'lucide-vue-next'
import type { EditorMode } from '~/composables/useEditorMode'

// Form or code (issue 202): the switch at the top of each of the settings
// page's editors. Both edit the same draft, so it can be flipped at any time
// without losing anything.
const mode = defineModel<EditorMode>({ required: true })
</script>

<template>
  <div class="switch" role="group" aria-label="Edit with" data-testid="editor-mode">
    <button type="button" class="choice" :aria-pressed="mode === 'form'" data-testid="editor-mode-form" @click="mode = 'form'">
      <AppIcon :icon="SlidersHorizontal" :size="18" />
      Form
    </button>
    <button type="button" class="choice" :aria-pressed="mode === 'code'" data-testid="editor-mode-code" @click="mode = 'code'">
      <AppIcon :icon="Braces" :size="18" />
      Code
    </button>
  </div>
</template>

<style scoped>
.switch {
  display: inline-flex;
  flex: none;
  gap: 2px;
  padding: 3px;
  border-radius: var(--radius-pill);
  background: var(--bg);
}

.choice {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 38px;
  padding: 0 14px;
  border: 0;
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--muted);
  font: inherit;
  font-size: 14px;
  font-weight: 700;
  cursor: pointer;
  touch-action: manipulation;
}

.choice[aria-pressed='true'] {
  background: var(--accent);
  color: var(--on-accent);
}

.choice:focus-visible {
  outline: 3px solid var(--accent);
  outline-offset: 2px;
}
</style>

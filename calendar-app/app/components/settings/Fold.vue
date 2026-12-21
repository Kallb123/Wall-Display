<script setup lang="ts">
import { Pencil } from 'lucide-vue-next'

// A section of a settings card that starts closed: its name, a line that says
// what is set, and an Edit button that opens it (the slot). What is inside
// stays on the page while it is closed, only hidden, so a form keeps what was
// typed into it; `unsaved` says so on the closed section.
// Its class names are its own: a page's scoped styles reach a child's root.

defineProps<{
  title: string
  /** Names it for the tests: `<name>-edit` and `<name>-summary`. */
  name: string
  summary?: string
  unsaved?: boolean
}>()

const open = defineModel<boolean>('open', { default: false })
const bodyId = useId()
</script>

<template>
  <section class="fold" :aria-label="title">
    <div class="fold-head">
      <div class="fold-text">
        <h3 class="fold-title">
          {{ title }}
        </h3>
        <p v-if="summary" class="fold-summary" :data-testid="`${name}-summary`">
          {{ summary }}
        </p>
        <p v-if="unsaved && !open" class="fold-unsaved" :data-testid="`${name}-unsaved`">
          Unsaved changes
        </p>
      </div>
      <button type="button" class="fold-edit" :aria-expanded="open" :aria-controls="bodyId" :aria-label="`${open ? 'Close' : 'Edit'} ${title}`" :data-testid="`${name}-edit`" @click="open = !open">
        <AppIcon :icon="Pencil" :size="18" />
        {{ open ? 'Close' : 'Edit' }}
      </button>
    </div>
    <div v-show="open" :id="bodyId" class="fold-body">
      <slot />
    </div>
  </section>
</template>

<style scoped>
.fold {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 20px 24px;
  border-radius: 24px;
  background: var(--bg);
}

.fold-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.fold-text {
  min-width: 0;
}

.fold-title {
  margin: 0;
  font-family: var(--font-display);
  font-size: 22px;
  font-weight: 400;
}

.fold-summary,
.fold-unsaved {
  margin: 6px 0 0;
  overflow-wrap: anywhere;
  color: var(--muted);
  font-size: 15px;
  font-weight: 600;
}

.fold-unsaved {
  color: var(--accent-ink);
  font-weight: 700;
}

.fold-edit {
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

.fold-edit[aria-expanded='true'] {
  border-color: var(--accent);
}

.fold-edit:focus-visible {
  outline: 3px solid var(--accent);
  outline-offset: 2px;
}

@media (max-width: 520px) {
  .fold {
    padding: 16px;
  }
}
</style>

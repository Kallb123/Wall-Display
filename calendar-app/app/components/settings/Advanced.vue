<script setup lang="ts">
import { ChevronDown } from 'lucide-vue-next'

// The settings of a form that are rarely changed (issue 236), folded away under
// "Advanced", with a few words on what is in there. It opens by itself when
// the server refuses one of them, so the message is never out of sight.

const props = defineProps<{
  /** What is inside, in a few words. */
  about: string
  /** One of the fields inside was refused. */
  problem?: boolean
}>()

const open = ref(false)
watch(() => props.problem, (now) => {
  if (now) open.value = true
})
</script>

<template>
  <details class="advanced" :open="open" data-testid="advanced" @toggle="open = ($event.target as HTMLDetailsElement).open">
    <summary class="advanced-summary" data-testid="advanced-toggle">
      <AppIcon :icon="ChevronDown" :size="20" class="advanced-chevron" />
      <span>Advanced</span>
      <span class="advanced-about">{{ about }}</span>
    </summary>
    <div class="advanced-body">
      <slot />
    </div>
  </details>
</template>

<style scoped>
.advanced {
  border-top: 2px solid var(--line);
}

.advanced-summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 8px;
  min-height: 48px;
  padding-top: 8px;
  font-size: 16px;
  font-weight: 700;
  cursor: pointer;
  list-style: none;
  touch-action: manipulation;
}

.advanced-summary::-webkit-details-marker {
  display: none;
}

.advanced-summary:focus-visible {
  border-radius: 12px;
  outline: 3px solid var(--accent);
  outline-offset: 2px;
}

.advanced-chevron {
  flex: none;
  transform: rotate(-90deg);
}

.advanced[open] .advanced-chevron {
  transform: none;
}

.advanced-about {
  color: var(--muted);
  font-size: 15px;
  font-weight: 600;
}

.advanced-body {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding-top: 8px;
}
</style>

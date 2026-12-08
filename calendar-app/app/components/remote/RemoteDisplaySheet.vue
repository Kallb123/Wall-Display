<script setup lang="ts">
import { Check, X } from 'lucide-vue-next'

// The display switcher's sheet: every display by name, with the one this remote is
// for marked. A pick is only a request (`pick`); the page goes to that display.

const props = defineProps<{
  displays: { id: string, name: string }[]
  /** The display this remote is for. */
  currentId: string
}>()

const emit = defineEmits<{
  pick: [id: string]
  close: []
}>()

const list = useTemplateRef<HTMLElement>('list')

// The focus starts on the current display, so Enter or Space alone closes the sheet.
onMounted(() => {
  const current = list.value?.querySelector<HTMLElement>('[aria-current="true"]')
  ;(current ?? list.value?.querySelector<HTMLElement>('button'))?.focus()
})

function choose(id: string) {
  if (id === props.currentId) emit('close')
  else emit('pick', id)
}
</script>

<template>
  <div class="scrim" data-testid="display-sheet" @click.self="emit('close')">
    <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="display-sheet-title" @keydown.esc="emit('close')">
      <header class="sheet-head">
        <h2 id="display-sheet-title" class="sheet-title">
          Switch display
        </h2>
        <button type="button" class="dismiss" aria-label="Close" data-testid="display-close" @click="emit('close')">
          <AppIcon :icon="X" :size="22" />
        </button>
      </header>
      <ul ref="list" class="choices">
        <li v-for="display in displays" :key="display.id">
          <button
            type="button"
            class="choice"
            :aria-current="display.id === currentId ? 'true' : undefined"
            :data-testid="`display-choice-${display.id}`"
            @click="choose(display.id)"
          >
            <span class="choice-name">{{ display.name }}</span>
            <AppIcon v-if="display.id === currentId" :icon="Check" :size="22" />
          </button>
        </li>
      </ul>
    </div>
  </div>
</template>

<style scoped src="../../assets/remote-base.css"></style>
<style scoped src="../../assets/remote-sheet.css"></style>

<style scoped>
.scrim {
  z-index: 5;
}

.sheet-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.choices {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 60dvh;
  margin: 0;
  padding: 0;
  overflow-y: auto;
  list-style: none;
}

.choice {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  box-sizing: border-box;
  width: 100%;
  min-height: 56px;
  padding: 0 20px;
  border-radius: 999px;
  background: var(--bg);
  font-size: 18px;
  font-weight: 700;
  text-align: left;
}

.choice[aria-current='true'] {
  background: var(--accent);
  color: var(--on-accent);
}

.choice-name {
  min-width: 0;
  overflow-wrap: anywhere;
}
</style>

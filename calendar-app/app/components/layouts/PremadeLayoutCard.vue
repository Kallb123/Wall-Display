<script setup lang="ts">
import { ChevronDown, Copy, Monitor } from 'lucide-vue-next'
import type { PremadeLayout } from '../../../shared/premade-layouts'
import LayoutPreview from './LayoutPreview.vue'
import '~/assets/special-days-form.css'

// A pre-made layout, where the editor is for a layout of the user's own. There
// is nothing to edit: it shows both arrangements, puts the layout on a wall,
// and makes the copy that can be changed. The manager owns the requests.

const props = withDefaults(defineProps<{
  layout: PremadeLayout
  /** The action in progress, so the buttons rest. */
  busy?: string | null
  /** The displays the layout can be put on. */
  displays?: readonly { id: string, name: string }[]
}>(), { busy: null, displays: () => [] })

const emit = defineEmits<{
  duplicate: []
  show: [displayId: string]
}>()

const pickedDisplay = ref('')
const target = computed(() => props.displays.find(display => display.id === pickedDisplay.value) ?? props.displays[0] ?? null)
</script>

<template>
  <SettingsCard data-testid="premade-layout">
    <h3 class="title">
      {{ layout.name }}
    </h3>
    <p class="text">
      {{ layout.description }}
    </p>
    <div class="pictures">
      <LayoutPreview :arrangement="layout.landscape" class="landscape-picture" />
      <LayoutPreview :arrangement="layout.portrait" orientation="portrait" class="portrait-picture" />
    </div>
    <p class="sd-hint">
      A pre-made layout stays as it is. To change it, make a copy and edit that.
    </p>
    <div class="buttons">
      <SettingsPillButton variant="primary" :disabled="busy !== null" data-testid="premade-copy" @click="emit('duplicate')">
        <AppIcon :icon="Copy" :size="20" />
        Make a copy
      </SettingsPillButton>
      <div v-if="displays.length > 0" class="show">
        <span v-if="displays.length > 1" class="sd-select">
          <select :value="target?.id" class="sd-input" aria-label="Show on" data-testid="show-display" @change="pickedDisplay = ($event.target as HTMLSelectElement).value">
            <option v-for="display in displays" :key="display.id" :value="display.id">
              {{ display.name }}
            </option>
          </select>
          <AppIcon :icon="ChevronDown" :size="22" />
        </span>
        <SettingsPillButton :disabled="busy !== null || target === null" data-testid="layout-show" @click="target && emit('show', target.id)">
          <AppIcon :icon="Monitor" :size="20" />
          Show on {{ displays.length > 1 ? 'wall' : target?.name }}
        </SettingsPillButton>
      </div>
    </div>
  </SettingsCard>
</template>

<style scoped>
.title {
  margin: 0;
  font-family: var(--font-display);
  font-size: 26px;
  font-weight: 400;
}

.text {
  margin: 0;
  color: var(--muted);
  font-size: 17px;
  font-weight: 500;
}

.pictures {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 20px;
}

/* Two walls of one size, one of them on its side: the widths are as 16 to 9. */
.landscape-picture {
  flex: 16 1 0;
  min-width: 0;
  max-width: 480px;
}

.portrait-picture {
  flex: 9 1 0;
  min-width: 0;
  max-width: 270px;
}

.buttons,
.show {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
}
</style>

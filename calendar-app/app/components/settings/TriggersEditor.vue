<script setup lang="ts">
import { Plus } from 'lucide-vue-next'
import type { HomeAssistantFeatureSettings } from '../../../shared/settings'
import { commandLabel, displayNames, triggerWhenLabel } from '~/utils/settings'
import { triggerWhenSummary } from '~/utils/setupEditors'
import '~/assets/setup-editors.css'

// The triggers on the Home Assistant tab (issue 207): something in Home Assistant the
// wall acts on. Add, edit and remove, each saved and listened for at once.

const props = defineProps<{
  settings: HomeAssistantFeatureSettings
  pin: ReturnType<typeof usePinRequest>
}>()

const emit = defineEmits<{ saved: [settings: HomeAssistantFeatureSettings] }>()

const openId = ref<string | null>(null)
const note = ref<string | null>(null)
const { nameOf } = useLayoutLibrary()
const layoutName = (layout: string) => nameOf({ view: 'custom', layout })
const cameraName = (id: string) => props.settings.cameras.find(camera => camera.id === id)?.name ?? id

function toggle(id: string) {
  openId.value = openId.value === id ? null : id
  note.value = null
}

function saved(settings: HomeAssistantFeatureSettings, text?: string) {
  emit('saved', settings)
  if (text) {
    openId.value = null
    note.value = text
  }
}
</script>

<template>
  <div class="se-form" data-testid="triggers-editor">
    <p v-if="!settings.homeassistant" class="se-none" data-testid="triggers-needs-ha">
      Needs Home Assistant: set it up above first.
    </p>
    <p v-else-if="settings.triggers.length === 0 && openId !== 'new'" class="se-none" data-testid="setup-no-triggers">
      No triggers are set up.
    </p>
    <ul v-if="settings.triggers.length" class="se-list">
      <li v-for="trigger in settings.triggers" :key="trigger.id" data-testid="setup-trigger">
        <div class="se-item">
          <div class="se-item-text">
            <span class="se-item-title"><code class="se-id">{{ trigger.id }}</code></span>
            <span class="se-sub" data-testid="setup-trigger-when">When {{ triggerWhenLabel(triggerWhenSummary(trigger.when)) }}, on {{ displayNames(trigger.displays ?? null, settings.displays) }}</span>
            <span class="se-sub" data-testid="setup-trigger-actions">{{ trigger.actions.map(action => commandLabel(action, cameraName, layoutName)).join(' · ') }}</span>
          </div>
          <SettingsPillButton :aria-expanded="openId === trigger.id" data-testid="trigger-edit" @click="toggle(trigger.id)">
            {{ openId === trigger.id ? 'Close' : 'Edit' }}
          </SettingsPillButton>
        </div>
        <SettingsTriggerForm v-if="openId === trigger.id" :key="trigger.id" :trigger="trigger" :settings="settings" :pin="pin" class="open-form" @saved="saved" />
      </li>
    </ul>
    <SettingsNotice v-if="note" data-testid="triggers-note">
      {{ note }}
    </SettingsNotice>
    <template v-if="settings.homeassistant">
      <SettingsTriggerForm v-if="openId === 'new'" :trigger="null" :settings="settings" :pin="pin" @saved="saved" @cancel="openId = null" />
      <div v-else>
        <SettingsPillButton data-testid="trigger-add-open" @click="toggle('new')">
          <AppIcon :icon="Plus" :size="18" />
          Add trigger
        </SettingsPillButton>
      </div>
    </template>
  </div>
</template>

<style scoped>
.open-form {
  margin-bottom: 16px;
}
</style>

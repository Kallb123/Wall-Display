<script setup lang="ts">
import { Plus } from 'lucide-vue-next'
import type { HomeAssistantFeatureSettings } from '../../../shared/settings'
import { cameraKindLabel } from '~/utils/settings'
import '~/assets/setup-editors.css'

// The cameras on the Home Assistant tab (issue 207): feeds the wall can show over its
// view, from a trigger or the remote. Add, edit and remove, each saved at once.

defineProps<{
  settings: HomeAssistantFeatureSettings
  pin: ReturnType<typeof usePinRequest>
}>()

const emit = defineEmits<{ saved: [settings: HomeAssistantFeatureSettings] }>()

/** The camera being edited, `new` for the form that adds one, or nothing. */
const openId = ref<string | null>(null)
const note = ref<string | null>(null)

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
  <div class="se-form" data-testid="cameras-editor">
    <p v-if="settings.cameras.length === 0 && openId !== 'new'" class="se-none" data-testid="setup-no-cameras">
      No cameras are set up.
    </p>
    <ul v-if="settings.cameras.length" class="se-list">
      <li v-for="camera in settings.cameras" :key="camera.id" data-testid="setup-camera">
        <div class="se-item">
          <div class="se-item-text">
            <span class="se-item-title">{{ camera.name ?? camera.id }} <code class="se-id">{{ camera.id }}</code></span>
            <span class="se-sub">{{ cameraKindLabel(camera.shown_as) }}<template v-if="camera.where"> · {{ camera.where }}</template></span>
          </div>
          <SettingsPillButton :aria-expanded="openId === camera.id" data-testid="camera-edit" @click="toggle(camera.id)">
            {{ openId === camera.id ? 'Close' : 'Edit' }}
          </SettingsPillButton>
        </div>
        <SettingsCameraForm v-if="openId === camera.id" :key="camera.id" :camera="camera" :pin="pin" class="open-form" @saved="saved" />
      </li>
    </ul>
    <SettingsNotice v-if="note" data-testid="cameras-note">
      {{ note }}
    </SettingsNotice>
    <SettingsCameraForm v-if="openId === 'new'" :camera="null" :pin="pin" @saved="saved" @cancel="openId = null" />
    <div v-else>
      <SettingsPillButton data-testid="camera-add-open" @click="toggle('new')">
        <AppIcon :icon="Plus" :size="18" />
        Add camera
      </SettingsPillButton>
    </div>
  </div>
</template>

<style scoped>
.open-form {
  margin-bottom: 16px;
}
</style>

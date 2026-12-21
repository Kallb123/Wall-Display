<script setup lang="ts">
import type { ConnectionSettings, ConnectionsStatus } from '../../../shared/settings'
import { SERVER_UNREACHABLE, homeAssistantChip, mqttChip } from '~/utils/settings'

// Home Assistant (on its own tab), MQTT and the PIN (on the System tab): the
// ones in `show`, in this order: the PIN, Home Assistant, MQTT. Loaded
// from GET /api/settings/connection-settings (which never holds a secret) and
// saved by their own routes. A save is applied at once by the server, so the
// links beside the names are polled often, to show them reconnect. One PIN
// dialog serves them all.

defineProps<{ show: ('homeassistant' | 'mqtt' | 'pin')[] }>()

const emit = defineEmits<{ saved: [] }>()

const settings = ref<ConnectionSettings | null>(null)
const failed = ref(false)

const pin = usePinRequest(SERVER_UNREACHABLE)
const { data: status, reload: reloadStatus } = usePolledFetch<ConnectionsStatus>('/api/settings/connections', 4_000)

onMounted(async () => {
  try {
    settings.value = await $fetch<ConnectionSettings>('/api/settings/connection-settings')
  } catch {
    failed.value = true
  }
})

function saved(next: ConnectionSettings) {
  settings.value = next
  emit('saved')
  void reloadStatus()
  // The link takes a moment to come up: look again as it does.
  setTimeout(reloadStatus, 1500)
}

const haChip = computed(() => status.value ? homeAssistantChip(status.value.homeassistant) : null)
const brokerChip = computed(() => status.value ? mqttChip(status.value.mqtt) : null)
</script>

<template>
  <div class="connections" data-testid="connections-editor">
    <p v-if="failed" class="failed" data-testid="connections-failed">
      {{ SERVER_UNREACHABLE }}
    </p>
    <p v-else-if="!settings" class="failed" data-testid="connections-loading">
      Loading&hellip;
    </p>
    <template v-else>
      <SettingsPinConnection v-if="show.includes('pin')" :state="settings.pin" :pin="pin" @saved="saved" />
      <SettingsHomeAssistantConnection v-if="show.includes('homeassistant')" :saved="settings.homeassistant" :chip="haChip" :pin="pin" @saved="saved" />
      <SettingsMqttConnection v-if="show.includes('mqtt')" :saved="settings.mqtt" :chip="brokerChip" :pin="pin" @saved="saved" />
    </template>

    <SettingsPinDialog
      v-if="pin.pinNeeded.value"
      :message="pin.pinMessage.value"
      :checking="pin.checkingPin.value"
      @submit="pin.submitPin"
      @cancel="pin.cancelPin"
    />
  </div>
</template>

<style scoped>
.connections {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.failed {
  margin: 0;
  color: var(--muted);
  font-size: 16px;
  font-weight: 600;
}
</style>

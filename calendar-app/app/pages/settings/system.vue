<script setup lang="ts">
import { WifiOff } from 'lucide-vue-next'
import type { BehaviourSettings } from '../../../shared/settings'
import { SERVER_UNREACHABLE } from '~/utils/settings'
import '~/assets/settings-cards.css'

// The System tab: what the whole install rests on. The PIN, the MQTT broker
// (the link to the Pi and to Home Assistant's own entities), the time zone, and
// the backup, which downloads everything as a zip and brings one (or a
// config.yaml) in, after which the cards load again.

useHead({ title: 'System · Settings' })

const { data: behaviour, failed, load } = useSettingsRead<BehaviourSettings>('/api/settings/behaviour-settings')

/** Bumped after an import, so the cards that load their own settings start again. */
const generation = ref(0)

async function reload() {
  await load()
  generation.value += 1
}

const pin = usePinRequest(SERVER_UNREACHABLE)
</script>

<template>
  <div class="sc-stack" data-testid="system-page">
    <p class="sc-intro">
      The PIN, the link to the Pi, the time zone and backups. Each save applies at once.
    </p>

    <p v-if="failed" class="sc-unreachable" role="status" data-testid="unreachable">
      <AppIcon :icon="WifiOff" :size="20" />
      {{ SERVER_UNREACHABLE }}
    </p>

    <SettingsCard data-testid="connections-card">
      <SettingsCardHead title="PIN and MQTT">
        <code>remote</code> and <code>mqtt</code>. Secrets are never shown.
      </SettingsCardHead>
      <SettingsConnectionsEditor :key="generation" :show="['pin', 'mqtt']" />
      <SettingsRepublishDiscovery :pin="pin" />
    </SettingsCard>

    <SettingsCard v-if="behaviour" data-testid="time-zone-card">
      <SettingsCardHead title="Time zone">
        <code>timezone</code>
      </SettingsCardHead>
      <SettingsTimeZoneForm :key="generation" :settings="behaviour" :pin="pin" @saved="behaviour = $event" />
    </SettingsCard>

    <SettingsCard data-testid="backup-card">
      <SettingsCardHead title="Backup">
        Everything this wall is set up with, in one zip, and bringing one in.
      </SettingsCardHead>
      <SettingsBackupExport :pin="pin" />
      <SettingsBackupImport :pin="pin" @imported="reload" />
    </SettingsCard>

    <SettingsPinDialog
      v-if="pin.pinNeeded.value"
      :message="pin.pinMessage.value"
      :checking="pin.checkingPin.value"
      @submit="pin.submitPin"
      @cancel="pin.cancelPin"
    />
  </div>
</template>

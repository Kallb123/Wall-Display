<script setup lang="ts">
import { WifiOff } from 'lucide-vue-next'
import type { HomeAssistantFeatureSettings } from '../../../shared/settings'
import { SERVER_UNREACHABLE } from '~/utils/settings'
import '~/assets/settings-cards.css'

// The Home Assistant tab: the link to it, and what the wall takes from it (the
// weather, the next alarm, kitchen timers) or does because of it (cameras and
// triggers). Each save applies at once (issue 207).

useHead({ title: 'Home Assistant · Settings' })

const { data: features, failed, load } = useSettingsRead<HomeAssistantFeatureSettings>('/api/settings/home-assistant-settings')

// One PIN request for these editors: a missing PIN opens the dialog once, and each refused save is tried again.
const pin = usePinRequest(SERVER_UNREACHABLE)
</script>

<template>
  <div class="sc-stack" data-testid="home-assistant-page">
    <p class="sc-intro">
      The link to Home Assistant, and what the wall shows from it. Each save applies at once.
    </p>

    <SettingsCard data-testid="homeassistant-card">
      <SettingsCardHead title="Connection">
        <code>homeassistant</code>. The token is never shown.
      </SettingsCardHead>
      <!-- Turning the link on or off changes what the cards below offer. -->
      <SettingsConnectionsEditor :show="['homeassistant']" @saved="load" />
    </SettingsCard>

    <p v-if="failed" class="sc-unreachable" role="status" data-testid="unreachable">
      <AppIcon :icon="WifiOff" :size="20" />
      {{ SERVER_UNREACHABLE }}
    </p>
    <p v-else-if="!features" class="sc-loading" data-testid="loading">
      Loading&hellip;
    </p>

    <template v-if="features">
      <div class="sc-pair">
        <SettingsCard data-testid="weather-card">
          <SettingsCardHead title="Weather">
            <code>weather</code>
          </SettingsCardHead>
          <SettingsPolledEntityForm feature="weather" :settings="features" :pin="pin" @saved="features = $event" />
        </SettingsCard>

        <SettingsCard data-testid="alarm-card">
          <SettingsCardHead title="Next alarm">
            <code>alarm</code>, for the Night layout
          </SettingsCardHead>
          <SettingsPolledEntityForm feature="alarm" :settings="features" :pin="pin" @saved="features = $event" />
        </SettingsCard>
      </div>

      <SettingsCard data-testid="timers-card">
        <SettingsCardHead title="Kitchen timers">
          <code>timers</code>
        </SettingsCardHead>
        <SettingsTimersForm :settings="features" :pin="pin" @saved="features = $event" />
      </SettingsCard>

      <SettingsCard data-testid="cameras-card">
        <SettingsCardHead title="Cameras">
          <code>cameras</code>
        </SettingsCardHead>
        <SettingsCamerasEditor :settings="features" :pin="pin" @saved="features = $event" />
      </SettingsCard>

      <SettingsCard data-testid="triggers-card">
        <SettingsCardHead title="Triggers">
          <code>triggers</code>
        </SettingsCardHead>
        <SettingsTriggersEditor :settings="features" :pin="pin" @saved="features = $event" />
      </SettingsCard>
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

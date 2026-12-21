<script setup lang="ts">
import type { ConnectionSettings } from '../../../shared/settings'
import type { ChipStatus } from '~/utils/settings'
import { mqttBody, mqttDirty, mqttDraft, mqttMissing } from '~/utils/connections'
import type { SavedMqtt } from '~/utils/connections'
import '~/assets/special-days-form.css'
import '~/assets/connections.css'

// The MQTT broker on the System tab: its address, sign-in, client id and Home
// Assistant discovery. A save reconnects every display's MQTT link at once, and
// the chip beside the name shows it coming back. Turning MQTT off disconnects
// them, and the wall no longer follows the topics.

const props = defineProps<{
  saved: SavedMqtt | null
  chip: ChipStatus | null
  pin: ReturnType<typeof usePinRequest>
}>()

const emit = defineEmits<{ saved: [settings: ConnectionSettings] }>()

const write = useConnectionWrite(props.pin)
const draft = ref(mqttDraft(props.saved))
const settingUp = ref(false)
const confirmOff = ref(false)
const ids = { url: useId(), client: useId(), prefix: useId() }

watch(() => props.saved, (saved) => {
  draft.value = mqttDraft(saved)
  if (saved) settingUp.value = false
})

const shown = computed(() => props.saved !== null || settingUp.value)
const dirty = computed(() => mqttDirty(props.saved, draft.value))
const error = (key: string) => write.fieldErrors.value[key]

async function save() {
  write.clear()
  const missing = mqttMissing(draft.value)
  if (Object.keys(missing).length > 0) {
    write.fieldErrors.value = missing
    return
  }
  const body = mqttBody(props.saved, draft.value)
  await write.run(
    headers => $fetch<ConnectionSettings>('/api/settings/mqtt', { method: 'PUT', body, headers }),
    settings => emit('saved', settings),
    'Saved. The displays are reconnecting to the broker.',
  )
}

function discard() {
  draft.value = mqttDraft(props.saved)
  write.clear()
}

function cancelSetUp() {
  settingUp.value = false
  discard()
}

async function turnOff() {
  confirmOff.value = false
  await write.run(
    headers => $fetch<ConnectionSettings>('/api/settings/mqtt', { method: 'DELETE', headers }),
    settings => emit('saved', settings),
    'MQTT is off.',
  )
}
</script>

<template>
  <section class="cx-section" aria-labelledby="cx-mqtt-title" data-testid="connection-mqtt">
    <div class="cx-head">
      <h3 id="cx-mqtt-title" class="cx-title">
        MQTT broker
      </h3>
      <SettingsStatusChip v-if="chip" :status="chip" data-testid="connection-mqtt-chip" />
    </div>

    <template v-if="shown">
      <div class="cx-grid">
        <div class="sd-field cx-wide">
          <label :for="ids.url" class="sd-label">Address</label>
          <input
            :id="ids.url"
            v-model="draft.url"
            class="sd-input"
            inputmode="url"
            autocomplete="off"
            spellcheck="false"
            placeholder="mqtt://mosquitto:1883"
            :aria-invalid="error('url') !== undefined"
            data-testid="mqtt-url-input"
          >
          <p v-if="error('url')" class="sd-error" data-testid="field-error">
            Address {{ error('url') }}
          </p>
        </div>
        <SettingsSecretField
          v-model="draft.username"
          label="Username"
          name="mqtt-username"
          :state="saved?.username ?? 'not_set'"
          :error="error('username')"
          :disabled="write.saving.value"
          clearable
        />
        <SettingsSecretField
          v-model="draft.password"
          label="Password"
          name="mqtt-password"
          :state="saved?.password ?? 'not_set'"
          :error="error('password')"
          :disabled="write.saving.value"
          clearable
        />
        <div class="sd-field">
          <label :for="ids.client" class="sd-label">Client id</label>
          <input
            :id="ids.client"
            v-model="draft.client_id"
            class="sd-input"
            autocomplete="off"
            spellcheck="false"
            :aria-invalid="error('client_id') !== undefined"
            data-testid="mqtt-client-input"
          >
          <p v-if="error('client_id')" class="sd-error" data-testid="field-error">
            Client id {{ error('client_id') }}
          </p>
          <p v-else class="sd-hint">
            Each display connects as this id, then a hyphen and its own.
          </p>
        </div>
        <div class="sd-field">
          <span id="cx-discovery-label" class="sd-label">Home Assistant discovery</span>
          <button
            type="button"
            class="sd-switch"
            role="switch"
            :aria-checked="draft.discovery"
            aria-labelledby="cx-discovery-label"
            :disabled="write.saving.value"
            data-testid="mqtt-discovery"
            @click="draft.discovery = !draft.discovery"
          >
            <span class="track" aria-hidden="true"><span class="knob" /></span>
            <span>{{ draft.discovery ? 'On' : 'Off' }}</span>
          </button>
          <p v-if="error('discovery')" class="sd-error" data-testid="field-error">
            Discovery {{ error('discovery') }}
          </p>
        </div>
        <div v-if="draft.discovery" class="sd-field cx-wide">
          <label :for="ids.prefix" class="sd-label">Discovery prefix</label>
          <input
            :id="ids.prefix"
            v-model="draft.discovery_prefix"
            class="sd-input"
            autocomplete="off"
            spellcheck="false"
            :aria-invalid="error('discovery_prefix') !== undefined"
            data-testid="mqtt-prefix-input"
          >
          <p v-if="error('discovery_prefix')" class="sd-error" data-testid="field-error">
            Discovery prefix {{ error('discovery_prefix') }}
          </p>
          <p v-else class="sd-hint">
            The prefix Home Assistant listens on. It is <code>homeassistant</code> unless you changed it there.
          </p>
        </div>
      </div>

      <SettingsNotice v-for="problem in write.problems.value" :key="problem" tone="error" data-testid="connection-problem">
        {{ problem }}
      </SettingsNotice>
      <SettingsNotice v-if="write.outcome.value" :tone="write.outcome.value.tone" data-testid="connection-outcome">
        {{ write.outcome.value.text }}
      </SettingsNotice>

      <div class="cx-foot">
        <SettingsPreferenceActions :dirty="dirty" :saving="write.saving.value" @save="save" @discard="discard" />
        <div class="cx-buttons">
          <SettingsPillButton v-if="!saved" :disabled="write.saving.value" data-testid="mqtt-cancel" @click="cancelSetUp">
            Cancel
          </SettingsPillButton>
          <SettingsPillButton v-else :disabled="write.saving.value" data-testid="mqtt-off" @click="confirmOff = true">
            Turn off
          </SettingsPillButton>
        </div>
      </div>
    </template>

    <template v-else>
      <p class="cx-state" data-testid="mqtt-off-state">
        Off. The displays don't connect to a broker.
      </p>
      <SettingsNotice v-if="write.outcome.value" :tone="write.outcome.value.tone" data-testid="connection-outcome">
        {{ write.outcome.value.text }}
      </SettingsNotice>
      <div class="cx-buttons">
        <SettingsPillButton variant="primary" data-testid="mqtt-setup" @click="settingUp = true">
          Set up
        </SettingsPillButton>
      </div>
    </template>

    <SettingsConfirmDialog
      v-if="confirmOff"
      title="Turn off MQTT?"
      message="The displays disconnect from the broker. Their topics, and the entities Home Assistant discovered, stop being updated until you set MQTT up again."
      confirm-label="Turn off"
      tone="danger"
      @confirm="turnOff"
      @cancel="confirmOff = false"
    />
  </section>
</template>

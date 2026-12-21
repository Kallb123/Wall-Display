<script setup lang="ts">
import type { ConnectionSettings } from '../../../shared/settings'
import type { ChipStatus } from '~/utils/settings'
import { homeAssistantBody, homeAssistantDirty, homeAssistantDraft, homeAssistantMissing } from '~/utils/connections'
import type { SavedHomeAssistant } from '~/utils/connections'
import '~/assets/special-days-form.css'
import '~/assets/connections.css'

// Home Assistant on the Home Assistant tab: its address and token. A save is applied at
// once (the weather, alarm, timers, triggers and tiles reconnect with no
// restart); the chip beside the name shows the link coming back. Turning it
// off is refused while anything still reads Home Assistant.

const props = defineProps<{
  saved: SavedHomeAssistant | null
  chip: ChipStatus | null
  pin: ReturnType<typeof usePinRequest>
}>()

const emit = defineEmits<{ saved: [settings: ConnectionSettings] }>()

const write = useConnectionWrite(props.pin)
const draft = ref(homeAssistantDraft(props.saved))
/** "Set up" was pressed on a Home Assistant that is off. */
const settingUp = ref(false)
const confirmOff = ref(false)
const urlId = useId()

watch(() => props.saved, (saved) => {
  draft.value = homeAssistantDraft(saved)
  if (saved) settingUp.value = false
})

const shown = computed(() => props.saved !== null || settingUp.value)
const dirty = computed(() => homeAssistantDirty(props.saved, draft.value))

async function save() {
  write.clear()
  const missing = homeAssistantMissing(props.saved, draft.value)
  if (Object.keys(missing).length > 0) {
    write.fieldErrors.value = missing
    return
  }
  const body = homeAssistantBody(props.saved, draft.value)
  await write.run(
    headers => $fetch<ConnectionSettings>('/api/settings/homeassistant', { method: 'PUT', body, headers }),
    settings => emit('saved', settings),
    'Saved. Home Assistant is reconnecting with these settings.',
  )
}

function discard() {
  draft.value = homeAssistantDraft(props.saved)
  write.clear()
}

function cancelSetUp() {
  settingUp.value = false
  discard()
}

async function turnOff() {
  confirmOff.value = false
  await write.run(
    headers => $fetch<ConnectionSettings>('/api/settings/homeassistant', { method: 'DELETE', headers }),
    settings => emit('saved', settings),
    'Home Assistant is off.',
  )
}
</script>

<template>
  <section class="cx-section" aria-labelledby="cx-ha-title" data-testid="connection-homeassistant">
    <div class="cx-head">
      <h3 id="cx-ha-title" class="cx-title">
        Home Assistant
      </h3>
      <SettingsStatusChip v-if="chip" :status="chip" data-testid="connection-homeassistant-chip" />
    </div>

    <template v-if="shown">
      <div class="cx-grid">
        <div class="sd-field cx-wide">
          <label :for="urlId" class="sd-label">Address</label>
          <input
            :id="urlId"
            v-model="draft.url"
            class="sd-input"
            type="url"
            inputmode="url"
            autocomplete="off"
            spellcheck="false"
            placeholder="http://homeassistant.local:8123"
            :aria-invalid="write.fieldErrors.value.url !== undefined"
            data-testid="ha-url-input"
          >
          <p v-if="write.fieldErrors.value.url" class="sd-error" data-testid="field-error">
            Address {{ write.fieldErrors.value.url }}
          </p>
        </div>
        <div class="cx-wide">
          <SettingsSecretField
            v-model="draft.token"
            label="Token"
            name="ha-token"
            :state="saved?.token ?? 'not_set'"
            :error="write.fieldErrors.value.token"
            :disabled="write.saving.value"
            hint="A long-lived access token, made on your Home Assistant profile page."
          />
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
          <SettingsPillButton v-if="!saved" :disabled="write.saving.value" data-testid="ha-cancel" @click="cancelSetUp">
            Cancel
          </SettingsPillButton>
          <SettingsPillButton v-else :disabled="write.saving.value" data-testid="ha-off" @click="confirmOff = true">
            Turn off
          </SettingsPillButton>
        </div>
      </div>
    </template>

    <template v-else>
      <p class="cx-state" data-testid="ha-off-state">
        Not set up. The wall shows no weather, alarm, timers or Home Assistant tiles.
      </p>
      <SettingsNotice v-if="write.outcome.value" :tone="write.outcome.value.tone" data-testid="connection-outcome">
        {{ write.outcome.value.text }}
      </SettingsNotice>
      <div class="cx-buttons">
        <SettingsPillButton variant="primary" data-testid="ha-setup" @click="settingUp = true">
          Set up
        </SettingsPillButton>
      </div>
    </template>

    <SettingsConfirmDialog
      v-if="confirmOff"
      title="Turn off Home Assistant?"
      message="The weather, next alarm, timers, triggers and tiles that read Home Assistant stop. You will need the token again to set it up."
      confirm-label="Turn off"
      tone="danger"
      @confirm="turnOff"
      @cancel="confirmOff = false"
    />
  </section>
</template>

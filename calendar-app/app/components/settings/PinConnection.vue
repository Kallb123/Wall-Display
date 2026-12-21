<script setup lang="ts">
import type { ConnectionSettings, SecretState } from '../../../shared/settings'
import { browserStorage } from '~/utils/displayCache'
import { pinProblem, secretStateLabel } from '~/utils/connections'
import { clearPin, savePin } from '~/utils/remote'
import '~/assets/special-days-form.css'
import '~/assets/connections.css'

// The PIN for changes on the System tab: set, change or turn off. The same PIN
// guards the remote and every settings page, and this browser keeps the one the
// server accepted, so the save that changes it is sent with the old PIN and the
// new one is remembered after. Turning it off forgets it here.

const props = defineProps<{
  state: SecretState
  pin: ReturnType<typeof usePinRequest>
}>()

const emit = defineEmits<{ saved: [settings: ConnectionSettings] }>()

const write = useConnectionWrite(props.pin)
const storage = browserStorage()
const editing = ref(false)
const text = ref('')
const problem = ref<string | null>(null)
const confirmOff = ref(false)
const inputId = useId()
const input = useTemplateRef<HTMLInputElement>('box')

async function edit() {
  editing.value = true
  text.value = ''
  problem.value = null
  write.clear()
  await nextTick()
  input.value?.focus()
}

function cancel() {
  editing.value = false
  text.value = ''
  problem.value = null
}

async function save() {
  write.clear()
  problem.value = pinProblem(text.value)
  if (problem.value) return
  const pin = text.value
  const set = props.state === 'not_set'
  const saved = await write.run(
    headers => $fetch<ConnectionSettings>('/api/settings/pin', { method: 'PUT', body: { pin }, headers }),
    (settings) => {
      // The wall and the remote ask for the new PIN from now on; this browser already has it.
      savePin(storage, pin)
      emit('saved', settings)
    },
    set ? 'PIN set. Changes now need it.' : 'PIN changed.',
  )
  if (saved) cancel()
}

async function turnOff() {
  confirmOff.value = false
  await write.run(
    headers => $fetch<ConnectionSettings>('/api/settings/pin', { method: 'PUT', body: { pin: null }, headers }),
    (settings) => {
      clearPin(storage)
      emit('saved', settings)
    },
    'PIN off. Changes no longer need one.',
  )
}
</script>

<template>
  <section class="cx-section" aria-labelledby="cx-pin-title" data-testid="connection-pin">
    <div class="cx-head">
      <h3 id="cx-pin-title" class="cx-title">
        PIN for changes
      </h3>
    </div>

    <div v-if="editing" class="sd-field pin-field">
      <label :for="inputId" class="sd-label">New PIN</label>
      <input
        :id="inputId"
        ref="box"
        v-model="text"
        class="sd-input"
        type="password"
        inputmode="numeric"
        autocomplete="new-password"
        maxlength="12"
        :disabled="write.saving.value"
        :aria-invalid="problem !== null || write.fieldErrors.value.pin !== undefined"
        data-testid="new-pin-input"
        @keydown.enter.prevent="save"
      >
      <p v-if="problem" class="sd-error" data-testid="field-error">
        {{ problem }}
      </p>
      <p v-else-if="write.fieldErrors.value.pin" class="sd-error" data-testid="field-error">
        PIN {{ write.fieldErrors.value.pin }}
      </p>
      <p v-else class="sd-hint">
        4 to 12 digits. It is asked for before the remote or the settings pages change anything.
      </p>
      <p v-if="state === 'environment'" class="sd-hint" data-testid="pin-env-note">
        The environment's PIN is the one in use. Saving here changes only what is stored.
      </p>
    </div>
    <p v-else class="cx-state" data-testid="pin-state">
      {{ state === 'not_set' ? 'Not set. Anyone on your network can use the remote and change settings.' : secretStateLabel(state) }}
    </p>

    <SettingsNotice v-for="item in write.problems.value" :key="item" tone="error" data-testid="connection-problem">
      {{ item }}
    </SettingsNotice>
    <SettingsNotice v-if="write.outcome.value" :tone="write.outcome.value.tone" data-testid="connection-outcome">
      {{ write.outcome.value.text }}
    </SettingsNotice>

    <div class="cx-buttons">
      <template v-if="editing">
        <SettingsPillButton variant="primary" :disabled="write.saving.value || text === ''" data-testid="pin-save" @click="save">
          {{ write.saving.value ? 'Saving…' : 'Save PIN' }}
        </SettingsPillButton>
        <SettingsPillButton :disabled="write.saving.value" data-testid="new-pin-cancel" @click="cancel">
          Cancel
        </SettingsPillButton>
      </template>
      <template v-else>
        <SettingsPillButton :variant="state === 'not_set' ? 'primary' : 'plain'" :disabled="write.saving.value" data-testid="pin-change" @click="edit">
          {{ state === 'not_set' ? 'Set a PIN' : 'Change PIN' }}
        </SettingsPillButton>
        <SettingsPillButton v-if="state === 'saved'" :disabled="write.saving.value" data-testid="pin-off" @click="confirmOff = true">
          Turn off
        </SettingsPillButton>
      </template>
    </div>

    <SettingsConfirmDialog
      v-if="confirmOff"
      title="Turn off the PIN?"
      message="Anyone on your network will be able to use the remote and change settings without one."
      confirm-label="Turn off"
      tone="danger"
      @confirm="turnOff"
      @cancel="confirmOff = false"
    />
  </section>
</template>

<style scoped>
.pin-field {
  max-width: 360px;
}
</style>

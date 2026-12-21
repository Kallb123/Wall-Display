<script setup lang="ts">
import { Radio } from 'lucide-vue-next'
import type { ConnectionsStatus, DiscoveryResult, DisplayStatus } from '../../../shared/settings'
import { requestFailure } from '~/utils/remote'
import { SERVER_UNREACHABLE, discoveryBlockedReason, listNames } from '~/utils/settings'

// "Republish discovery", beside the MQTT broker on the System tab: sends Home
// Assistant its discovery messages again, for when it has been reset or
// restarted without them.

const props = defineProps<{ pin: ReturnType<typeof usePinRequest> }>()

const { data: connections } = usePolledFetch<ConnectionsStatus>('/api/settings/connections', 5_000)
/** For the names in the outcome. */
const { data: displays } = useSettingsRead<DisplayStatus[]>('/api/settings/displays')

const blocked = computed(() => discoveryBlockedReason(connections.value))
const republishing = ref(false)
/** What the last try came to, shown until the next. */
const outcome = ref<{ tone: 'note' | 'error', text: string } | null>(null)
const reasonId = useId()

/** Asks for the discovery messages to be published again, and says for which displays. */
async function republish() {
  if (republishing.value || blocked.value) return
  republishing.value = true
  outcome.value = null
  try {
    // Refused for want of a PIN: the dialog is open, and this runs again once a PIN is accepted.
    const done = await props.pin.guard(headers => $fetch<DiscoveryResult>('/api/settings/discovery', { method: 'POST', headers }), republish)
    if (done) {
      const names = done.value.republished.map(id => displays.value?.find(display => display.id === id)?.name ?? id)
      outcome.value = {
        tone: 'note',
        text: names.length ? `Discovery published for ${listNames(names)}.` : 'Discovery was not published for any display.',
      }
    }
  } catch (caught) {
    const { status, message } = requestFailure(caught)
    // A 409 says why in the server's own words (MQTT or discovery is off).
    outcome.value = {
      tone: 'error',
      text: status === null ? SERVER_UNREACHABLE : status === 409 && message ? message : 'The server couldn\'t publish discovery',
    }
  } finally {
    republishing.value = false
  }
}
</script>

<template>
  <div class="republish">
    <SettingsPillButton
      :disabled="republishing || blocked !== null"
      :title="blocked ?? undefined"
      :aria-describedby="reasonId"
      data-testid="republish"
      @click="republish"
    >
      <AppIcon :icon="Radio" :size="20" />
      {{ republishing ? 'Republishing…' : 'Republish discovery' }}
    </SettingsPillButton>
    <p :id="reasonId" class="reason" data-testid="republish-reason">
      {{ blocked ?? 'Tells Home Assistant about the displays again, for when it has lost them.' }}
    </p>
    <SettingsNotice v-if="outcome" class="outcome" :tone="outcome.tone" data-testid="republish-outcome">
      {{ outcome.text }}
    </SettingsNotice>
  </div>
</template>

<style scoped>
.republish {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 16px;
}

.reason {
  flex: 1;
  min-width: 220px;
  margin: 0;
  color: var(--muted);
  font-size: 14px;
  font-weight: 600;
}

.outcome {
  flex-basis: 100%;
}
</style>

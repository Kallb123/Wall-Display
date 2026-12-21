<script setup lang="ts">
import type { PhotoProviderSettings } from '../../../shared/settings'
import type { ChipStatus } from '~/utils/settings'
import { providerChip, providerDetail } from '~/utils/settings'

// One photo source on the Photos tab: what it is, how it is doing, and, behind
// Edit (or "Set up" while it is off), the form that changes it (the slot). The
// form is only there while it is open, so closing it drops what wasn't saved.

const props = defineProps<{
  title: string
  /** What the source is, in a line, for while it has nothing to say for itself. */
  about: string
  /** Whether it is set up. */
  on: boolean
  /** How it is doing, or null while the photo service doesn't have it. */
  provider: PhotoProviderSettings | null
  /** Whether its settings could be read, so that there is a form to open. */
  editable: boolean
  /** What the chip says instead of how the listing went. */
  status?: ChipStatus
}>()

const open = ref(false)
const formId = useId()

const OFF: ChipStatus = { label: 'Not set up', tone: 'off', detail: null }
const STARTING: ChipStatus = { label: 'Not listed yet', tone: 'warn', detail: null }

const chip = computed(() => props.status ?? (props.provider ? providerChip(props.provider) : props.on ? STARTING : OFF))
const detail = computed(() => props.provider ? providerDetail(props.provider) : '')
</script>

<template>
  <SettingsCard :data-provider="provider?.id">
    <header class="source-head">
      <div class="source-titles">
        <h2 class="source-name" data-testid="provider-name">
          {{ title }}
        </h2>
        <p class="source-about" data-testid="provider-detail">
          {{ detail || about }}
        </p>
      </div>
      <div class="source-side">
        <SettingsStatusChip :status="chip" data-testid="provider-status" />
        <SettingsPillButton
          v-if="editable"
          :aria-expanded="open"
          :aria-controls="open ? formId : undefined"
          :aria-label="`${open ? 'Close' : on ? 'Edit' : 'Set up'} ${title}`"
          data-testid="source-edit"
          @click="open = !open"
        >
          {{ open ? 'Close' : on ? 'Edit' : 'Set up' }}
        </SettingsPillButton>
      </div>
    </header>
    <SettingsPhotoProviderStatus v-if="provider" :provider="provider" />
    <div v-if="open && editable" :id="formId">
      <slot />
    </div>
  </SettingsCard>
</template>

<style scoped>
/* Its class names are its own: the page's scoped styles reach a child's root. */
.source-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px 24px;
}

.source-titles {
  flex: 1 1 260px;
  min-width: 0;
}

.source-name {
  margin: 0;
  overflow-wrap: anywhere;
  font-family: var(--font-display);
  font-size: 32px;
  font-weight: 400;
  line-height: 1.1;
}

.source-about {
  margin: 8px 0 0;
  color: var(--muted);
  font-size: 15px;
  font-weight: 700;
  overflow-wrap: anywhere;
}

.source-side {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
}
</style>

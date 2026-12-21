<script setup lang="ts">
import type { PhotoProviderSettings } from '../../../shared/settings'
import { fullDateTime, mediaCountsLabel, relativeTime } from '~/utils/settings'

// How one photo source, or one feed, is doing: what is in its pool, how much
// of it is cached, when it was last listed, and why the last try failed.

const props = defineProps<{ provider: PhotoProviderSettings }>()

const now = useNow(15_000)
const timezone = useWallTimezone()

const lastListing = computed(() => props.provider.last_success_at ? relativeTime(props.provider.last_success_at, now.value) : 'Never')
const lastListingTitle = computed(() => props.provider.last_success_at ? fullDateTime(props.provider.last_success_at, timezone.value) : undefined)
</script>

<template>
  <div class="provider">
    <dl class="facts">
      <div>
        <dt>In the pool</dt>
        <dd data-testid="provider-photos">
          {{ mediaCountsLabel(provider.kinds) }}
        </dd>
      </div>
      <div>
        <dt>Cached</dt>
        <dd data-testid="provider-cached">
          {{ provider.cached }}
        </dd>
      </div>
      <div>
        <dt>Last listing</dt>
        <dd :title="lastListingTitle" data-testid="provider-last-success">
          {{ lastListing }}
        </dd>
      </div>
    </dl>

    <SettingsNotice v-if="provider.last_error" tone="error" data-testid="provider-error">
      <p class="error-title">
        Last try failed
      </p>
      <p class="error-message">
        {{ provider.last_error }}
      </p>
      <p v-if="provider.cached > 0" class="error-message">
        Photos already in the cache keep showing meanwhile.
      </p>
    </SettingsNotice>
  </div>
</template>

<style scoped>
.provider {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.facts {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
  gap: 16px;
  margin: 0;
  padding: 18px 24px;
  border-radius: 24px;
  background: var(--bg);
}

.facts > div {
  min-width: 0;
}

dt {
  color: var(--muted);
  font-size: 14px;
  font-weight: 700;
}

dd {
  margin: 4px 0 0;
  font-size: 18px;
  font-weight: 700;
  overflow-wrap: anywhere;
}

.error-title,
.error-message {
  margin: 0;
}

.error-title {
  font-weight: 700;
}

.error-message {
  margin-top: 2px;
  font-weight: 500;
}
</style>

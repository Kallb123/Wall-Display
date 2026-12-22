<script setup lang="ts">
import type { DisplayVersions } from '../../../shared/version'
import { isOlderVersion } from '../../../shared/version'

// The Versions section, at the bottom of the page: what the server, the wall's
// page and the Pi agent are running. They share one version but are updated
// separately, so a part that is behind the server says so, and how to update it.

const props = defineProps<{
  displayId: string
}>()

const { data } = usePolledFetch<DisplayVersions>(`/api/displays/${encodeURIComponent(props.displayId)}/versions`, 10_000)

const rows = computed(() => {
  if (!data.value) return []
  const { server, wall, agent } = data.value
  // A page that doesn't say its version is from before pages did.
  const wallBehind = wall.some(version => version === null || isOlderVersion(version, server))
  const agentBehind = agent !== null && isOlderVersion(agent, server)
  return [
    { id: 'server', name: 'Server', version: server, hint: null },
    {
      id: 'wall',
      name: 'Wall page',
      version: wall.length > 0 ? wall.map(version => version ?? 'Unknown').join(', ') : 'Not connected',
      hint: wallBehind ? 'Older than the server. Hard reload the wall to update it.' : null,
    },
    {
      id: 'agent',
      name: 'Pi agent',
      version: agent ?? 'Not reported',
      hint: agentBehind ? 'Older than the server. Pull the new image on the Pi to update it.' : null,
    },
  ]
})
</script>

<template>
  <section v-if="data" aria-labelledby="versions-title" data-testid="versions">
    <h2 id="versions-title" class="label">
      Versions
    </h2>
    <dl class="card versions">
      <div v-for="row in rows" :key="row.id" class="row" :data-testid="`version-${row.id}`">
        <dt class="name">
          {{ row.name }}
        </dt>
        <dd class="version">
          {{ row.version }}
        </dd>
        <dd v-if="row.hint" class="hint behind">
          {{ row.hint }}
        </dd>
      </div>
    </dl>
  </section>
</template>

<style scoped src="../../assets/remote-base.css"></style>

<style scoped>
.versions {
  margin: 0;
  padding: 6px 18px;
}

.row {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 2px 14px;
  padding: 10px 0;
}

.row + .row {
  border-top: 2px solid var(--line);
}

.name {
  font-size: 17px;
  font-weight: 700;
}

.version {
  margin: 0;
  font-variant-numeric: tabular-nums;
}

/* On a line of its own, under the name and the version. */
.behind {
  flex-basis: 100%;
  margin: 0;
}
</style>

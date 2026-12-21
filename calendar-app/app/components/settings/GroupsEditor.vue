<script setup lang="ts">
import { Plus } from 'lucide-vue-next'
import type { GroupSettings, PeopleStatus, PersonPreferencesEntry } from '../../../shared/settings'

// The groups on the People tab ("the kids"): an event for a group is for each
// member. Add, edit (name, aliases, members) and remove, each saved at once.
// Each group's id is chosen when it is added and never changed.

const props = defineProps<{
  groups: readonly GroupSettings[]
  people: readonly PersonPreferencesEntry[]
  pin: ReturnType<typeof usePinRequest>
}>()

const emit = defineEmits<{ saved: [status: PeopleStatus] }>()

/** The group being edited, `new` for the form that adds one, or nothing. */
const openId = ref<string | null>(null)
/** What happened to a group that has gone from the list (added: its form closed; removed). */
const note = ref<string | null>(null)

const nameOf = (id: string) => props.people.find(person => person.id === id)?.values.name ?? id

function toggle(id: string) {
  openId.value = openId.value === id ? null : id
  note.value = null
}

function saved(status: PeopleStatus, text?: string) {
  emit('saved', status)
  if (text) {
    openId.value = null
    note.value = text
  }
}
</script>

<template>
  <div class="groups" data-testid="groups-editor">
    <p v-if="groups.length === 0 && openId !== 'new'" class="none" data-testid="no-groups">
      No groups. A group lets one event be for several people at once.
    </p>
    <ul v-if="groups.length > 0" class="list">
      <li v-for="group in groups" :key="group.id" class="group" :data-group="group.id" data-testid="setup-group">
        <div class="item">
          <div class="item-text">
            <span class="item-title">{{ group.name }} <code class="id">{{ group.id }}</code></span>
            <span class="sub">Group of {{ group.people.map(nameOf).join(', ') }}<template v-if="group.aliases.length"> · also {{ group.aliases.join(', ') }}</template></span>
          </div>
          <SettingsPillButton
            :aria-expanded="openId === group.id"
            data-testid="group-edit"
            @click="toggle(group.id)"
          >
            {{ openId === group.id ? 'Close' : 'Edit' }}
          </SettingsPillButton>
        </div>
        <SettingsGroupForm
          v-if="openId === group.id"
          :key="group.id"
          :group="group"
          :people="people"
          :pin="pin"
          class="form"
          @saved="saved"
        />
      </li>
    </ul>

    <SettingsNotice v-if="note" data-testid="groups-note">
      {{ note }}
    </SettingsNotice>

    <SettingsGroupForm v-if="openId === 'new'" :group="null" :people="people" :pin="pin" data-testid="group-add-form" @saved="saved" @cancel="openId = null" />
    <div v-else>
      <SettingsPillButton data-testid="group-add-open" @click="toggle('new')">
        <AppIcon :icon="Plus" :size="18" />
        Add group
      </SettingsPillButton>
    </div>
  </div>
</template>

<style scoped>
.groups {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.list {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}

.group {
  border-top: 2px solid var(--line);
}

.item {
  display: flex;
  align-items: center;
  gap: 14px;
  min-height: 52px;
  padding: 8px 0;
}

.item-text {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  gap: 2px;
}

.item-title {
  margin: 0;
  overflow-wrap: anywhere;
  font-size: 17px;
  font-weight: 700;
}

.id {
  padding: 2px 10px;
  border-radius: var(--radius-pill);
  background: var(--bg);
  color: var(--muted);
  font-size: 13px;
  font-weight: 700;
}

.sub {
  display: block;
  color: var(--muted);
  font-size: 14px;
  font-weight: 600;
}

.none {
  margin: 0;
  color: var(--muted);
  font-size: 16px;
  font-weight: 600;
}

.form {
  margin-bottom: 16px;
}
</style>

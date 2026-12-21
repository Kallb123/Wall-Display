<script setup lang="ts">
import { Trash2 } from 'lucide-vue-next'
import type { GroupSettings, PeopleStatus, PersonPreferencesEntry } from '../../../shared/settings'
import {
  aliasErrors,
  blankGroupDraft,
  fieldError,
  groupBody,
  groupCreateBody,
  groupDirty,
  groupDraftFrom,
  groupProblems,
  memberErrors,
  slugFromName,
  toggleMember,
} from '~/utils/people'
import '~/assets/special-days-form.css'

// One group on the People tab, to add or to edit: its name, the other names an
// event may use for it, and who is in it (at least one). The id is chosen when
// the group is added (suggested from the name) and never changed after. A save
// is applied at once.

const props = defineProps<{
  /** The group to edit, or null for a new one. */
  group: GroupSettings | null
  people: readonly PersonPreferencesEntry[]
  pin: ReturnType<typeof usePinRequest>
}>()

const emit = defineEmits<{
  /** The answer, and what to tell the page when this form is about to go (a group added or removed). */
  saved: [status: PeopleStatus, note?: string]
  cancel: []
}>()

const write = useSettingsWrite<PeopleStatus>(props.pin)
const removal = useSettingsWrite<PeopleStatus>(props.pin)
const draft = ref(props.group ? groupDraftFrom(props.group) : blankGroupDraft())
const id = ref('')
const idEdited = ref(false)
const attempted = ref(false)
const confirmRemove = ref(false)
const nameId = useId()
const idFieldId = useId()

const isNew = computed(() => props.group === null)
const everyone = computed(() => props.people.map(person => person.id))
const dirty = computed(() => props.group ? groupDirty(props.group, draft.value) : true)
const missing = computed(() => attempted.value ? groupProblems(draft.value, isNew.value ? id.value : null) : {})
const problem = (path: string) => missing.value[path] ?? fieldError(write.fieldErrors.value, path)
const memberProblems = computed(() => Object.entries(memberErrors(write.fieldErrors.value)).map(([index, text]) => ({ index: Number(index), text })))

function onName(event: Event) {
  draft.value = { ...draft.value, name: (event.target as HTMLInputElement).value }
  if (isNew.value && !idEdited.value) id.value = slugFromName(draft.value.name)
}

function onId(event: Event) {
  id.value = (event.target as HTMLInputElement).value
  idEdited.value = true
}

function toggle(personId: string) {
  draft.value = { ...draft.value, people: toggleMember(draft.value.people, personId, everyone.value) }
}

async function save() {
  attempted.value = true
  write.clear()
  if (Object.keys(groupProblems(draft.value, isNew.value ? id.value : null)).length > 0) return
  if (props.group) {
    const groupId = props.group.id
    const body = groupBody(draft.value)
    await write.run(
      headers => $fetch<PeopleStatus>(`/api/settings/groups/${encodeURIComponent(groupId)}`, { method: 'PUT', body, headers }),
      (status) => {
        emit('saved', status)
        const saved = status.groups.find(group => group.id === groupId)
        if (saved) draft.value = groupDraftFrom(saved)
      },
      'Saved. The wall picks it up straight away.',
    )
  } else {
    const body = groupCreateBody(id.value, draft.value)
    await write.run(
      headers => $fetch<PeopleStatus>('/api/settings/groups', { method: 'POST', body, headers }),
      status => emit('saved', status, `Added the ${body.name} group. The wall picks it up straight away.`),
      'Added.',
    )
  }
}

function discard() {
  if (props.group) draft.value = groupDraftFrom(props.group)
  attempted.value = false
  write.clear()
}

async function remove() {
  confirmRemove.value = false
  if (!props.group) return
  const { id: groupId, name } = props.group
  await removal.run(
    headers => $fetch<PeopleStatus>(`/api/settings/groups/${encodeURIComponent(groupId)}`, { method: 'DELETE', headers }),
    status => emit('saved', status, `Removed the ${name} group.`),
    'Removed.',
  )
}
</script>

<template>
  <form class="group-form" :aria-label="group ? `${group.name} group` : 'Add group'" novalidate data-testid="group-form" @submit.prevent="save">
    <div class="grid">
      <div class="sd-field">
        <label :for="nameId" class="sd-label">Name</label>
        <input
          :id="nameId"
          class="sd-input"
          autocomplete="off"
          :value="draft.name"
          :aria-invalid="problem('name') !== undefined"
          data-testid="group-name"
          @input="onName"
        >
        <p v-if="problem('name')" class="sd-error" data-testid="field-error">
          Name {{ problem('name') }}
        </p>
      </div>
      <div v-if="isNew" class="sd-field">
        <label :for="idFieldId" class="sd-label">Id</label>
        <input
          :id="idFieldId"
          class="sd-input id-input"
          autocomplete="off"
          autocapitalize="none"
          spellcheck="false"
          :value="id"
          :aria-invalid="problem('id') !== undefined"
          data-testid="group-id"
          @input="onId"
        >
        <p v-if="problem('id')" class="sd-error" data-testid="field-error">
          Id {{ problem('id') }}
        </p>
        <p v-else class="sd-hint">
          Calendar rules refer to the id. It can't be changed once the group is added.
        </p>
      </div>
    </div>

    <SettingsAliasInput
      v-model="draft.aliases"
      label="Aliases"
      name="group-alias"
      :errors="aliasErrors(write.fieldErrors.value)"
      :error="fieldError(write.fieldErrors.value, 'aliases')"
      :disabled="write.saving.value"
      hint="Other names an event may use for the group, such as Children."
    />

    <fieldset class="members" data-testid="group-members">
      <legend class="sd-label">
        Members
      </legend>
      <label v-for="person in people" :key="person.id" class="member" :class="{ on: draft.people.includes(person.id) }">
        <input type="checkbox" class="tick" :checked="draft.people.includes(person.id)" :disabled="write.saving.value" :data-testid="`member-${person.id}`" @change="toggle(person.id)">
        <SettingsPersonBadge :person="person.values" :size="32" />
        <span class="member-name">{{ person.values.name }}</span>
      </label>
      <p v-if="problem('people')" class="sd-error" data-testid="field-error">
        Members {{ problem('people') }}
      </p>
      <p v-for="item in memberProblems" :key="item.index" class="sd-error" data-testid="field-error">
        {{ people.find(person => person.id === draft.people[item.index])?.values.name ?? draft.people[item.index] }} {{ item.text }}
      </p>
    </fieldset>

    <SettingsNotice v-for="text in [...write.problems.value, ...removal.problems.value]" :key="text" tone="error" data-testid="group-problem">
      {{ text }}
    </SettingsNotice>
    <SettingsNotice v-if="write.outcome.value && !(isNew && write.outcome.value.tone === 'note')" :tone="write.outcome.value.tone" data-testid="group-outcome">
      {{ write.outcome.value.text }}
    </SettingsNotice>
    <SettingsNotice v-if="removal.outcome.value?.tone === 'error'" tone="error" data-testid="group-outcome">
      {{ removal.outcome.value.text }}
    </SettingsNotice>

    <div class="foot">
      <template v-if="group">
        <SettingsPreferenceActions :dirty="dirty" :saving="write.saving.value" class="actions" @save="save" @discard="discard" />
        <SettingsPillButton :disabled="write.saving.value || removal.saving.value" data-testid="group-remove" @click="confirmRemove = true">
          <AppIcon :icon="Trash2" :size="18" />
          Remove
        </SettingsPillButton>
      </template>
      <template v-else>
        <SettingsPillButton variant="primary" type="submit" :disabled="write.saving.value" data-testid="group-add-save">
          {{ write.saving.value ? 'Adding…' : 'Add' }}
        </SettingsPillButton>
        <SettingsPillButton :disabled="write.saving.value" data-testid="group-add-cancel" @click="emit('cancel')">
          Cancel
        </SettingsPillButton>
      </template>
    </div>

    <SettingsConfirmDialog
      v-if="confirmRemove && group"
      :title="`Remove the ${group.name} group?`"
      message="Events that name this group are no longer for its members. The people stay."
      confirm-label="Remove"
      tone="danger"
      @confirm="remove"
      @cancel="confirmRemove = false"
    />
  </form>
</template>

<style scoped>
.group-form {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 20px 24px;
  border-radius: 24px;
  background: var(--bg);
}

.grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px 20px;
}

.id-input {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}

.members {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}

.members legend {
  padding: 0;
  margin-bottom: 8px;
}

.member {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 52px;
  padding: 0 16px;
  border: 2px solid var(--line);
  border-radius: 16px;
  background: var(--surface);
  cursor: pointer;
  touch-action: manipulation;
}

.member.on {
  border-color: var(--accent);
}

.member:focus-within {
  outline: 3px solid var(--accent);
  outline-offset: 2px;
}

.tick {
  flex: none;
  width: 24px;
  height: 24px;
  margin: 0;
  accent-color: var(--accent);
}

.member-name {
  min-width: 0;
  overflow-wrap: anywhere;
  font-size: 17px;
  font-weight: 700;
}

.foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 16px;
}

.actions {
  flex: 1;
}

@media (max-width: 760px) {
  .grid {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 520px) {
  .group-form {
    padding: 16px;
  }
}
</style>

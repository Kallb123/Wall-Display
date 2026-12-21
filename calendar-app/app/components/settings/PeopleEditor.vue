<script setup lang="ts">
import { Pencil, Trash2 } from 'lucide-vue-next'
import type { GroupSettings, PeopleStatus, PersonPreferences, PersonPreferencesEntry } from '../../../shared/settings'
import { aliasErrors, fieldError } from '~/utils/people'
import { personUpdate } from '~/utils/personColour'
import { SERVER_UNREACHABLE } from '~/utils/settings'
import '~/assets/special-days-form.css'

// The people and groups on the People tab (issue 207): add, edit (name,
// aliases, colour and letter, with a live preview of how they look on the wall
// in both themes) and remove people, and the same for groups. A save is
// applied at once: the wall, the star chart and the special days pick it up
// straight away. A person's id is chosen when they are added and never changes.

const emit = defineEmits<{ changed: [] }>()

const people = ref<PersonPreferencesEntry[] | null>(null)
const groups = ref<GroupSettings[]>([])
const failed = ref(false)

function apply(status: PeopleStatus) {
  people.value = status.people
  groups.value = status.groups
}

/** A write answered: shows the list as it is now, and tells the page. */
function wrote(status: PeopleStatus) {
  apply(status)
  emit('changed')
}

onMounted(async () => {
  try {
    apply(await $fetch<PeopleStatus>('/api/settings/people'))
  } catch {
    failed.value = true
  }
})

const pin = usePinRequest(SERVER_UNREACHABLE)
const edit = useSettingsWrite<PeopleStatus>(pin)
const removal = useSettingsWrite<PeopleStatus>(pin)

/** The person being edited, and what the form holds for them. */
const openId = ref<string | null>(null)
const draft = ref<PersonPreferences>({ name: '', aliases: [], colour: '', initial: '' })
const lookValid = ref(true)
const confirmRemove = ref<PersonPreferencesEntry | null>(null)
/** What happened to a person who has gone from the list. */
const note = ref<string | null>(null)
const nameId = useId()

const open = computed(() => people.value?.find(person => person.id === openId.value) ?? null)

function toggle(person: PersonPreferencesEntry) {
  note.value = null
  removal.clear()
  if (openId.value === person.id) {
    openId.value = null
    return
  }
  openId.value = person.id
  draft.value = { ...person.values, aliases: [...person.values.aliases] }
  edit.clear()
}

const look = computed({
  get: () => ({ colour: draft.value.colour, initial: draft.value.initial }),
  set: (value) => {
    draft.value = { ...draft.value, ...value }
  },
})

const nameBlank = computed(() => draft.value.name.trim() === '')
const update = computed(() => open.value ? personUpdate(open.value, draft.value) : null)
const dirty = computed(() => update.value !== null)

/** What each row shows: the draft for the person being edited, so the circle in the list changes as you pick. */
function shown(person: PersonPreferencesEntry): PersonPreferences {
  return person.id === openId.value ? draft.value : person.values
}

const others = computed(() => (people.value ?? [])
  .filter(person => person.id !== openId.value)
  .map(person => ({ id: person.id, name: person.values.name, colour: person.values.colour, initial: person.values.initial })))

function resetDraft(entry: PersonPreferencesEntry) {
  draft.value = { ...entry.values, aliases: [...entry.values.aliases] }
}

async function save() {
  const person = open.value
  const body = update.value
  if (!person || !body || nameBlank.value || !lookValid.value) return
  const url = `/api/settings/people/${encodeURIComponent(person.id)}`
  await edit.run(
    headers => $fetch<PeopleStatus>(url, { method: 'PUT', body, headers }),
    (status) => {
      wrote(status)
      const saved = status.people.find(entry => entry.id === person.id)
      if (saved) resetDraft(saved)
    },
    'Saved. The wall picks it up straight away.',
  )
}

function discard() {
  if (open.value) resetDraft(open.value)
  edit.clear()
}

async function remove() {
  const person = confirmRemove.value
  confirmRemove.value = null
  if (!person) return
  note.value = null
  await removal.run(
    headers => $fetch<PeopleStatus>(`/api/settings/people/${encodeURIComponent(person.id)}`, { method: 'DELETE', headers }),
    (status) => {
      wrote(status)
      openId.value = null
      note.value = `Removed ${person.values.name}. The wall picks it up straight away.`
    },
    'Removed.',
  )
}
</script>

<template>
  <div class="people-editor">
    <p v-if="failed" class="none" data-testid="people-failed">
      {{ SERVER_UNREACHABLE }}
    </p>
    <template v-else-if="people">
      <section class="section" aria-label="People">
        <ul class="list">
          <li v-for="person in people" :key="person.id" class="person" :class="{ open: openId === person.id }" :data-person="person.id" data-testid="setup-person">
            <div class="item">
              <SettingsPersonBadge :person="shown(person)" :size="36" />
              <div class="item-text">
                <span class="item-title">{{ shown(person).name }} <code class="id">{{ person.id }}</code></span>
                <span v-if="person.values.aliases.length" class="sub">Also {{ person.values.aliases.join(', ') }}</span>
              </div>
              <button
                type="button"
                class="edit"
                :aria-expanded="openId === person.id"
                :aria-controls="`person-editor-${person.id}`"
                data-testid="person-edit"
                @click="toggle(person)"
              >
                <AppIcon :icon="Pencil" :size="18" />
                {{ openId === person.id ? 'Close' : 'Edit' }}
              </button>
            </div>

            <form v-if="openId === person.id" :id="`person-editor-${person.id}`" class="editor" :aria-label="`${person.values.name}`" novalidate data-testid="person-editor" @submit.prevent="save">
              <div class="identity">
                <div class="sd-field">
                  <label :for="nameId" class="sd-label">Name</label>
                  <input
                    :id="nameId"
                    v-model="draft.name"
                    class="sd-input"
                    autocomplete="off"
                    :aria-invalid="nameBlank || fieldError(edit.fieldErrors.value, 'name') !== undefined"
                    data-testid="name-input"
                  >
                  <p v-if="nameBlank" class="sd-error" data-testid="field-error">
                    Name is needed
                  </p>
                  <p v-else-if="fieldError(edit.fieldErrors.value, 'name')" class="sd-error" data-testid="field-error">
                    Name {{ fieldError(edit.fieldErrors.value, 'name') }}
                  </p>
                </div>
                <SettingsAliasInput
                  v-model="draft.aliases"
                  label="Aliases"
                  name="alias"
                  :errors="aliasErrors(edit.fieldErrors.value)"
                  :error="fieldError(edit.fieldErrors.value, 'aliases')"
                  :disabled="edit.saving.value"
                  hint="Other names an event may use for them, such as Mummy."
                />
              </div>

              <SettingsPersonLook
                v-model="look"
                v-model:valid="lookValid"
                :name="draft.name"
                :others="others"
                :id-prefix="`person-${person.id}`"
                :errors="{ colour: fieldError(edit.fieldErrors.value, 'colour'), initial: fieldError(edit.fieldErrors.value, 'initial') }"
              />

              <SettingsNotice v-for="text in edit.problems.value" :key="text" tone="error" data-testid="person-problem">
                {{ text }}
              </SettingsNotice>
              <SettingsNotice v-if="edit.outcome.value" :tone="edit.outcome.value.tone" class="outcome" data-testid="person-outcome">
                {{ edit.outcome.value.text }}
              </SettingsNotice>

              <div class="foot">
                <SettingsPreferenceActions :dirty="dirty" :saving="edit.saving.value" class="actions" @save="save" @discard="discard" />
                <SettingsPillButton :disabled="edit.saving.value || removal.saving.value" data-testid="person-remove" @click="confirmRemove = person">
                  <AppIcon :icon="Trash2" :size="18" />
                  Remove
                </SettingsPillButton>
              </div>
            </form>
          </li>
        </ul>

        <SettingsNotice v-for="text in removal.problems.value" :key="text" tone="error" data-testid="removal-problem">
          {{ text }}
        </SettingsNotice>
        <SettingsNotice v-if="removal.outcome.value?.tone === 'error'" tone="error" data-testid="removal-outcome">
          {{ removal.outcome.value.text }}
        </SettingsNotice>
        <SettingsNotice v-if="note" data-testid="people-note">
          {{ note }}
        </SettingsNotice>

        <SettingsPersonAdd :people="people" :pin="pin" @saved="wrote" />
      </section>

      <section class="section" aria-label="Groups">
        <h3 class="subhead">
          Groups
        </h3>
        <SettingsGroupsEditor :groups="groups" :people="people" :pin="pin" @saved="wrote" />
      </section>
    </template>

    <SettingsConfirmDialog
      v-if="confirmRemove"
      :title="`Remove ${confirmRemove.values.name}?`"
      message="Events that named them are no longer for them. If a calendar, group or rule still uses them, you will be told what."
      confirm-label="Remove"
      tone="danger"
      @confirm="remove"
      @cancel="confirmRemove = null"
    />

    <SettingsPinDialog
      v-if="pin.pinNeeded.value"
      :message="pin.pinMessage.value"
      :checking="pin.checkingPin.value"
      @submit="pin.submitPin"
      @cancel="pin.cancelPin"
    />
  </div>
</template>

<style scoped>
.people-editor {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.list {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}
.person {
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
.edit {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  padding: 0 18px;
  border: 2px solid var(--line);
  border-radius: var(--radius-pill);
  background: var(--bg);
  color: var(--text);
  font: inherit;
  font-size: 15px;
  font-weight: 700;
  cursor: pointer;
  touch-action: manipulation;
}
.edit[aria-expanded='true'] {
  border-color: var(--accent);
}
.edit:focus-visible {
  outline: 3px solid var(--accent);
  outline-offset: 2px;
}

.section {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.subhead {
  margin: 8px 0 0;
  font-family: var(--font-display);
  font-size: 22px;
  font-weight: 400;
}

.editor {
  display: flex;
  flex-direction: column;
  gap: 16px;
  margin: 4px 0 16px;
  padding: 20px 24px;
  border-radius: 24px;
  background: var(--bg);
}

.identity {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px 20px;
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
  .identity {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 520px) {
  .editor {
    padding: 16px;
  }
}
</style>

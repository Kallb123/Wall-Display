<script setup lang="ts">
import { Plus } from 'lucide-vue-next'
import type { PeopleStatus, PersonPreferencesEntry } from '../../../shared/settings'
import { aliasErrors, fieldError, newPersonForm, personCreateBody, personFormProblems, withName } from '~/utils/people'
import type { PersonForm } from '~/utils/people'
import '~/assets/special-days-form.css'

// "Add person" on the People tab: name, an id (suggested from the name, and
// editable until the person is saved: nothing can change it after), their
// colour and letter, and the other names events use for them. A save is
// applied at once: the wall, the star chart and the special days all know the
// new person straight away.

const props = defineProps<{
  people: readonly PersonPreferencesEntry[]
  pin: ReturnType<typeof usePinRequest>
}>()

const emit = defineEmits<{ saved: [status: PeopleStatus] }>()

const write = useSettingsWrite<PeopleStatus>(props.pin)
const open = ref(false)
const form = ref<PersonForm>(newPersonForm([]))
const lookValid = ref(true)
/** Add was pressed once: what is missing is shown, and kept up to date as it is filled in. */
const attempted = ref(false)
const nameId = useId()
const idId = useId()

const look = computed({
  get: () => ({ colour: form.value.colour, initial: form.value.initial }),
  set: (value) => {
    form.value = { ...form.value, ...value }
  },
})

const others = computed(() => props.people.map(person => ({ id: person.id, name: person.values.name, colour: person.values.colour, initial: person.values.initial })))
const missing = computed(() => attempted.value ? personFormProblems(form.value) : {})
/** The problem with a field: what is missing here, or what the server said. */
const problem = (path: string) => missing.value[path] ?? fieldError(write.fieldErrors.value, path)

function start() {
  form.value = newPersonForm(props.people.map(person => person.values))
  attempted.value = false
  write.clear()
  open.value = true
}

function cancel() {
  open.value = false
  write.clear()
}

async function add() {
  attempted.value = true
  write.clear()
  if (Object.keys(personFormProblems(form.value)).length > 0 || !lookValid.value) return
  const body = personCreateBody(form.value)
  const added = await write.run(
    headers => $fetch<PeopleStatus>('/api/settings/people', { method: 'POST', body, headers }),
    status => emit('saved', status),
    `Added ${body.name}. The wall picks them up straight away.`,
  )
  if (added) open.value = false
}
</script>

<template>
  <div class="person-add" data-testid="person-add">
    <form v-if="open" class="form" aria-label="Add person" novalidate data-testid="person-add-form" @submit.prevent="add">
      <div class="grid">
        <div class="sd-field">
          <label :for="nameId" class="sd-label">Name</label>
          <input
            :id="nameId"
            class="sd-input"
            autocomplete="off"
            :value="form.name"
            :aria-invalid="problem('name') !== undefined"
            data-testid="add-name"
            @input="form = withName(form, ($event.target as HTMLInputElement).value)"
          >
          <p v-if="problem('name')" class="sd-error" data-testid="field-error">
            Name {{ problem('name') }}
          </p>
        </div>
        <div class="sd-field">
          <label :for="idId" class="sd-label">Id</label>
          <input
            :id="idId"
            class="sd-input id-input"
            autocomplete="off"
            autocapitalize="none"
            spellcheck="false"
            :value="form.id"
            :aria-invalid="problem('id') !== undefined"
            data-testid="add-id"
            @input="form = { ...form, id: ($event.target as HTMLInputElement).value, idEdited: true }"
          >
          <p v-if="problem('id')" class="sd-error" data-testid="field-error">
            Id {{ problem('id') }}
          </p>
          <p v-else class="sd-hint">
            Calendars and groups refer to the id. It can't be changed once the person is added.
          </p>
        </div>
      </div>

      <SettingsAliasInput
        v-model="form.aliases"
        label="Aliases"
        name="add-alias"
        :errors="aliasErrors(write.fieldErrors.value)"
        :error="fieldError(write.fieldErrors.value, 'aliases')"
        :disabled="write.saving.value"
        hint="Other names an event may use for them, such as Mummy."
      />

      <SettingsPersonLook
        v-model="look"
        v-model:valid="lookValid"
        :name="form.name"
        :others="others"
        id-prefix="add"
        :errors="{ colour: fieldError(write.fieldErrors.value, 'colour'), initial: fieldError(write.fieldErrors.value, 'initial') }"
        optional-initial
      />

      <SettingsNotice v-for="text in write.problems.value" :key="text" tone="error" data-testid="person-add-problem">
        {{ text }}
      </SettingsNotice>
      <SettingsNotice v-if="write.outcome.value?.tone === 'error'" tone="error" data-testid="person-add-outcome">
        {{ write.outcome.value.text }}
      </SettingsNotice>

      <div class="foot">
        <SettingsPillButton variant="primary" type="submit" :disabled="write.saving.value" data-testid="add-save">
          {{ write.saving.value ? 'Adding…' : 'Add' }}
        </SettingsPillButton>
        <SettingsPillButton :disabled="write.saving.value" data-testid="add-cancel" @click="cancel">
          Cancel
        </SettingsPillButton>
      </div>
    </form>

    <template v-else>
      <SettingsNotice v-if="write.outcome.value?.tone === 'note'" tone="note" data-testid="person-add-outcome">
        {{ write.outcome.value.text }}
      </SettingsNotice>
      <div>
        <SettingsPillButton data-testid="person-add-open" @click="start">
          <AppIcon :icon="Plus" :size="18" />
          Add person
        </SettingsPillButton>
      </div>
    </template>
  </div>
</template>

<style scoped>
.person-add {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.form {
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

.foot {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

@media (max-width: 760px) {
  .grid {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 520px) {
  .form {
    padding: 16px;
  }
}
</style>

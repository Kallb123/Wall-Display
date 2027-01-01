<script setup lang="ts">
import { Plus, Trash2 } from 'lucide-vue-next'
import type { BinSettings } from '../../../shared/settings'
import { sameJson } from '../../../shared/same-json'
import { BIN_PALETTE, DEFAULT_REMIND_FROM, binErrors, binsBody, binsDraft, freeBinColour, newBinDraft } from '~/utils/binEditor'
import '~/assets/special-days-form.css'
import '~/assets/setup-editors.css'

// The bin days, on the Calendars tab: the kinds of bin, each with a name, a
// colour and the text its events have, and when the wall reminds of them. Saved
// as one, and applied at once: the walls read their events again.

const props = defineProps<{
  settings: BinSettings
  pin: ReturnType<typeof usePinRequest>
}>()

const emit = defineEmits<{ saved: [settings: BinSettings] }>()

const id = useId()
const write = useSettingsWrite<BinSettings>(props.pin)
const draft = ref(binsDraft(props.settings))
const submitted = ref(false)
watch(() => props.settings, (next) => {
  draft.value = binsDraft(next)
})

const body = computed(() => binsBody(draft.value))
const dirty = computed(() => !sameJson(body.value, binsBody(binsDraft(props.settings))))
const errors = computed<Record<string, string>>(() => ({ ...(submitted.value ? binErrors(draft.value) : {}), ...write.fieldErrors.value }))
const errorOf = (index: number, key: string) => errors.value[`types[${index}].${key}`]

function add() {
  write.clear()
  submitted.value = false
  draft.value.bins.push(newBinDraft({ colour: freeBinColour(draft.value.bins) }))
}

function remove(index: number) {
  write.clear()
  draft.value.bins.splice(index, 1)
}

function toggleReminder() {
  draft.value.remindFrom = draft.value.remindFrom === null ? DEFAULT_REMIND_FROM : null
}

function toggleWhere(index: number, where: 'title' | 'description') {
  const bin = draft.value.bins[index]!
  bin.matchIn = bin.matchIn.includes(where) ? bin.matchIn.filter(other => other !== where) : [...bin.matchIn, where]
}

async function save() {
  submitted.value = true
  if (Object.keys(binErrors(draft.value)).length > 0) return
  const saved = await write.run(
    headers => $fetch<BinSettings>('/api/settings/bins', { method: 'PUT', body: body.value, headers }),
    answer => emit('saved', answer),
    'Saved. The wall is showing the change.',
  )
  if (saved) submitted.value = false
}

function discard() {
  draft.value = binsDraft(props.settings)
  submitted.value = false
  write.clear()
}
</script>

<template>
  <form class="se-form" aria-label="Bin days" novalidate data-testid="bins-form" @submit.prevent="save">
    <p v-if="draft.bins.length === 0" class="se-none" data-testid="no-bins">
      No bins yet. Add one for each bin you put out, such as a blue one for events with "recycling" in the title.
    </p>
    <ol v-else class="bins">
      <li v-for="(bin, index) in draft.bins" :key="bin.key" class="bin" data-testid="bin">
        <div class="head">
          <BinIcon class="sample" :colour="bin.colour" :initial="[...bin.initial.trim()][0]" data-testid="bin-preview" />
          <div class="sd-field text">
            <label :for="`${id}-${bin.key}-name`" class="sd-label">Name</label>
            <input
              :id="`${id}-${bin.key}-name`"
              v-model="bin.name"
              class="sd-input"
              type="text"
              autocomplete="off"
              placeholder="Recycling"
              :aria-invalid="errorOf(index, 'name') ? 'true' : undefined"
              data-testid="bin-name"
            >
          </div>
          <div class="sd-field text">
            <label :for="`${id}-${bin.key}-match`" class="sd-label">Events that include</label>
            <input
              :id="`${id}-${bin.key}-match`"
              v-model="bin.match"
              class="sd-input"
              type="text"
              autocomplete="off"
              autocapitalize="off"
              spellcheck="false"
              placeholder="recycling"
              :aria-invalid="errorOf(index, 'match') ? 'true' : undefined"
              data-testid="bin-match"
            >
          </div>
          <div class="sd-field letter">
            <label :for="`${id}-${bin.key}-initial`" class="sd-label">Letter</label>
            <input
              :id="`${id}-${bin.key}-initial`"
              v-model="bin.initial"
              class="sd-input"
              type="text"
              autocomplete="off"
              maxlength="2"
              :aria-invalid="errorOf(index, 'initial') ? 'true' : undefined"
              data-testid="bin-initial"
            >
          </div>
          <button type="button" class="se-icon-button" :disabled="write.saving.value" :aria-label="`Remove bin ${index + 1}`" data-testid="bin-remove" @click="remove(index)">
            <AppIcon :icon="Trash2" :size="20" />
          </button>
        </div>
        <p v-if="errorOf(index, 'name')" class="sd-error" data-testid="bin-error">
          Name {{ errorOf(index, 'name') }}
        </p>
        <p v-if="errorOf(index, 'match')" class="sd-error" data-testid="bin-error">
          Text {{ errorOf(index, 'match') }}
        </p>

        <p v-if="errorOf(index, 'initial')" class="sd-error" data-testid="bin-error">
          Letter {{ errorOf(index, 'initial') }}
        </p>

        <div class="sd-field">
          <span :id="`${id}-${bin.key}-where`" class="sd-label">Look in</span>
          <div class="sd-pills" role="group" :aria-labelledby="`${id}-${bin.key}-where`">
            <label v-for="where in (['title', 'description'] as const)" :key="where" class="sd-pill">
              <input type="checkbox" :checked="bin.matchIn.includes(where)" :data-testid="`bin-in-${where}`" @change="toggleWhere(index, where)">
              <span class="face">{{ where === 'title' ? 'Title' : 'Description' }}</span>
            </label>
          </div>
          <p v-if="errorOf(index, 'match_in')" class="sd-error" data-testid="bin-error">
            Where to look {{ errorOf(index, 'match_in') }}
          </p>
        </div>

        <div class="sd-field">
          <span :id="`${id}-${bin.key}-colour`" class="sd-label">Colour</span>
          <SettingsEventColourPicker v-model="bin.colour" :labelledby="`${id}-${bin.key}-colour`" :palette="BIN_PALETTE" />
          <p v-if="errorOf(index, 'colour')" class="sd-error" data-testid="bin-error">
            Colour {{ errorOf(index, 'colour') }}
          </p>
        </div>
      </li>
    </ol>
    <p v-if="draft.bins.length > 0" class="sd-hint">
      Capitals don't matter. Use | between words to match any of them, such as garden|food waste (it is a regular expression). An event that matches several bins shows them all. A letter is optional, and tells apart two bins of the same colour.
    </p>
    <div>
      <SettingsPillButton :disabled="write.saving.value" data-testid="add-bin" @click="add">
        <AppIcon :icon="Plus" :size="20" />
        Add bin
      </SettingsPillButton>
    </div>

    <div v-if="draft.bins.length > 0" class="sd-field">
      <span :id="`${id}-remind`" class="sd-label">Remind the evening before</span>
      <div class="remind">
        <button type="button" class="sd-switch" role="switch" :aria-checked="draft.remindFrom !== null" :aria-labelledby="`${id}-remind`" data-testid="bin-remind" @click="toggleReminder">
          <span class="track" aria-hidden="true"><span class="knob" /></span>
          <span>{{ draft.remindFrom === null ? 'Off' : 'From' }}</span>
        </button>
        <input
          v-if="draft.remindFrom !== null"
          v-model="draft.remindFrom"
          class="sd-input time"
          type="time"
          aria-label="Remind from"
          :aria-invalid="errors.remind_from ? 'true' : undefined"
          data-testid="bin-remind-from"
        >
      </div>
      <p v-if="errors.remind_from" class="sd-error" data-testid="bin-error">
        The reminder {{ errors.remind_from }}
      </p>
      <p class="sd-hint">
        Until midnight, the wall says which bins go out tonight.
      </p>
    </div>

    <SettingsNotice v-for="text in write.problems.value" :key="text" tone="error">
      {{ text }}
    </SettingsNotice>
    <SettingsNotice v-if="write.outcome.value" :tone="write.outcome.value.tone" data-testid="bins-outcome">
      {{ write.outcome.value.text }}
    </SettingsNotice>
    <SettingsPreferenceActions v-if="dirty || draft.bins.length > 0" :dirty="dirty" :saving="write.saving.value" @save="save" @discard="discard" />
  </form>
</template>

<style scoped>
.bins {
  display: flex;
  flex-direction: column;
  gap: 16px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.bin {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 18px;
  border: 2px solid var(--line);
  border-radius: 24px;
}

.head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 14px;
}

.sample {
  align-self: flex-end;
  margin-bottom: 4px;
  font-size: 40px;
}

.text {
  flex: 1;
  min-width: 180px;
}

.letter {
  width: 80px;
}

.remind {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px 16px;
}

.time {
  width: 150px;
}
</style>

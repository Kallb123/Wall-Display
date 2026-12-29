<script setup lang="ts">
import { ArrowDown, ArrowUp, Trash2, Users } from 'lucide-vue-next'
import { WEEKDAYS } from '../../../shared/schedule-windows'
import type { CalendarRuleDay } from '../../../shared/settings'
import { CALENDAR_DAY_LABELS, calendarRulePastMidnight, calendarRuleSummary } from '~/utils/calendarEditor'
import type { CalendarAudience, CalendarRuleDraft, CalendarRuleErrors } from '~/utils/calendarEditor'
import '~/assets/special-days-form.css'

// One rule of a calendar (issue 207): what it matches (text, a time window,
// days) and what it gives the events that match (people, groups, an icon, a casing).
// Rules are tried in order and the first with an icon wins, so each can be
// moved up and down. What is wrong with it is passed in, by field.

const props = defineProps<{
  index: number
  count: number
  audience: CalendarAudience[]
  errors: CalendarRuleErrors
  disabled?: boolean
}>()

const emit = defineEmits<{
  move: [by: -1 | 1]
  remove: []
}>()

const rule = defineModel<CalendarRuleDraft>({ required: true })
const id = useId()

function toggleDay(day: CalendarRuleDay) {
  const days = rule.value.days.includes(day) ? rule.value.days.filter(other => other !== day) : [...rule.value.days, day]
  rule.value = { ...rule.value, days: WEEKDAYS.filter(other => days.includes(other)) }
}

function togglePerson(personId: string) {
  const people = rule.value.people.includes(personId) ? rule.value.people.filter(other => other !== personId) : [...rule.value.people, personId]
  rule.value = { ...rule.value, people }
}

/** Ids the rule names that are no longer a person or group, so they can be seen and unticked. */
const unknown = computed(() => rule.value.people.filter(personId => !props.audience.some(entry => entry.id === personId)))

function set<K extends keyof CalendarRuleDraft>(key: K, value: CalendarRuleDraft[K]) {
  rule.value = { ...rule.value, [key]: value }
}
</script>

<template>
  <li class="rule" :data-rule="index" data-testid="rule">
    <div class="head">
      <h4 class="title">
        <span class="number">Rule {{ index + 1 }}</span>
        <span class="summary" data-testid="rule-summary">{{ calendarRuleSummary(rule) }}</span>
      </h4>
      <div class="tools">
        <button type="button" class="tool" :disabled="disabled || index === 0" :aria-label="`Move rule ${index + 1} up`" data-testid="rule-up" @click="emit('move', -1)">
          <AppIcon :icon="ArrowUp" :size="20" />
        </button>
        <button type="button" class="tool" :disabled="disabled || index === count - 1" :aria-label="`Move rule ${index + 1} down`" data-testid="rule-down" @click="emit('move', 1)">
          <AppIcon :icon="ArrowDown" :size="20" />
        </button>
        <button type="button" class="tool" :disabled="disabled" :aria-label="`Remove rule ${index + 1}`" data-testid="rule-remove" @click="emit('remove')">
          <AppIcon :icon="Trash2" :size="20" />
        </button>
      </div>
    </div>

    <div class="sd-field">
      <label :for="`${id}-match`" class="sd-label">Text to match</label>
      <input
        :id="`${id}-match`"
        :value="rule.match"
        class="sd-input"
        type="text"
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
        placeholder="swimming|football"
        :aria-invalid="errors.match ? 'true' : undefined"
        :aria-describedby="`${id}-match-note`"
        data-testid="rule-match"
        @input="set('match', ($event.target as HTMLInputElement).value)"
      >
      <p v-if="errors.match" :id="`${id}-match-note`" class="sd-error" data-testid="rule-error-match">
        Text {{ errors.match }}
      </p>
      <p v-else :id="`${id}-match-note`" class="sd-hint">
        A regular expression, matched in the title and description, ignoring capitals.
      </p>
    </div>

    <div class="row">
      <div class="sd-field">
        <label :for="`${id}-from`" class="sd-label">From</label>
        <input :id="`${id}-from`" :value="rule.from" class="sd-input" type="time" :aria-invalid="errors.from ? 'true' : undefined" data-testid="rule-from" @input="set('from', ($event.target as HTMLInputElement).value)">
        <p v-if="errors.from" class="sd-error" data-testid="rule-error-from">
          From {{ errors.from }}
        </p>
      </div>
      <div class="sd-field">
        <label :for="`${id}-to`" class="sd-label">To</label>
        <input :id="`${id}-to`" :value="rule.to" class="sd-input" type="time" :aria-invalid="errors.to ? 'true' : undefined" data-testid="rule-to" @input="set('to', ($event.target as HTMLInputElement).value)">
        <p v-if="errors.to" class="sd-error" data-testid="rule-error-to">
          To {{ errors.to }}
        </p>
      </div>
    </div>
    <p class="sd-hint" data-testid="rule-window-note">
      <template v-if="calendarRulePastMidnight(rule)">
        This window runs past midnight: it covers events that start from {{ rule.from }} until {{ rule.to }} the next morning.
      </template>
      <template v-else>
        The time an event starts. Leave both empty for any time. If From is later than To, the window runs past midnight. All-day events never match a rule with a time.
      </template>
    </p>

    <div class="sd-field">
      <span :id="`${id}-days`" class="sd-label">Days</span>
      <div class="sd-pills" role="group" :aria-labelledby="`${id}-days`">
        <label v-for="day in WEEKDAYS" :key="day" class="sd-pill">
          <input type="checkbox" :checked="rule.days.includes(day)" :data-testid="`rule-day-${day}`" @change="toggleDay(day)">
          <span class="face">{{ CALENDAR_DAY_LABELS[day] }}</span>
        </label>
      </div>
      <p v-if="errors.days" class="sd-error" data-testid="rule-error-days">
        Days {{ errors.days }}
      </p>
      <p v-else class="sd-hint">
        The day the event starts. None ticked means any day.
      </p>
    </div>

    <div class="sd-field">
      <span :id="`${id}-people`" class="sd-label">Gives the event to</span>
      <div class="sd-pills" role="group" :aria-labelledby="`${id}-people`">
        <label v-for="entry in audience" :key="entry.id" class="sd-pill">
          <input type="checkbox" :checked="rule.people.includes(entry.id)" :data-testid="`rule-person-${entry.id}`" @change="togglePerson(entry.id)">
          <span class="face">
            <AppIcon v-if="entry.group" :icon="Users" :size="16" class="group-icon" />
            {{ entry.name }}
            <span v-if="entry.group" class="group-tag">group</span>
          </span>
        </label>
        <label v-for="other in unknown" :key="other" class="sd-pill">
          <input type="checkbox" checked :data-testid="`rule-person-${other}`" @change="togglePerson(other)">
          <span class="face">{{ other }} (not found)</span>
        </label>
      </div>
      <p v-if="errors.people" class="sd-error" data-testid="rule-error-people">
        People {{ errors.people }}
      </p>
      <p v-else class="sd-hint">
        Leave everyone unticked for a rule that only adds an icon or a casing.
      </p>
    </div>

    <div class="sd-field icon-field">
      <label :for="`${id}-icon`" class="sd-label">Icon</label>
      <input
        :id="`${id}-icon`"
        :value="rule.icon"
        class="sd-input"
        type="text"
        autocomplete="off"
        placeholder="🏊"
        :aria-invalid="errors.icon ? 'true' : undefined"
        data-testid="rule-icon"
        @input="set('icon', ($event.target as HTMLInputElement).value)"
      >
      <p v-if="errors.icon" class="sd-error" data-testid="rule-error-icon">
        Icon {{ errors.icon }}
      </p>
      <p v-else class="sd-hint">
        One emoji. The first matching rule with an icon decides the event's icon.
      </p>
    </div>

    <div class="sd-field">
      <span :id="`${id}-casing`" class="sd-label">Title casing</span>
      <SettingsEventCasingPicker :model-value="rule.casing" :labelledby="`${id}-casing`" none-label="No change" @update:model-value="set('casing', $event)" />
      <p v-if="errors.casing" class="sd-error" data-testid="rule-error-casing">
        Casing {{ errors.casing }}
      </p>
      <p v-else class="sd-hint">
        The first matching rule with a casing decides how the title is written.
      </p>
    </div>

    <p v-for="message in errors.general" :key="message" class="sd-error" data-testid="rule-error-general">
      Rule {{ index + 1 }} {{ message }}
    </p>
  </li>
</template>

<style scoped>
.rule {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 18px;
  border: 2px solid var(--line);
  border-radius: 24px;
  list-style: none;
}

.head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
}

.title {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 12px;
  min-width: 0;
  margin: 0;
  font-size: 17px;
}

.number {
  font-family: var(--font-display);
  font-size: 22px;
  font-weight: 400;
}

.summary {
  min-width: 0;
  overflow-wrap: anywhere;
  color: var(--muted);
  font-weight: 600;
}

.tools {
  display: flex;
  gap: 6px;
}

.tool {
  display: inline-grid;
  place-items: center;
  width: 48px;
  height: 48px;
  padding: 0;
  border: 2px solid var(--line);
  border-radius: 50%;
  background: var(--bg);
  color: inherit;
  cursor: pointer;
}

.tool:disabled {
  opacity: 0.4;
  cursor: default;
}

.tool:focus-visible {
  outline: 3px solid var(--accent);
  outline-offset: 2px;
}

.row {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}

.icon-field {
  max-width: 220px;
}

@media (max-width: 640px) {
  .row {
    grid-template-columns: minmax(0, 1fr);
  }
}

.group-icon {
  margin-right: 6px;
}

.group-tag {
  margin-left: 8px;
  color: var(--muted);
  font-size: 13px;
}

.sd-pill input:checked + .face .group-tag {
  color: inherit;
  opacity: 0.8;
}
</style>

<script setup lang="ts">
import StarsManager from '~/components/stars/StarsManager.vue'
import '~/assets/settings-cards.css'

// The People tab: everyone the calendars are for, and the groups they are in,
// then the star charts, which are kept per person.

useHead({ title: 'People · Settings' })

const stars = useTemplateRef('stars')
</script>

<template>
  <div class="sc-stack" data-testid="people-page">
    <p class="sc-intro">
      Everyone the calendars are for, with their colours and the other names events use for them, and who has a star chart.
    </p>

    <SettingsCard data-testid="people-card">
      <SettingsCardHead title="People and groups">
        <code>people</code> and <code>groups</code>. A person's or group's id is chosen when it is added and never changes.
      </SettingsCardHead>
      <!-- Someone added, renamed or removed is in the star charts below at once. -->
      <SettingsPeopleEditor @changed="stars?.load()" />
    </SettingsCard>

    <StarsManager id="stars" ref="stars" />
  </div>
</template>

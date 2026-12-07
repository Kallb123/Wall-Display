<script setup lang="ts">
import type { ViewProps } from '../../utils/views'
import AgendaView from './AgendaView.vue'

// A placeholder (PR 5.7a): the Classic agenda's drawing (mocks 5s to 5x and 6o,
// architecture §4.6a) replaces this file's template. Until then it draws the
// Soft agenda, marked as Classic so the model and the plumbing can be tested end
// to end. The marker falls through to AgendaView's root element.
const props = defineProps<ViewProps>()
</script>

<template>
  <AgendaView v-bind="props" data-style="classic" />
</template>

<script setup lang="ts">
import type { ViewProps } from '../../utils/views'
import MonthSoftView from './MonthSoftView.vue'

// A placeholder (PR 5.7a): the Classic month's drawing (mocks 1a, 1b and 5a to
// 5e, architecture §4.6a) replaces this file's template. Until then it draws
// the Soft month, marked as Classic so the model and the plumbing can be tested
// end to end. The marker falls through to MonthSoftView's root element.
const props = defineProps<ViewProps>()
</script>

<template>
  <MonthSoftView v-bind="props" data-style="classic" />
</template>

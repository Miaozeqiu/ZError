<template>
  <SegmentedControl v-model="selected" class="model-category-switch" label="模型类别" :options="options" />
</template>

<script setup lang="ts">
import { computed, watch } from 'vue'
import SegmentedControl from '../../../components/ui/SegmentedControl.vue'
import type { ModelSelectionCategory } from '../../../services/model/configTypes'

const props = withDefaults(defineProps<{ showSummary?: boolean }>(), { showSummary: true })
const selected = defineModel<ModelSelectionCategory>({ default: 'answer' })

const categories = [
  { value: 'answer', label: '答题' },
  { value: 'summary', label: '总结' },
  { value: 'agent', label: 'Agent' },
] as const

const options = computed(() => categories.filter(category => props.showSummary || category.value !== 'summary'))

watch(() => props.showSummary, (show) => {
  if (!show && selected.value === 'summary') selected.value = 'answer'
})
</script>

<style scoped>
.model-category-switch {
  --segmented-radius: 999px;
}
</style>

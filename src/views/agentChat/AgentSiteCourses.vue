<template>
  <section class="site-courses" :aria-label="site + '课程'">
    <header>
      <span>{{ site }} · 我学的课</span>
      <button v-if="actions" type="button" title="点击或拖到输入框引用全部课程"
        @pointerdown.stop="actions.start($event, all)" @click.stop="actions.click($event, all)">
        <Icon icon="lucide:quote" width="13" aria-hidden="true" />引用全部
      </button>
    </header>
    <div class="course-list" role="list">
      <div v-for="(course, i) in courses" :key="i" role="listitem">
        <button class="course" type="button" :aria-label="'引用课程「' + course.title + '」'"
          title="点击引用这门课，或拖到输入框"
          @pointerdown.stop="actions?.start($event, quote(course))"
          @click.stop="actions?.click($event, quote(course))">
          <AgentCourseCover :image="course.cover" />
          <span class="course-body">
            <span class="course-title">{{ course.title }}</span>
            <span v-if="course.teacher" class="teacher">{{ course.teacher }}</span>
          </span>
          <Icon icon="lucide:quote" width="15" aria-hidden="true" />
        </button>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, inject } from 'vue'
import { Icon } from '@iconify/vue/offline'
import type { SiteCourse } from '../../services/agent/siteCourses'
import { tableQuoteKey } from './useTableQuotes'
import AgentCourseCover from './AgentCourseCover.vue'

const props = defineProps<{ courses: SiteCourse[] }>()
const actions = inject(tableQuoteKey, null)
const site = computed(() => props.courses[0]?.siteName || '网站')
const quote = (course: SiteCourse) => course.siteName + ' · ' + course.title + (course.teacher ? '\n教师：' + course.teacher : '')
const all = computed(() => props.courses.map(quote).join('\n\n'))
</script>

<style scoped>
.site-courses {
  --rule: color-mix(in srgb, var(--text-primary) 8%, transparent);
  margin: 10px 0;
  max-width: 540px;
  border: 1px solid var(--rule);
  border-radius: 15px;
  background: var(--bg-secondary);
  box-shadow: 0 2px 5px rgb(0 0 0 / 3%);
  overflow: hidden;
}

.site-courses header, .site-courses button {
  display: flex;
  align-items: center;
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.5;
}

.site-courses header {
  justify-content: space-between;
  padding: 7px 10px 4px 16px;
}

.site-courses button {
  gap: 5px;
  padding: 4px 6px;
  background: transparent;
  border: none;
  border-radius: 8px;
  user-select: none;
  touch-action: none;
  cursor: grab;
}

.site-courses button:hover, .site-courses button:focus-visible {
  background: color-mix(in srgb, var(--text-primary) 4%, transparent);
  color: var(--text-primary);
}

.site-courses button:active { cursor: grabbing; }
.course-list { padding: 0 6px 6px; }
.course-list > div + div { border-top: 1px solid var(--rule); }
.site-courses .course {
  width: 100%;
  border-radius: 10px;
  text-align: left;
  gap: 12px;
  padding: 10px;
}

.course-body {
  display: grid;
  flex: 1;
  min-width: 0;
  gap: 3px;
  overflow-wrap: anywhere;
}

.course-title { color: var(--text-primary); font-size: 14px; font-weight: 500; }
.teacher { color: var(--text-secondary); }
.course .course-cover { width: clamp(60px, 15%, 80px); aspect-ratio: 24 / 13; }
</style>

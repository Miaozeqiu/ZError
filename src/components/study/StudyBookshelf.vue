<template>
  <section ref="shelf" class="shelf" aria-label="我的书架" :inert="!!openedId">
    <div class="collection">
      <header>
        <h1>我的书架</h1>
        <span v-if="subjects.length" class="count">{{ subjects.length }} 门课程</span>
        <button v-if="subjects.length" class="create" type="button" @click="emit('create')">
          <Icon icon="lucide:plus" width="16" />新建科目
        </button>
      </header>

      <p v-if="loading && !subjects.length" role="status">加载中…</p>
      <div v-else class="books">
        <article
          v-for="(subject, index) in subjects"
          :key="subject.id"
          :class="['volume', { opening: openedId === subject.id }]"
          @contextmenu.prevent="emit('menu', $event, subject)"
        >
          <button
            class="book"
            type="button"
            :data-id="subject.id"
            :aria-label="`打开${subject.name}`"
            :title="subject.id === recentId ? subject.name + ' · 上次学习' : subject.name"
            @click="emit('open', subject.id)"
          >
            <span :class="['cover', 'edition-' + edition(subject)]">
              <span class="serial">{{ String(index + 1).padStart(2, '0') }}</span>
              <span class="title" :class="{ long: subject.name.length > 6 }">{{ subject.name }}</span>
              <svg viewBox="0 0 220 162" preserveAspectRatio="none" aria-hidden="true" class="print">
                <g v-if="edition(subject) === 0">
                  <circle cx="154" cy="46" r="32" fill="#ffcb78" />
                  <path d="M0 55 Q64 53 125 107 T245 143 V162 H0Z" fill="#68b5a7" />
                  <path d="M0 148 C93 142 110 69 220 65 V162 H0Z" fill="#135752" />
                  <path v-for="n in 16" :key="n" d="M0 134 C93 128 110 55 220 51" :transform="`translate(0 ${n * 5})`" fill="none" stroke="#b9e2be" stroke-width="1.15" />
                </g>
                <g v-else-if="edition(subject) === 1">
                  <path d="M0 162 A162 162 0 0 1 162 0 V162Z" fill="#86c5ef" />
                  <path d="M24 162 A138 138 0 0 1 162 24 V162Z" fill="#212f70" />
                  <circle cx="162" cy="78" r="37" fill="#ffda89" />
                  <path v-for="n in 12" :key="n" d="M58 177 V146 A56 56 0 0 1 114 90 H224" :transform="`translate(${n * 5.5} ${n * 5.5})`" fill="none" stroke="#e6f4ff" stroke-width="2.5" />
                </g>
                <g v-else-if="edition(subject) === 2">
                  <circle cx="83" cy="51" r="38" fill="#ffe0ad" />
                  <path d="M0 162 V124 H44 V99 H88 V74 H132 V49 H176 V24 H220 V162Z" fill="#8d382b" />
                  <path d="M0 162 L220 24 V162Z" fill="#fca367" />
                  <path v-for="n in 14" :key="n" d="M0 162 L220 24" :transform="`translate(0 ${n * 9})`" fill="none" stroke="#ae4431" stroke-width="1.3" />
                </g>
                <g v-else>
                  <path d="M35 83 V49 A32 32 0 0 1 99 49 V83Z" fill="#f7bc87" />
                  <path d="M99 83 A66 66 0 0 1 165 17 V83Z" fill="#e9dfbb" />
                  <path d="M165 17 A66 66 0 0 1 231 83 H165Z" fill="#a29bcf" />
                  <path d="M-33 83 H35 V151 A68 68 0 0 1 -33 83 M35 151 A68 68 0 0 1 103 83 V151Z" fill="#a29bcf" />
                  <path d="M99 83 H165 V149 A66 66 0 0 1 99 83 M165 149 A66 66 0 0 1 231 83 V149Z" fill="#37305b" />
                  <circle cx="132" cy="116" r="24" fill="#ebdfb9" />
                </g>
              </svg>
              <span v-if="subject.id === recentId" class="bookmark" title="上次学习" />
            </span>
          </button>
          <footer>
            <span>{{ subject.node_count }} 个知识点</span>
            <span v-if="subject.node_count" class="progress">掌握度 {{ Math.round((subject.progress || 0) * 100) }}%</span>
            <button type="button" :aria-label="`${subject.name}的科目操作`" @click="emit('menu', $event, subject)">
              <Icon icon="lucide:ellipsis" width="18" />
            </button>
          </footer>
        </article>
        <button v-if="!subjects.length" class="new-book" type="button" @click="emit('create')">
          <Icon icon="lucide:plus" width="24" />新建科目
        </button>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue'
import { Icon } from '@iconify/vue/offline'
import type { StudySubject } from '../../services/app/database'

const props = defineProps<{
  subjects: StudySubject[]
  loading: boolean
  openedId: number | null
  recentId: number | null
}>()
const emit = defineEmits<{
  open: [id: number]
  create: []
  menu: [event: MouseEvent, subject: StudySubject]
}>()
const shelf = ref<HTMLElement>()
const edition = (subject: StudySubject) => (subject.id - 1) % 4

watch(() => props.openedId, (id, previous) => {
  if (!id && previous) shelf.value?.querySelector<HTMLButtonElement>(`[data-id="${previous}"]`)?.focus()
}, { flush: 'post' })
</script>

<style scoped>
.shelf {
  position: absolute;
  inset: 0;
  overflow: auto;
  background: var(--bg-secondary);
  z-index: 1;
}

.collection {
  max-width: 1080px;
  margin: auto;
  padding: clamp(30px, 6cqi, 76px) 6% 60px;
}

header, footer, button { display: flex; align-items: center; }
header { gap: 14px; margin-bottom: clamp(28px, 4cqi, 52px); }
h1 { margin: 0; font-size: 27px; letter-spacing: -.03em; font-weight: 650; }
.count, p { font-size: 14px; color: var(--text-secondary); }
button { border: none; padding: 0; color: inherit; background: transparent; }
button:focus-visible { outline: 2px solid var(--border-focus); outline-offset: 4px; }

.create {
  margin-left: auto;
  gap: 6px;
  font-size: 14px;
  padding: 9px 14px;
  color: var(--bg-secondary);
  background: var(--text-primary);
}

.create:hover { opacity: .85; }
.books {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 38px clamp(28px, 4.4cqi, 62px);
}
.volume { container-type: inline-size; }
.book, .new-book {
  width: 100%;
  aspect-ratio: 3 / 4;
  border-radius: 4px 9px 9px 4px;
}

.new-book {
  justify-content: center;
  flex-direction: column;
  gap: 10px;
  background: var(--hover-bg);
  color: var(--text-secondary);
  border: 1px dashed var(--border-primary);
  font-size: 15px;
}
.new-book:hover { background: var(--nav-item-bg-active); }

.book {
  position: relative;
  perspective: 850px;
  background: #e9e6dc;
  box-shadow: 0 2px 3px #18181021, 0 9px 15px -6px #18181038;
}

.book::before {
  content: '';
  position: absolute;
  inset: 1px 1px 2px 3px;
  background: linear-gradient(90deg, #cbc5b7, #faf9f2 24%), repeating-linear-gradient(#eeeae0 0 1px, #c9c4b9 1px 2px);
  background-size: 100% calc(100% - 4px), 100%;
  background-repeat: no-repeat;
  border-radius: inherit;
}

.cover {
  position: absolute;
  inset: 0 0 5px;
  overflow: hidden;
  border-radius: inherit;
  text-align: left;
  color: #fffdf4;
  transform-origin: left;
  backface-visibility: hidden;
  transition: transform .24s cubic-bezier(.2,.8,.2,1);
}
.edition-0 { background: #267973; }
.edition-1 { background: #355eb6; }
.edition-2 { background: #c95536; }
.edition-3 { background: #605489; }

.cover::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  background:
    linear-gradient(90deg, #0003, #fff2 1.4%, transparent 3%, #0002 5%, #0003 5.6%, #fff2 6.1%, transparent 8%),
    linear-gradient(125deg, #fff1, transparent 60%, #0001);
  box-shadow: inset 0 0 0 1px #0000000d;
}

.serial {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 13% 0 9% 14%;
  opacity: .84;
  font-size: 5.4cqi;
  font-weight: 500;
  letter-spacing: .09em;
}
.serial::after { content: ''; width: 17%; height: 1px; background: currentColor; }
.title {
  position: relative;
  z-index: 1;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
  margin: 0 7% 0 14%;
  font-size: 12.6cqi;
  font-weight: 650;
  line-height: 1.3;
  text-wrap: balance;
}
.title.long { font-size: 8.6cqi; }
.title.long + .print { max-height: 50%; }
.print { position: absolute; width: 100%; bottom: 0; left: 0; }
.bookmark {
  position: absolute;
  top: 0;
  right: 11%;
  width: 8%;
  height: 14%;
  background: #fff5d4;
  clip-path: polygon(0 0,100% 0,100% 100%,50% 80%,0 100%);
}

footer {
  font-size: clamp(11px, 5.8cqi, 14px);
  color: var(--text-secondary);
  margin-top: 13px;
  gap: 6px;
  flex-wrap: wrap;
}
.progress::before { content: '·'; margin-right: 6px; }
footer button { margin-left: auto; padding: 4px; border-radius: 5px; }
footer button:hover { background: var(--hover-bg); color: var(--text-primary); }

@container study (max-width: 980px) {
  .books { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}
@container study (max-width: 720px) {
  .books { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  h1 { font-size: 22px; }
}
@container study (max-width: 460px) {
  .count, .progress { display: none; }
  .books { gap: 24px 18px; }
}

@media (prefers-reduced-motion: no-preference) {
  .book:hover .cover { transform: rotateY(-9deg); }
  .book:active .cover { transform: rotateY(-20deg); }
  .shelf-leave-active .opening .cover {
    transform: rotateY(-100deg);
    transition-timing-function: cubic-bezier(.35,0,.4,1);
  }
  .shelf-leave-active { transition: opacity .16s ease-in .11s; }
  .shelf-leave-to { opacity: 0; pointer-events: none; }
  .shelf-enter-active { transition: opacity .16s ease-out; }
  .shelf-enter-from { opacity: 0; }
}
</style>

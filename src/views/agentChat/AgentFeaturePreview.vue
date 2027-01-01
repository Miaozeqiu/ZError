<template>
  <span class="feature-preview" aria-hidden="true">
    <svg v-if="kind === 'course'" class="course-player" viewBox="0 0 176 104" fill="white" focusable="false">
      <path d="M0 28C54 30 81 90 176 44V104H0Z" fill="#3877ef" opacity=".45" />
      <path d="M0 75C70 72 98 17 176 24V104H0Z" fill="#255be0" opacity=".43" />
      <path d="M0 88C70 55 128 91 176 51V104H0Z" fill="#173fae" opacity=".32" />
      <path d="M78 32a3 3 0 0 1 4.5-2.6l21 12a3 3 0 0 1 0 5.2l-21 12A3 3 0 0 1 78 56Z" />
      <rect x="14" y="87" width="126" height="3" rx="1.5" opacity=".35" />
      <rect x="14" y="87" width="78" height="3" rx="1.5" />
      <circle cx="92" cy="88.5" r="3.5" />
      <path d="M152 87v-4h4m3 0h4v4m0 3v4h-4m-3 0h-4v-4" fill="none" stroke="white" stroke-width="1.8" stroke-linecap="round" />
    </svg>

    <span v-else-if="kind === 'import'" class="documents">
      <span class="sheet document word"><b>DOC</b></span>
      <span class="sheet document excel"><b>XLS</b></span>
      <span class="sheet document pdf"><b>PDF</b></span>
    </span>

    <span v-else-if="kind === 'organize'" class="folder">
      <span class="sheet folder-paper"></span>
      <span class="folder-cover"><Icon icon="lucide:book-open" /></span>
    </span>

    <span v-else-if="kind === 'explain'" class="sheet solution">
      <span>x² − 5x + 6 = 0</span>
      <span>(x − 2)(x − 3) = 0</span>
      <span><mark>x = 2</mark> 或 <mark>x = 3</mark></span>
    </span>

    <span v-else-if="kind === 'quiz'" class="sheet question">
      <strong>下列哪个数是质数？</strong>
      <span><b>A</b>9</span>
      <span class="correct"><b>B</b>11<Icon icon="lucide:check" /></span>
      <span><b>C</b>15</span>
    </span>

    <span v-else class="mindmap">
      <span class="branch"><span>变量</span><span>函数</span></span>
      <strong>Python</strong>
      <span class="branch"><span>循环</span><span>列表</span></span>
    </span>
  </span>
</template>

<script setup lang="ts">
import { Icon } from '@iconify/vue/offline'
import '../../utils/ui/agentIcons'

defineProps<{ kind: 'course' | 'import' | 'organize' | 'explain' | 'quiz' | 'graph' }>()
</script>

<style scoped>
.feature-preview {
  container-type: inline-size;
  position: relative;
  display: grid;
  place-items: center;
  width: 100%;
  aspect-ratio: 1.65;
  max-height: 154px;
  overflow: hidden;
  isolation: isolate;
  border-radius: 15px;
  background: color-mix(in srgb, var(--text-primary) 5%, var(--bg-secondary));
  color: #25282d;
  line-height: 1.35;
  text-align: left;
  user-select: none;
}

@media (hover: hover) and (pointer: fine) {
  button:hover .feature-preview {
    background: color-mix(in srgb, var(--text-primary) 9%, var(--bg-secondary));
  }
}

.sheet {
  box-sizing: border-box;
  background: #fff;
  border-radius: 0.7em;
  box-shadow: 0 0 0 1px #20243506, 0 3px 12px #23273a12, 0 1px 2px #23273a0a;
}

.course-player {
  width: min(68%, 176px);
  border-radius: min(4.5cqw, 12px);
  background: linear-gradient(145deg, #86d9ff, #549bff 48%, #5063e7);
  box-shadow: 0 5px 12px -4px #194ba64d, 0 1px 2px #174a9b1a;
}

.question {
  position: absolute;
  top: 14%;
  width: 74%;
  min-height: 92%;
  padding: 1em;
  display: flex;
  flex-direction: column;
  gap: 0.25em;
  font-size: min(4.6cqw, 11px);
}

.documents {
  display: grid;
  place-items: center;
  font-size: min(5cqw, 12px);
}

.document {
  position: relative;
  grid-area: 1 / 1;
  display: grid;
  align-items: end;
  width: 5.9em;
  height: 7.4em;
  padding: 0 0.8em 0.9em;
  background: linear-gradient(225deg, transparent 1.05em, #fff 1.05em);
  box-shadow: none;
  filter: drop-shadow(0 2px 3px #29293424);
}

.document::before {
  content: '';
  position: absolute;
  inset: 0 0 auto auto;
  width: 1.5em;
  height: 1.5em;
  background: linear-gradient(45deg, #e2e5ea 50%, transparent 51%);
  border-bottom-left-radius: 0.35em;
}

.document b {
  justify-self: start;
  padding: 0.25em 0.45em;
  background: var(--file-color);
  border-radius: 0.32em;
  color: #fff;
  line-height: 1.2;
  letter-spacing: 0.03em;
}

.word { --file-color: #3463df; transform: translate(-69%, 6%) rotate(-14deg); }
.excel { --file-color: #159363; transform: translate(69%, 6%) rotate(14deg); }
.excel b { justify-self: end; }
.pdf { --file-color: #e3483e; transform: translateY(-6%); }

.folder {
  position: relative;
  width: 10em;
  height: 6.4em;
  margin-top: 1em;
  font-size: min(5cqw, 12px);
  background: #ec9512;
  border-radius: 0 0.55em 0.55em 0.55em;
  box-shadow: 0 0.55em 1em -0.35em #b478285c;
}

.folder::before {
  content: '';
  position: absolute;
  inset: -0.65em auto auto 0;
  width: 4.3em;
  height: 1em;
  border-radius: 0.55em 0.55em 0 0;
  background: inherit;
}

.folder-paper {
  position: absolute;
  inset: 0.45em 0.6em 0.6em;
  border-radius: 0.35em;
  box-shadow: 0 -0.32em 0 -0.06em #ffe5ad;
}

.folder-cover {
  position: absolute;
  inset: 1.05em -0.12em 0;
  display: grid;
  place-items: center;
  background: linear-gradient(#ffcd52, #ffad19);
  border-radius: 0.55em;
  box-shadow: inset 0 1px 0 #ffe39b, 0 -1px 4px #b7701426;
  transform: perspective(16em) rotateX(-9deg);
  transform-origin: bottom;
}

.folder-cover svg { font-size: 2.25em; color: #fff9e8; }

.solution {
  display: grid;
  gap: 0.55em;
  padding: 1.1em 1.4em;
  background-color: #fffefb;
  background-image: linear-gradient(#869cbd26 1px, transparent 1px);
  background-size: 100% 1.9em;
  background-position-y: 0.78em;
  font: italic min(5.8cqw, 14px)/1.35 Georgia, serif;
  transform: rotate(-5deg);
}

.solution mark { background: #ffe588; padding: 0 0.14em; color: inherit; }
.question strong { font-size: 1.08em; margin-bottom: 0.25em; }
.question > span { display: flex; align-items: center; gap: 0.65em; padding: 0.24em 0.5em; }
.question b { font-size: 0.9em; font-weight: 500; }
.correct { color: #087449; background: #dff6e9; border-radius: 0.4em; }
.correct svg { margin-inline-start: auto; font-size: 1.25em; }

.mindmap {
  display: flex;
  align-items: center;
  font-size: min(4.5cqw, 11px);
}

.mindmap strong, .branch > span {
  padding: 0.45em 0.8em;
  border-radius: 0.65em;
  background: #fff;
  box-shadow: 0 2px 4px #44397910;
}

.mindmap strong { background: #684bc9; color: white; font-size: 1.1em; }
.branch { position: relative; display: grid; gap: 3.2em; padding-right: 1.8em; }
.branch:last-child { padding: 0 0 0 1.8em; }
.branch::before, .branch::after {
  content: '';
  position: absolute;
  z-index: -1;
  border-color: #b1a0db;
  border-style: solid;
}

.branch::before {
  inset: 1.05em 0.9em 1.05em 50%;
  border-width: 1.5px 1.5px 1.5px 0;
  border-radius: 0 1em 1em 0;
}

.branch::after { top: 50%; right: 0; width: 0.9em; border-width: 1.5px 0 0; }
.branch:last-child::before { left: 0.9em; right: 50%; transform: scaleX(-1); }
.branch:last-child::after { left: 0; }
</style>

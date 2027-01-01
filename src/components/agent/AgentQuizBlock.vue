<template>
  <div class="agent-quiz" :class="{ 'is-pane': isPane }">
    <div ref="stage" class="quiz-stage">
      <Transition :name="slideName" mode="out-in" @before-enter="resetScroll">
        <div v-if="current" :key="current.uid" class="quiz-card">
          <div class="quiz-top">
            <span class="quiz-type">{{ typeLabel }}</span>
            <span v-if="current.question_id" class="quiz-id">#{{ current.question_id }}</span>
            <template v-if="isBrowse">
              <button
                v-if="current.answer?.trim() || current.explanation"
                class="quiz-answer-toggle"
                type="button"
                @click="showAnswer = !showAnswer"
              >
                <Icon :icon="showAnswer ? 'lucide:eye-off' : 'lucide:eye'" width="15" aria-hidden="true" />
                {{ showAnswer ? '隐藏答案' : '显示答案' }}
              </button>
              <span v-else class="quiz-count">暂无答案</span>
            </template>
          </div>
          <div class="quiz-stem">{{ current.question }}</div>

          <template v-if="isBrowse && kindOf(current) === 'fill'">
            <div v-if="showAnswer && current.answer?.trim()" class="quiz-fill-answer">
              <span class="quiz-caption">参考答案</span>{{ formatAnswerLabel(current.answer, current.options, current.question_type) }}
            </div>
          </template>

          <div v-else-if="kindOf(current) === 'fill'" class="quiz-fill">
            <input
              v-if="!stateOf(current).submitted"
              class="quiz-input"
              :value="stateOf(current).selected[0] || ''"
              placeholder="输入答案后回车"
              @input="onFill(current, ($event.target as HTMLInputElement).value)"
              @keydown.enter.prevent="submitCard(current)"
            />
            <button
              v-if="!stateOf(current).submitted"
              class="quiz-submit"
              type="button"
              :disabled="!stateOf(current).selected[0]?.trim()"
              @click="submitCard(current)"
            >提交</button>
            <div v-else class="quiz-fill-answer">
              <span class="quiz-caption">你的作答</span>{{ stateOf(current).selected[0] }}
            </div>
          </div>

          <div v-else class="quiz-options">
            <div v-for="option in currentOptions" :key="option.key || option.text" class="quiz-option-row">
              <component
                :is="isBrowse ? 'div' : 'button'"
                class="quiz-option"
                :class="option.state"
                :type="isBrowse ? undefined : 'button'"
                :aria-pressed="!isBrowse && kindOf(current) === 'multiple' ? !!option.state.picked : undefined"
                :disabled="isBrowse ? undefined : stateOf(current).submitted"
                @click="!isBrowse && pick(current, option.key || option.text)"
              >
                <span v-if="option.key" class="quiz-opt-key">{{ option.key }}</span>
                <span class="quiz-opt-text">{{ option.text }}</span>
                <span v-if="option.state.correct || option.state.wrong" class="quiz-verdict"
                  role="img" :aria-label="option.state.correct ? '正确答案' : '选择错误'">
                  <Icon :icon="option.state.correct ? 'lucide:check' : 'lucide:x'" width="16" aria-hidden="true" />
                </span>
              </component>
              <button
                class="quiz-option-quote"
                type="button"
                :title="`引用选项 ${option.key || option.text} 到对话`"
                :aria-label="`引用选项 ${option.key || option.text} 到对话`"
                @click="quoteOption(current, option)"
              >
                <Icon icon="lucide:quote" width="14" height="14" aria-hidden="true" />
              </button>
            </div>
          </div>

          <button
            v-if="!isBrowse && kindOf(current) === 'multiple' && !stateOf(current).submitted"
            class="quiz-submit"
            type="button"
            :disabled="!stateOf(current).selected.length"
            @click="submitCard(current)"
          >提交</button>

          <div v-if="!isBrowse && stateOf(current).submitted && current.answer" class="quiz-result" :class="stateOf(current).correct ? 'is-ok' : 'is-bad'">
            <span>{{ stateOf(current).correct ? '回答正确' : '回答错误' }}</span>
            <span class="quiz-result-answer">答案 {{ formatAnswerLabel(current.answer, current.options, current.question_type) }}</span>
            <span v-if="stateOf(current).mastery != null" class="quiz-result-answer">掌握程度 {{ masteryText(stateOf(current).mastery) }}</span>
          </div>
          <div v-else-if="!isBrowse && stateOf(current).submitted" class="quiz-result">
            <span>已记录选择 {{ stateOf(current).selected.join('') }}</span>
          </div>
          <div v-if="current.explanation && (isBrowse ? showAnswer : stateOf(current).submitted)" class="quiz-explain">
            <span class="quiz-caption">解析</span>{{ current.explanation }}
          </div>
          <button
            v-if="!isBrowse && stateOf(current).submitted"
            class="quiz-text-action quiz-why"
            type="button"
            :disabled="explainBusy"
            :title="explainBusy ? '等当前回复结束后再请求解析' : '请 Agent 解析这道题'"
            @click="emit('explain', attemptPayload(current))"
          >为什么🧐</button>
        </div>
      </Transition>
    </div>

    <nav v-if="cards.length > 1" class="quiz-nav" aria-label="题目导航">
      <div class="quiz-progress" aria-hidden="true">
        <span :style="{ transform: 'scaleX(' + (currentIndex + 1) / cards.length + ')' }"></span>
      </div>
      <button
        class="quiz-nav-btn"
        type="button"
        :disabled="currentIndex <= 0"
        @click="goTo(currentIndex - 1)"
      >
        <Icon icon="lucide:chevron-left" width="15" aria-hidden="true" />
        上一题
      </button>
      <AgentQuizPicker
        :index="currentIndex"
        :total="cards.length"
        :status-at="isBrowse ? undefined : questionStatus"
        @select="goTo"
      />
      <button
        class="quiz-nav-btn"
        type="button"
        :disabled="currentIndex >= cards.length - 1"
        @click="goTo(currentIndex + 1)"
      >
        下一题
        <Icon icon="lucide:chevron-right" width="15" aria-hidden="true" />
      </button>
    </nav>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { Icon } from '@iconify/vue/offline'
import '../../utils/ui/agentIcons'
import AgentQuizPicker from './AgentQuizPicker.vue'
import type { AgentQuizAttempt, AgentQuizOptionQuote } from '../../services/agent/chatTypes'
import { databaseService } from '../../services/app/database'
import { masteryLabel } from '../../utils/question/questionMetrics'
import {
  formatAnswerLabel,
  getQuizAnswer,
  gradeQuiz,
  nextMastery,
  parseOptions,
  quizKind,
  resolveAnswerKeys,
  setQuizAnswer,
  type QuizAnswerState,
  type QuizOption,
  type QuizCard,
} from '../../utils/question/quizPractice'

const props = defineProps<{
  cards: QuizCard[]
  stepId: string
  layout?: 'chat' | 'pane'
  mode?: 'practice' | 'browse'
  focus?: { uid: string } | null
  explainBusy?: boolean
}>()

const isPane = computed(() => props.layout === 'pane')
const isBrowse = computed(() => props.mode === 'browse')
const stage = ref<HTMLElement>()
const resetScroll = () => {
  if (stage.value) stage.value.scrollTop = 0
}
const showAnswer = ref(true)

const emit = defineEmits<{
  attempt: [payload: AgentQuizAttempt]
  complete: [payload: AgentQuizAttempt[]]
  explain: [payload: AgentQuizAttempt]
  'quote-option': [option: Omit<AgentQuizOptionQuote, 'messageId'>]
}>()

const judgementChoices = [
  { key: '对', text: '正确' },
  { key: '错', text: '错误' },
]

const local = reactive<Record<string, QuizAnswerState>>({})
const currentIndex = ref(0)
const slideDir = ref<'next' | 'prev'>('next')

const slideName = computed(() => `quiz-slide-${slideDir.value}`)

const current = computed(() => props.cards[currentIndex.value] || props.cards[0] || null)
const typeLabel = computed(() => {
  const type = current.value?.question_type?.trim() || '题目'
  return /^(单选|多选|判断|填空|简答|计算|论述|听力|阅读)$/.test(type) ? type + '题' : type
})

const stateOf = (card: QuizCard): QuizAnswerState => {
  if (!local[card.uid]) {
    local[card.uid] = getQuizAnswer(props.stepId, card.uid) || {
      selected: [],
      submitted: false,
      note: '',
    }
  }
  const state = local[card.uid]
  if (state.submitted && card.answer) {
    state.correct = gradeQuiz(state.selected, card.answer, card.question_type, card.options)
  }
  return state
}

const firstUnanswered = () => {
  const index = props.cards.findIndex((card) => !stateOf(card).submitted)
  return index >= 0 ? index : 0
}

watch(
  () => `${props.stepId}:${props.cards.map((card) => card.uid).join(',')}`,
  () => {
    currentIndex.value = isBrowse.value ? 0 : firstUnanswered()
    if (isBrowse.value) showAnswer.value = true
  },
  { immediate: true },
)

const persist = (card: QuizCard) => {
  setQuizAnswer(props.stepId, card.uid, { ...stateOf(card) })
}

const attemptPayload = (card: QuizCard) => {
  const state = stateOf(card)
  const index = props.cards.findIndex((item) => item.uid === card.uid)
  return {
    stepId: props.stepId,
    uid: card.uid,
    subject_id: card.subject_id,
    question_id: card.question_id,
    question: card.question,
    options: card.options,
    selected: formatAnswerLabel(state.selected.join(''), card.options, card.question_type) || state.selected.join(''),
    answer: formatAnswerLabel(card.answer, card.options, card.question_type) || card.answer,
    correct: state.correct,
    explanation: card.explanation,
    index: index >= 0 ? index + 1 : undefined,
    total: props.cards.length,
    kind: 'submit' as const,
  }
}

const notifyProgress = (card: QuizCard) => {
  emit('attempt', attemptPayload(card))
  const attempts = props.cards.filter((item) => stateOf(item).submitted).map((item) => attemptPayload(item))
  if (attempts.length === props.cards.length) emit('complete', attempts)
}

const masteryText = (value?: number) => masteryLabel(value)
const kindOf = (card: QuizCard) => quizKind(card.question_type, card.options)
const optionsOf = (card: QuizCard) => parseOptions(card.options)

const currentOptions = computed(() => {
  const card = current.value
  if (!card || kindOf(card) === 'fill') return []
  const options = optionsOf(card)
  const choices = !options.length && kindOf(card) === 'judgement' ? judgementChoices : options
  const attempt = isBrowse.value ? undefined : stateOf(card)
  const reveal = isBrowse.value ? showAnswer.value : attempt?.submitted
  const expected = reveal ? resolveAnswerKeys(card.answer, card.options, card.question_type) : []
  return choices.map(option => {
    const key = option.key || option.text
    const picked = attempt?.selected.includes(key) ?? false
    const correct = expected.includes(key)
    const wrong = picked && attempt?.submitted && expected.length > 0 && !correct
    return { ...option, state: { 'is-static': isBrowse.value, picked, correct, wrong } }
  })
})

const quoteOption = (card: QuizCard, option: QuizOption) => {
  emit('quote-option', {
    stepId: props.stepId, uid: card.uid, question_id: card.question_id,
    question: card.question, key: option.key, text: option.text,
  })
}

const goTo = (index: number) => {
  if (index < 0 || index >= props.cards.length || index === currentIndex.value) return
  slideDir.value = index > currentIndex.value ? 'next' : 'prev'
  currentIndex.value = index
}

watch(() => props.focus, (focus) => {
  if (focus) goTo(props.cards.findIndex(card => card.uid === focus.uid))
}, { immediate: true })

const onFill = (card: QuizCard, value: string) => {
  const state = stateOf(card)
  if (state.submitted) return
  state.selected = [value]
  persist(card)
}

const pick = (card: QuizCard, key: string) => {
  const state = stateOf(card)
  if (state.submitted) return
  const kind = kindOf(card)
  if (kind === 'multiple') {
    state.selected = state.selected.includes(key)
      ? state.selected.filter((item) => item !== key)
      : [...state.selected, key]
    persist(card)
    return
  }
  state.selected = [key]
  persist(card)
  void submitCard(card)
}

const submitCard = async (card: QuizCard) => {
  const state = stateOf(card)
  if (state.submitted || !state.selected.length) return
  state.correct = gradeQuiz(state.selected, card.answer, card.question_type, card.options)
  state.submitted = true
  persist(card)
  notifyProgress(card)
  if (!card.question_id) return
  try {
    const record = await databaseService.addPracticeRecord({
      questionId: card.question_id,
      userAnswer: state.selected.join(''),
      isCorrect: Boolean(state.correct),
      source: 'agent',
    })
    state.recordId = record.id
    const mastery = nextMastery(card.mastery, Boolean(state.correct))
    await databaseService.updateQuestion(card.question_id, { mastery })
    state.mastery = mastery
    card.mastery = mastery
    persist(card)
    window.dispatchEvent(new CustomEvent('questions-imported', { detail: { questionId: card.question_id } }))
  } catch {
    // keep local result
  }
}

const questionStatus = (index: number) => {
  const card = props.cards[index]
  const state = stateOf(card)
  if (!state.submitted) return 'pending'
  if (!card.answer?.trim() || state.correct == null) return 'answered'
  return state.correct ? 'correct' : 'wrong'
}
</script>

<style scoped>
.agent-quiz {
  --line: var(--quiz-line, color-mix(in srgb, var(--text-primary) 8%, transparent));
  --wash: color-mix(in srgb, var(--text-primary) 5%, transparent);
  --muted: var(--text-tertiary);
  --right: #188252;
  --wrong: #bd403d;
  --quiz-nav-height: 58px;
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
  overflow-wrap: anywhere;
  gap: 10px;
  margin: 8px 0 12px;
  color: var(--text-primary);
  font-variant-numeric: tabular-nums;
}

[data-theme="dark"] .agent-quiz {
  --right: #5bd49b;
  --wrong: #ff8886;
}

.agent-quiz.is-pane {
  flex: 1;
  min-height: 0;
  height: 100%;
  margin: 0;
  gap: 0;
}

button {
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}

button:disabled { cursor: default; }
button:focus-visible {
  outline: 2px solid var(--muted);
  outline-offset: 1px;
}

.quiz-stage {
  min-height: 0;
  flex: 1;
  overflow: hidden auto;
  overscroll-behavior: contain;
  scrollbar-width: auto;
  scrollbar-color: auto;
}

.quiz-stage::-webkit-scrollbar { width: 5px; }
.quiz-stage::-webkit-scrollbar-track { background: transparent; }
.quiz-stage::-webkit-scrollbar-thumb { background: var(--custom-scrollbar-thumb); border-radius: 4px; }
.quiz-stage::-webkit-scrollbar-thumb:hover { background: var(--custom-scrollbar-thumb-hover); }

.quiz-card {
  padding: 12px 14px;
}

.is-pane .quiz-card {
  padding: 16px var(--quiz-inset, 18px) 12px;
}

.quiz-top {
  display: flex;
  align-items: center;
  min-height: 28px;
  gap: 8px;
  margin-bottom: 9px;
  font-size: 12px;
  line-height: 1.4;
  color: var(--muted);
}

.quiz-top:has(.quiz-answer-toggle) { margin-inline-end: -6px; }

.quiz-type {
  padding: 3px 8px;
  border-radius: 6px;
  background: var(--wash);
  font-size: 11px;
  color: color-mix(in srgb, var(--text-primary) 72%, transparent);
}

.quiz-count, .quiz-answer-toggle {
  margin-inline-start: auto;
}

.quiz-answer-toggle {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 28px;
  padding: 4px 6px;
  white-space: nowrap;
  user-select: none;
}

.quiz-stem {
  font-size: 15px;
  font-weight: 500;
  line-height: 1.6;
  white-space: pre-wrap;
  text-wrap: pretty;
}

.quiz-options {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 8px;
  margin-top: 16px;
}

.quiz-option-row {
  position: relative;
}

.quiz-option {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 46px;
  box-sizing: border-box;
  padding: 10px 38px 10px 11px;
  border-radius: 11px;
  background: color-mix(in srgb, var(--text-primary) 2%, transparent);
  box-shadow: inset 0 0 0 1px var(--line);
  text-align: start;
}

.quiz-opt-key {
  flex: none;
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  color: var(--muted);
  background: var(--wash);
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
}

.quiz-opt-text {
  min-width: 0;
  flex: 1;
  overflow-wrap: anywhere;
  text-wrap: pretty;
  font-size: 13px;
  line-height: 1.55;
}

.quiz-option.picked { --accent: var(--text-primary); }
.quiz-option.correct { --accent: var(--right); }
.quiz-option.wrong { --accent: var(--wrong); }

.quiz-option:is(.picked, .correct, .wrong) {
  background: color-mix(in srgb, var(--accent) 7%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 21%, transparent);
}

.quiz-option:is(.picked, .correct, .wrong) .quiz-opt-key {
  color: var(--bg-secondary);
  background: var(--accent);
}

.quiz-verdict {
  display: grid;
  position: absolute;
  inset-inline-end: 38px;
  pointer-events: none;
  place-items: center;
  color: var(--accent);
}

.quiz-verdict svg { stroke-width: 2.5; }

.quiz-option-quote {
  position: absolute;
  inset-inline-end: 6px;
  top: 50%;
  translate: 0 -50%;
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  padding: 0;
  color: var(--muted);
}

@media (hover: hover) and (pointer: fine) {
  .quiz-option-quote { opacity: 0; }
  .quiz-option-row:is(:hover, :has(:focus-visible)) .quiz-option-quote { opacity: 1; }
  .quiz-verdict { inset-inline-end: 12px; }
  .quiz-option-row:is(:hover, :has(:focus-visible)) .quiz-verdict { opacity: 0; }
  .quiz-option-quote:hover, .quiz-answer-toggle:hover, .quiz-nav-btn:enabled:hover {
    background: var(--wash);
    color: var(--text-primary);
  }
  .quiz-option:enabled:hover:not(.picked) { background: var(--wash); }
}

@media (hover: none), (pointer: coarse) {
  .quiz-option { padding-inline-end: 60px; }
}

.quiz-option-quote:focus-visible { opacity: 1; }

.quiz-fill {
  display: flex;
  gap: 8px;
  margin-top: 14px;
}

.quiz-fill .quiz-fill-answer { flex: 1; min-width: 0; margin-top: 0; }

.quiz-input {
  flex: 1;
  min-width: 0;
  border: 1px solid color-mix(in srgb, var(--text-primary, #2d3748) 10%, transparent);
  border-radius: 8px;
  padding: 8px 10px;
  background: var(--bg-secondary, #fff);
  color: var(--text-primary, #2d3748);
  font: inherit;
  font-size: 13px;
}

.quiz-input:focus { outline: 1px solid var(--line); outline-offset: -1px; }
.quiz-fill .quiz-submit { align-self: stretch; margin-top: 0; }

.quiz-submit {
  margin-top: 14px;
  padding: 7px 15px;
  background: var(--text-primary);
  color: var(--bg-secondary);
  font-size: 13px;
}

.quiz-submit:disabled {
  opacity: 0.45;
  cursor: default;
}

.quiz-result {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px 10px;
  margin-top: 14px;
  font-size: 13px;
  line-height: 1.5;
}

.quiz-result.is-ok {
  color: var(--right);
}

.quiz-result.is-bad {
  color: var(--wrong);
}

.quiz-result-answer {
  color: var(--muted);
}

.quiz-text-action {
  margin-top: 10px;
  padding: 6px 10px;
  background: var(--wash);
  font-size: 12px;
}

.quiz-text-action:hover:not(:disabled) {
  background: color-mix(in srgb, var(--text-primary, #2d3748) 12%, transparent);
}

.quiz-text-action:disabled {
  opacity: 0.5;
  cursor: default;
}

.quiz-explain, .quiz-fill-answer {
  margin-top: 14px;
  padding: 10px 12px;
  background: var(--wash);
  border-radius: 10px;
  font-size: 13px;
  line-height: 1.65;
  white-space: pre-wrap;
}

.quiz-caption {
  display: block;
  margin-bottom: 3px;
  font-size: 11px;
  color: var(--muted);
}

.quiz-nav {
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  grid-template-rows: 3px 32px;
  row-gap: 9px;
  align-items: center;
  flex: none;
  height: var(--quiz-nav-height);
  box-sizing: border-box;
  padding-inline: var(--quiz-inset, 14px);
  font-size: 13px;
  line-height: 1.35;
  user-select: none;
}

.quiz-progress {
  grid-column: 1 / -1;
  height: 3px;
  border-radius: 4px;
  overflow: hidden;
  background: var(--line);
}
.quiz-progress span {
  display: block;
  height: 100%;
  transform-origin: left;
  background: #ecaa32;
}

.quiz-nav-btn {
  display: flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
  height: 32px;
  padding: 0 8px;
}

.quiz-nav-btn:first-of-type { justify-self: start; margin-inline-start: -8px; }
.quiz-nav-btn:last-of-type { justify-self: end; margin-inline-end: -8px; }
.quiz-nav-btn:disabled { opacity: .32; }

@container (max-width: 315px) {
  .quiz-option { gap: 8px; padding-inline-start: 9px; }
  .quiz-opt-text { text-wrap: balance; }
  .quiz-option-quote { right: 4px; }
  .quiz-stem { font-size: 14px; }
}

@media (forced-colors: none) {
  :where(html[data-motion="on"]) {
    .quiz-slide-next-enter-active, .quiz-slide-prev-enter-active {
      transition: transform 150ms cubic-bezier(.22, .68, .2, 1), opacity 110ms ease-out;
    }
    .quiz-slide-next-leave-active, .quiz-slide-prev-leave-active { transition: opacity 75ms ease-out; }
    .quiz-slide-next-enter-from { transform: translateX(8px); opacity: 0; }
    .quiz-slide-prev-enter-from { transform: translateX(-8px); opacity: 0; }
    .quiz-slide-next-leave-to, .quiz-slide-prev-leave-to { opacity: 0; }

    .quiz-option-quote, .quiz-verdict { transition: opacity 120ms ease-out; }
    .quiz-progress span { transition: transform 150ms ease-out; }
    button:enabled:active:not(:focus-visible) { transform: scale(.98); }
  }
}

@media (forced-colors: active) {
  .quiz-option { border: 1px solid CanvasText; }
  .quiz-option.picked .quiz-opt-key { outline: 2px solid Highlight; }
  .quiz-verdict { color: CanvasText; }
}
</style>

<template>
  <div v-if="visible" class="dialog-overlay">
    <div class="dialog-panel question-editor-panel" @click.stop>
      <div class="dialog-header dialog-header--centered">
        <h3 class="dialog-title">添加题目</h3>
        <DialogCloseButton @click="handleOverlayClick" />
      </div>

      <div class="dialog-body">
        <form @submit.prevent="handleSubmit">
          <div class="form-group">
            <label class="form-label">题目内容 <span class="required">*</span></label>
            <textarea class="form-textarea" v-model="formData.content" placeholder="请输入题目内容..." rows="4"></textarea>
          </div>

          <div class="form-group">
            <label class="form-label">选项</label>
            <textarea class="form-textarea" v-model="formData.options" placeholder="请输入选项...（可选）" rows="4"></textarea>
          </div>

          <div class="form-group">
            <label class="form-label">答案 <span class="required">*</span></label>
            <textarea class="form-textarea" v-model="formData.answer" placeholder="请输入答案..." rows="4"></textarea>
          </div>

          <div class="form-group">
            <label class="form-label">题目类型</label>
            <div class="type-selector">
              <button
                v-for="t in questionTypes"
                :key="t.value"
                type="button"
                class="type-btn"
                :class="{ active: formData.questionType === t.value }"
                @click="formData.questionType = t.value"
              >{{ t.label }}</button>
            </div>
          </div>
        </form>
      </div>
      <footer class="dialog-actions">
        <button type="button" class="account-dialog-cancel" @click="handleOverlayClick">取消</button>
        <button class="btn-confirm" type="button" @click="handleSubmit" :disabled="!isFormValid">
          完成
        </button>
      </footer>
    </div>
  </div>
</template>

<script setup lang="ts">
import DialogCloseButton from '../../components/ui/DialogCloseButton.vue'
import { ref, computed, watch } from 'vue';
import { type QuestionMetricValue } from '../../utils/question/questionMetrics';

interface Props {
  visible: boolean;
  selectedFolderId?: string | null;
}

const props = defineProps<Props>();

const emit = defineEmits<{
  close: [];
  submit: [data: {
    content: string;
    options?: string;
    answer: string;
    question_type?: string;
    folderId: string | null;
    importance: QuestionMetricValue;
    mastery: QuestionMetricValue;
    difficulty: QuestionMetricValue;
  }];
}>();

const questionTypes = [
  { label: '单选', value: '单选' },
  { label: '多选', value: '多选' },
  { label: '判断', value: '判断' },
  { label: '填空', value: '填空' },
];

// 表单数据
const formData = ref({
  content: '',
  options: '',
  answer: '',
  questionType: '' as string,
  importance: 0 as QuestionMetricValue,
  mastery: 0 as QuestionMetricValue,
  difficulty: 0 as QuestionMetricValue,
});

// 表单验证
const isFormValid = computed(() => {
  return formData.value.content.trim() && formData.value.answer.trim();
});

// 重置表单
const resetForm = () => {
  formData.value = {
    content: '',
    options: '',
    answer: '',
    questionType: '',
    importance: 0,
    mastery: 0,
    difficulty: 0,
  };
};

// 处理提交
const handleSubmit = () => {
  if (!isFormValid.value) return;

  emit('submit', {
    content: formData.value.content.trim(),
    options: formData.value.options.trim() || undefined,
    answer: formData.value.answer.trim(),
    question_type: formData.value.questionType || undefined,
    folderId: props.selectedFolderId || '0',
    importance: formData.value.importance,
    mastery: formData.value.mastery,
    difficulty: formData.value.difficulty,
  });

  resetForm();
};

// 处理遮罩层点击
const handleOverlayClick = () => {
  emit('close');
  resetForm();
};

// 监听visible变化，重置表单
watch(() => props.visible, (newVisible) => {
  if (!newVisible) {
    resetForm();
  }
});
</script>

<style>
@import '../../styles/dialog.css';
</style>

<style scoped>
.question-editor-panel {
  max-height: 80vh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  pointer-events: auto;
}

.dialog-overlay {
  pointer-events: none;
}

.dialog-body {
  flex: 1;
  overflow-y: auto;
}

.required {
  color: #e53e3e;
}

.type-selector {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.type-btn {
  padding: 7px 18px;
  border: 1px solid var(--platform-config-dialog-header-border);
  border-radius: 20px;
  background: transparent;
  color: var(--platform-config-form-label-text);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: all 0.18s;
}

.type-btn:hover {
  border-color: var(--platform-config-form-input-focus-border);
  color: var(--platform-config-form-input-focus-border);
}

.type-btn.active {
  background: var(--question-editor-submit-bg);
  border-color: var(--question-editor-submit-bg);
  color: var(--question-editor-submit-text);
}

.btn-confirm:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

@media (max-width: 640px) {
  .question-editor-panel {
    width: 95%;
  }
}
</style>

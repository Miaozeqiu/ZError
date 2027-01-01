<template>
  <figure class="generated-image">
    <button v-if="image.imageUrl" type="button" class="preview" aria-label="预览生成的图片" @click="emit('preview')">
      <img :src="image.imageUrl" :alt="`${image.generatedBy?.displayName} 生成的图片`" loading="lazy" />
    </button>
    <p v-else class="missing">未能读取这张图片</p>
    <figcaption>
      <span>{{ image.generatedBy?.displayName }}<template v-if="image.generatedBy?.questionCalls != null"> · {{ image.generatedBy.questionCalls }} 次题库额度</template></span>
      <button v-if="image.imageUrl" type="button" class="save" :disabled="saving" @click="saveImage">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4" />
        </svg>
        {{ saving ? '保存中…' : '保存图片' }}
      </button>
    </figcaption>
    <p v-if="status" role="status">{{ status }}</p>
  </figure>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { save } from '@tauri-apps/plugin-dialog'
import { writeFile } from '@tauri-apps/plugin-fs'
import type { AgentChatAttachment } from '../../services/agent/chatTypes'

const props = defineProps<{ image: AgentChatAttachment }>()
const emit = defineEmits<{ preview: [] }>()
const saving = ref(false)
const status = ref('')

async function saveImage() {
  const { fileName, imageUrl, mimeType } = props.image
  if (!imageUrl || saving.value) return
  saving.value = true
  status.value = ''
  try {
    const extension = mimeType === 'image/jpeg' ? 'jpg' : mimeType === 'image/webp' ? 'webp' : 'png'
    const path = await save({ title: '保存生成的图片', defaultPath: fileName,
      filters: [{ name: extension.toUpperCase() + ' 图片', extensions: [extension] }] })
    if (!path) return
    const raw = atob(imageUrl.slice(imageUrl.indexOf(',') + 1))
    const bytes = new Uint8Array(raw.length)
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
    await writeFile(path, bytes)
    status.value = '图片已保存'
  } catch {
    status.value = '图片保存失败，请重新选择保存位置。'
  } finally {
    saving.value = false
  }
}
</script>

<style scoped>
.generated-image { align-self: flex-start; margin: 0; max-width: min(100%, 440px); color: var(--text-secondary); font-size: 12px; }
button { appearance: none; padding: 0; border: 0; color: inherit; background: transparent; font: inherit; cursor: pointer; }
button:focus-visible { outline: 2px solid var(--text-accent); outline-offset: 2px; }
.preview { display: block; max-width: 100%; border-radius: 14px; overflow: hidden; cursor: zoom-in; background: var(--bg-tertiary); }
img { display: block; max-width: 100%; max-height: min(55vh, 480px); object-fit: contain; }
figcaption, .save { display: flex; gap: 6px; align-items: center; }
figcaption { justify-content: space-between; padding: 4px 0 0 2px; }
figcaption span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.save { flex: none; padding: 5px 7px; border-radius: 7px; color: var(--assistant-meta-color, var(--text-secondary)); }
.save:hover { background: var(--bg-tertiary); color: var(--text-primary); }
.save:disabled { cursor: wait; }
p { margin: 0; line-height: 1.6; }
.missing { padding: 24px; border-radius: 12px; background: var(--bg-tertiary); }
</style>

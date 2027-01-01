<template>
  <section class="open-catalog" aria-labelledby="open-catalog-title">
    <h4 id="open-catalog-title" class="form-label">Open 仓库</h4>
    <p v-if="loading" role="status">正在加载仓库…</p>
    <p v-else-if="loadError" role="alert">{{ loadError }}<button type="button" class="retry" @click="load(true)">重试</button></p>
    <p v-else-if="!sites.length" role="status">Open 暂无可用仓库</p>
    <ul v-if="sites.length" :aria-busy="loading">
      <li v-for="site in sites" :key="site.host" :data-open-host="site.host">
        <div class="catalog-row">
          <img v-if="site.icon" :src="site.icon" alt="" width="28" height="28">
          <Icon v-else icon="lucide:globe" width="28" height="28" aria-hidden="true" />
          <div class="site-info" :title="site.url">
            <span>{{ site.name }}</span>
            <small>{{ site.host }}</small>
          </div>
          <span v-if="installing === site.host" role="status">安装中…</span>
          <span v-else-if="site.installed" class="installed"><Icon icon="lucide:check" width="14" height="14" />已安装</span>
          <button v-else type="button" class="install" :aria-label="'安装' + site.name" :disabled="busy || loading" @click="install(site.host)">安装</button>
        </div>
        <p v-if="failedHost === site.host" role="alert">{{ installError }}</p>
      </li>
    </ul>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { Icon } from '@iconify/vue/offline'
import { builtinWebsiteIcons } from '../../services/agent/websiteIcons'
import {
  hasWebsiteRepository, installWebsiteExperience, listOpenWebsiteRepositories, websiteRepositoryStates,
} from '../../services/agent/websiteRepository'

const props = defineProps<{ busy: boolean }>()
const emit = defineEmits<{ busy: [value: boolean]; installed: [] }>()
const entries = ref<Awaited<ReturnType<typeof listOpenWebsiteRepositories>>>([])
const sites = computed(() => entries.value.map(site => ({
  ...site,
  installed: hasWebsiteRepository(site.host),
  icon: websiteRepositoryStates[site.host]?.iconUrl || builtinWebsiteIcons[site.host],
})))
const loading = ref(false)
const loadError = ref('')
const installing = ref('')
const failedHost = ref('')
const installError = ref('')

async function load(refresh = false) {
  if (loading.value || props.busy || installing.value) return
  loading.value = true
  loadError.value = failedHost.value = ''
  try {
    entries.value = await listOpenWebsiteRepositories(refresh)
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : 'Open 仓库加载失败'
  } finally {
    loading.value = false
  }
}

async function install(host: string) {
  if (props.busy || installing.value || loading.value) return
  installing.value = host
  failedHost.value = ''
  emit('busy', true)
  try {
    const result = await installWebsiteExperience('https://' + host)
    if (result.host !== host) throw new Error('该域名已关联其他网站，请检查网站设置。')
    emit('installed')
  } catch (error) {
    failedHost.value = host
    installError.value = error instanceof Error ? error.message : '安装失败，请重试'
  } finally {
    installing.value = ''
    emit('busy', false)
  }
}

onMounted(() => load())
</script>

<style scoped>
.open-catalog {
  display: flex;
  flex-direction: column;
  padding-bottom: 14px;
  margin-bottom: 18px;
  border-bottom: 1px solid var(--platform-config-dialog-header-border);
  color: var(--text-secondary);
  font-size: 13px;
}
.open-catalog:has(ul) { min-height: 90px; }
.catalog-row, .installed { display: flex; align-items: center; }
.form-label { margin: 0 0 4px; }
ul { list-style: none; margin: 0; padding: 0; max-height: 240px; overflow-y: auto; scrollbar-width: thin; }
.catalog-row { gap: 12px; min-height: 60px; }
.catalog-row img { object-fit: contain; border-radius: 6px; }
.site-info { flex: 1; min-width: 0; display: grid; gap: 3px; color: var(--text-primary); font-size: 14px; line-height: 1.4; }
.site-info > * { white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }
small { font-size: 12px; color: var(--text-secondary); }
.installed { gap: 4px; font-size: 12px; }
.install, .retry { font: inherit; border: none; cursor: pointer; color: var(--text-primary); }
.install { padding: 5px 16px; border-radius: 999px; background: color-mix(in srgb, currentColor 7%, transparent); }
.install:hover:not(:disabled) { background: color-mix(in srgb, currentColor 12%, transparent); }
.retry { margin-left: 8px; background: transparent; text-decoration: underline; }
button:disabled { opacity: .5; cursor: default; }
p { margin: 12px 0; overflow-wrap: anywhere; }
li p { margin: 0 0 8px 40px; font-size: 12px; }
</style>

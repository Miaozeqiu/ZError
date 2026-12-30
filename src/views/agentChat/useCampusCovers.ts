import { onMounted, onUnmounted, ref, shallowRef, watch, type Ref } from 'vue'
import { authRevision, isLoggedIn } from '../../services/app/auth'
import { listCampusCourses, type CampusSchool } from '../../services/app/campus'
import { loadCampusContext } from '../../services/agent/campusResolve'
import type { CampusCatalog } from './campusCatalog'

export const sameCampus = (catalog: CampusCatalog, school: CampusSchool) =>
  catalog.campusId ? school.id === catalog.campusId : school.name === catalog.campus

// 旧回执没有封面。只在目录可见时补一次本校课程，多条历史消息共用查询。
async function fetchCovers(revision: number) {
  const context = await loadCampusContext()
  if ('error' in context || revision !== authRevision.value) return
  const school = context.identity.campus!
  const courses = await listCampusCourses(school.id)
  return { school, covers: Object.fromEntries(courses.map(course => [course.id, course.image || ''])) }
}

let pending: { revision: number; expires: number; data: ReturnType<typeof fetchCovers> } | undefined

export function useCampusCovers(root: Ref<HTMLElement | undefined>, catalog: () => CampusCatalog) {
  const visible = ref(false)
  const legacy = shallowRef<Record<number, string>>()
  let observer: IntersectionObserver | undefined
  onMounted(() => {
    if (catalog().covers) return
    if (root.value && typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(entries => {
        if (!entries.some(entry => entry.isIntersecting)) return
        visible.value = true
        observer?.disconnect()
      })
      observer.observe(root.value)
    } else visible.value = true
  })
  onUnmounted(() => observer?.disconnect())
  watch([visible, isLoggedIn, authRevision], async ([shown, loggedIn, revision], _, onCleanup) => {
    legacy.value = undefined
    if (!shown || !loggedIn || catalog().covers) return
    let stale = false
    onCleanup(() => { stale = true })
    if (!pending || pending.revision !== revision || pending.expires < Date.now()) {
      pending = { revision, expires: Date.now() + 60_000, data: fetchCovers(revision) }
    }
    const data = await pending.data.catch(() => undefined)
    if (!stale && data && sameCampus(catalog(), data.school)) legacy.value = data.covers
  }, { flush: 'sync' })
  return (id: number) => (catalog().covers ?? legacy.value)?.[id]
}

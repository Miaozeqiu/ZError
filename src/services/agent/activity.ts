import type { ImportTaskStep } from '../app/importTasks'
import { resolveQuizTitle } from '../../utils/question/quizPractice'
import { canonicalSkillToolName } from './skillToolNames'

export const describeActivity = (name: string, args: any, status: ImportTaskStep['status'], extra?: any) => {
  name = canonicalSkillToolName(name)
  if (name.startsWith('browser_site_') && name.includes('__') && status === 'done' && extra?.result) {
    const outcome = extra.result
    if (outcome.status === 'wrong_assignment') return { label: '未确认目标作业，已停止' }
    if (outcome.status === 'homework_loading') return { label: '作业尚未加载完整' }
    if (outcome.noProgress === true) return { label: '网站操作尚未取得进展' }
    if (outcome.status === 'logged_in' && outcome.loggedIn === true) return { label: '已确认登录' }
    if (outcome.status === 'homework_open') return { label: '当前标签是作业页' }
    if (outcome.status === 'questions' && Array.isArray(outcome.questions)) return { label: `读取了 ${outcome.questions.length} 道题` }
    if (outcome.status === 'draft_requested') return { label: '已请求暂存，网站尚未确认' }
    if (outcome.status === 'draft_saved') return { label: '网站已确认暂存' }
    if (outcome.status === 'draft_unconfirmed') return { label: '暂存结果尚未确认' }
    if (outcome.status === 'answers_reviewed' && Array.isArray(outcome.items)) {
      const verified = outcome.items.filter((item: { status?: string }) => item?.status === 'verified').length
      const skipped = outcome.items.filter((item: { status?: string }) => item?.status === 'existing_answer').length
      const pending = outcome.items.length - verified - skipped
      const parts = [verified && `回读一致 ${verified} 题`, skipped && `保留已有答案 ${skipped} 题`, pending && `待核对 ${pending} 题`]
      return { label: parts.filter(Boolean).join('，') || '本批没有可核对的题目' }
    }
    if (outcome.status === 'listed' && Array.isArray(outcome.items)) return { label: `读取了 ${outcome.items.length} 个列表条目` }
    if (outcome.status === 'opened' && outcome.items?.length === 1) return { label: '已核对并打开所选条目' }
  }
  if (name === 'set_website_icon') return {
    target: extra?.host || args?.website || '当前网站',
    label: status === 'running' ? '正在保存网站图标' : status === 'failed' ? '保存网站图标失败' : '已保存网站图标',
  }
  if (name === 'browser_speech_input') return {
    target: args?.origin || '当前网页',
    label: status === 'running' ? '正在处理合成语音输入' : status === 'failed' ? '合成语音输入失败'
      : args?.action === 'cancel' ? '已取消合成语音输入' : args?.action === 'status' ? '已检查合成语音输入' : '已准备一次合成语音输入',
  }
  if (name === 'generate_image') return {
    target: extra?.display_name || args?.model || '默认生图模型',
    label: status === 'running' ? '正在提交生图任务'
      : extra?.status === 'uncertain' ? '生图结果待核对'
      : extra?.status === 'expired' ? '图片已过期'
      : extra?.status === 'failed' ? '图片生成失败，已退款'
      : status === 'failed' ? '图片生成失败' : '已生成图片',
  }
  if (name === 'synthesize_speech') return {
    target: extra?.voice || args?.language || '系统音色',
    label: status === 'running' ? '正在本地合成语音' : status === 'failed' ? '语音合成失败' : '已在本地合成语音',
  }
  const browserLabels: Record<string, [string, string, string]> = {
    search_conversation_history: ['正在查找对话记录', '查找对话记录失败', '已查找对话记录'],
    read_conversation_history: ['正在读取历史原文', '读取历史原文失败', '已读取历史原文'],
    load_agent_tools: [
      '正在查看工具定义',
      '工具查询失败',
      extra?.loaded?.length ? '已取得工具定义' : '当前页面没有这些工具',
    ],
    browser_request_credentials: ['等待填写登录账号', '未取得登录凭据', '登录凭据已就绪'],
    browser_package_read: ['正在读取页面', '读取页面失败', '已读取页面状态'],
    browser_package_act: ['正在操作页面', '页面操作失败', '已执行页面操作'],
    browser_workflows: ['正在处理流程进度', '流程进度处理失败', '已处理流程进度'],
    protect_credentials: ['正在保护凭据', '凭据保存失败', '凭据已安全保存，对话已替换为变量'],
    browser_get_state: ['正在查看网页', '查看网页失败', '查看了当前网页'],
    browser_set_checked: ['正在设置选项', '选项状态未确认，请重新读取页面', '勾选状态已验证'],
    browser_hover: ['正在悬停', '悬停失败', '已悬停'],
    browser_select_option: ['正在选择下拉选项', '选项未更新', '已选择下拉选项'],
    browser_drag: ['正在拖放元素', '拖放失败', '已拖放'],
    browser_open_tab: ['正在新建标签', '标签打开失败', '已打开标签'],
    browser_close_tab: ['正在关闭标签', '关闭标签失败', '已关闭标签'],
    browser_upload: ['等待选择文件', '文件未添加到网页', '已将文件添加到网页'],
    browser_downloads: ['正在检查下载', '下载状态获取失败', '已读取下载状态'],
    browser_dialog: ['正在处理网页对话框', '网页对话框未处理', '已读取网页对话框状态'],
    browser_get_page: ['正在读取网页', '读取网页失败', '读取了当前网页'],
    browser_home_shortcuts: ['正在处理导航快捷入口', '导航快捷入口需要核对', '已处理导航快捷入口'],
    browser_login_chaoxing: ['正在登录学习通', '学习通登录需要处理', '已确认学习通登录'],
    browser_list_courses: ['正在读取学习通课表', '未能读取学生课表', '已读取学生课表'],
    browser_open_course: ['正在查找并打开课程', '尚未确认进入课程', '已进入学生课程'],
    browser_list_homework: ['正在读取作业列表', '未能读取作业列表', '已读取作业列表'],
    browser_open_homework: ['正在查找并打开作业', '尚未确认打开作业', '已打开作业'],
    browser_answer_homework: ['正在匹配并填写作业', '作业填答需要核对', '已处理本批作业题目'],
    browser_start_chapter_tasks: ['正在执行章节工作流', '章节任务需要核对', '已核对章节任务状态'],
    browser_open_pending_chapter: ['正在定位待完成小节', '未能打开待完成小节', '已核对待完成小节'],
    browser_review_chapter: ['正在查看章节任务点', '未读到章节任务点', '已读到章节任务点'],
    browser_complete_chapter: ['正在处理章节任务点', '章节任务点需要复核', '已核对章节任务进度'],
    browser_review_chapter_discussion: ['正在读取章节讨论', '章节讨论需要核对', '已核对章节讨论'],
    browser_reply_chapter_discussion: ['正在发送讨论回复', '讨论回复需要核对', extra?.jobDone ? '讨论任务点已完成' : '已核对讨论回复'],
    browser_review_homework: ['正在复核作业填写情况', '未读到作业填写情况', '已读取作业填写情况'],
    browser_find: ['正在搜索快照', '搜索快照失败', Array.isArray(extra?.hits) && extra.hits.length === 0 ? '快照中未找到匹配内容' : '已搜索页面快照'],
    browser_press: ['正在发送按键', '按键失败', `已按 ${args?.key || '键'}`],
    browser_navigate: ['正在打开网页', '打开网页失败', extra?.url || args?.url ? `打开了 ${extra?.url || args?.url}` : '打开了网页'],
    browser_reload: ['正在刷新', '刷新失败', '刷新了网页'],
    browser_go_back: ['正在后退', '后退失败', '后退了一页'],
    browser_go_forward: ['正在前进', '前进失败', '前进了一页'],
    browser_click: [
      '正在点击',
      '点击失败',
      extra?.navigated
        ? `点击了，已跳到新页`
        : extra?.navigated === false
          ? `点击了，网址没变`
          : args?.selector ? `点击了 ${args.selector}` : '点击了元素',
    ],
    browser_click_text: [
      '正在点击',
      '点击失败',
      extra?.navigated
        ? `点击了「${args?.text || extra?.text || '文案'}」，已跳到新页`
        : extra?.navigated === false
          ? `点击了「${args?.text || extra?.text || '文案'}」，网址没变`
          : args?.text ? `点击了「${args.text}」` : '点击了文案',
    ],
    browser_type: [
      '正在填写',
      '填写失败',
      extra?.filled === false
        ? '填写了，但输入框还是空的'
        : extra?.filled
          ? `填写了，框里已有内容`
          : args?.selector ? `填写了 ${args.selector}` : '填写了输入框',
    ],
    browser_scroll: ['正在滚动', '滚动失败', extra?.scrolled === false ? '滚动目标没有移动' : '滚动了页面'],
    browser_eval: ['正在执行脚本', '执行脚本失败', '在网页上执行了脚本'],
    browser_screenshot: ['正在截图', '截图失败', '拍了当前页'],
    browser_decode_chaoxing_font: ['正在读取混淆文字', '读取混淆文字失败', '读取了混淆文字'],
    browser_wait: [
      args?.until === 'url'
        ? '正在等网址'
        : args?.until === 'selector'
          ? '正在等元素'
          : args?.until === 'fn'
            ? '正在等脚本条件'
            : args?.until === 'response'
              ? '正在等接口'
          : args?.until === 'idle'
            ? '正在等页面稳定'
            : '正在等待',
      '等待失败',
      args?.seconds ? `等了 ${args.seconds} 秒` : '等待了一会儿',
    ],
    browser_task: [
      args?.kind === 'explore'
        ? '正在派出探路子 Agent'
        : '正在派出执行子 Agent',
      extra?.error ? `子任务失败 · ${extra.error}` : '子任务失败',
      extra?.summary
        ? String(extra.summary).slice(0, 80)
        : args?.kind === 'explore'
          ? '探路子 Agent 已返回'
          : '执行子 Agent 已返回',
    ],
    browser_todo: [
      args?.action === 'check' ? '正在勾选任务' : args?.action === 'add' ? '正在追加任务' : '正在整理任务清单',
      '更新任务清单失败',
      args?.action === 'check'
        ? '勾选了任务项'
        : args?.action === 'add'
          ? '追加了任务项'
          : args?.action === 'clear'
            ? '清空了任务清单'
            : Array.isArray(args?.items)
              ? `写下了 ${args.items.length} 步任务`
              : '更新了任务清单',
    ],
    browser_course_plan: [
      '正在推进课程计划',
      extra?.error ? `课程计划失败 · ${extra.error}` : '课程计划失败',
      extra?.summary ? String(extra.summary) : '更新了课程计划',
    ],
    browser_site_graph: [
      args?.action === 'list' || args?.action === 'get'
        ? '正在查看网站图谱'
        : args?.action === 'reset'
          ? '正在重置网站图谱'
          : '正在修改网站图谱',
      '网站图谱操作失败',
      args?.action === 'upsert_node'
        ? (args?.title ? `更新了图谱节点「${args.title}」` : '更新了图谱节点')
        : args?.action === 'upsert_edge'
          ? `更新了图谱边 ${args?.from || ''}→${args?.to || ''}`
          : args?.action === 'remove_node'
            ? `删除了图谱节点 ${args?.id || ''}`
            : args?.action === 'remove_edge'
              ? `删除了图谱边 ${args?.from || ''}→${args?.to || ''}`
              : args?.action === 'reset'
                ? '重置了网站图谱'
                : args?.action === 'set_notes'
                  ? '更新了图谱备注'
                  : args?.action === 'save'
                    ? '保存了网站图谱'
                    : args?.action === 'upsert_site'
                      ? '更新了站点图谱'
                      : '查看了网站图谱',
    ],
    browser_study_chapters: ['正在读取章节', '读取章节失败', '读取了章节目录'],
    browser_study_play: [
      extra?.playing ? '正在播放视频' : '正在控制视频',
      extra?.error ? `播放失败 · ${extra.error}` : '播放失败',
      extra?.playing
        ? (extra.watching ? '视频正在播放，已交给监控' : '视频正在播放')
        : extra?.hasVideo
          ? '播放器在，但视频没播起来'
          : '已控制视频',
    ],
    browser_study_watch: ['正在监控进度', '监控失败', '开始监控视频进度'],
    browser_watch: ['正在监控进度', '监控失败', '开始监控视频进度'],
    browser_study_next: ['正在打开下一节', '打开下一节失败', '打开了下一节视频'],
    browser_homework: [
      args?.action === 'inspect'
        ? '正在读题卡'
        : args?.action === 'list'
          ? '正在查看作业列表'
          : args?.action === 'open'
            ? '正在打开作业'
            : args?.action === 'fill'
              ? '正在填写答案'
              : args?.action === 'guess'
                ? '正在随机选题'
                : '正在操作作业',
      '作业操作失败',
      extra?.questionCount
        ? `读到 ${extra.questionCount} 道题`
        : extra?.pendingCount
          ? `待做 ${extra.pendingCount} 份`
          : extra?.guessed
            ? `随机填了 ${extra.guessed} 道`
            : extra?.title || args?.title
              ? `处理了作业「${extra?.title || args?.title}」`
              : '处理了作业',
    ],
    browser_captcha: ['正在填写验证码', '验证码提交失败', '已提交验证码'],
    // 旧名别名（历史会话 / 日志）
    browser_chaoxing_chapters: ['正在读取章节', '读取章节失败', '读取了章节目录'],
    browser_chaoxing_play: ['正在播放视频', '播放失败', '点了播放'],
    browser_chaoxing_watch: ['正在监控进度', '监控失败', '开始监控视频进度'],
    browser_chaoxing_next: ['正在打开下一节', '打开下一节失败', '打开了下一节视频'],
    browser_chaoxing_homework: [
      args?.action === 'inspect'
        ? '正在读题卡'
        : args?.action === 'list'
          ? '正在查看作业列表'
          : args?.action === 'open'
            ? '正在打开作业'
            : args?.action === 'fill'
              ? '正在填写答案'
              : args?.action === 'guess'
                ? '正在随机选题'
                : '正在操作作业',
      '作业操作失败',
      extra?.questionCount
        ? `读到 ${extra.questionCount} 道题`
        : extra?.pendingCount
          ? `待做 ${extra.pendingCount} 份`
          : extra?.guessed
            ? `随机填了 ${extra.guessed} 道`
            : extra?.title || args?.title
              ? `处理了作业「${extra?.title || args?.title}」`
              : '处理了作业',
    ],
    browser_chaoxing_captcha: ['正在填写验证码', '验证码提交失败', '已提交验证码'],
    browser_finish: [
      args?.status === 'blocked' ? '正在等待用户' : args?.status === 'watching' ? '正在交给监控' : '正在收尾',
      extra?.learningRequired ? '网页任务已完成，网站经验待核对' : '收尾失败',
      args?.summary
        ? String(args.summary).slice(0, 80)
        : args?.status === 'blocked'
          ? '需要用户处理'
          : args?.status === 'watching'
            ? '已交给后台监控'
            : '任务已完成',
    ],
  }
  if (browserLabels[name]) {
    const [running, failed, done] = browserLabels[name]
    return {
      target: extra?.url || args?.url || args?.selector || '网页',
      label: status === 'running' ? running : status === 'failed' ? failed : done,
    }
  }
  if (name === 'get_file_info') {
    const summary = extra?.type ? `${extra.type}，共 ${extra.total} ${extra.unit}` : ''
    return {
      target: summary || '文件概况',
      label:
        status === 'running'
          ? '正在查看文件概况'
          : status === 'failed'
            ? '查看文件概况失败'
            : summary
              ? `查看了文件概况，${summary}`
              : '查看了文件概况',
    }
  }
  if (name === 'run_file_script') {
    return {
      target: '文件题目',
      label: status === 'running' ? '正在用脚本解析文件'
        : status === 'failed' ? '脚本解析失败'
          : `已解析 ${extra?.count ?? 0} 道题目，等待写入`,
    }
  }
  if (name === 'save_import_template') {
    return { target: '导入算法', label: status === 'running' ? '正在保存导入算法'
      : status === 'failed' ? '导入算法保存失败'
        : extra?.saved ? `已保存导入算法「${extra.name}」` : '导入算法尚未保存' }
  }
  if (name === 'read_range') {
    const unit = extra?.unit || '段'
    const start = extra?.start ?? Number(args?.start ?? 0)
    const end = extra?.end ?? Number(args?.end ?? start)
    const target = `第 ${start}–${end} ${unit}`
    return {
      target,
      label:
        status === 'running'
          ? `正在阅读${target}`
          : status === 'failed'
            ? `阅读${target}失败`
            : `阅读了${target}`,
    }
  }
  if (name === 'list_folders') {
    const count = Array.isArray(extra?.folders) ? extra.folders.length : 0
    return {
      target: '文件夹',
      label:
        status === 'running'
          ? '正在查看文件夹'
          : status === 'failed'
            ? '查看文件夹失败'
            : count
              ? `查看了 ${count} 个文件夹`
              : '查看了文件夹',
    }
  }
  if (name === 'get_folder_info') {
    const folder = extra?.name || args?.folder_name || '文件夹'
    return {
      target: folder,
      label:
        status === 'running'
          ? `正在查看「${folder}」`
          : status === 'failed'
            ? `查看「${folder}」失败`
            : `查看了「${folder}」`,
    }
  }
  if (name === 'create_folder') {
    const folder = extra?.name || args?.name || '文件夹'
    return {
      target: folder,
      label:
        status === 'running'
          ? `正在创建「${folder}」`
          : status === 'failed'
            ? `创建「${folder}」失败`
            : `创建了「${folder}」`,
    }
  }
  if (name === 'rename_folder') {
    const from = extra?.oldName || args?.folder_name || '文件夹'
    const to = extra?.name || args?.new_name || ''
    return {
      target: to || from,
      label:
        status === 'running'
          ? `正在重命名「${from}」`
          : status === 'failed'
            ? `重命名「${from}」失败`
            : to
              ? `把「${from}」改成了「${to}」`
              : `重命名了「${from}」`,
    }
  }
  if (name === 'move_folder') {
    const folder = extra?.name || args?.folder_name || '文件夹'
    const parent = extra?.parentName || args?.parent_name || '最外层'
    return {
      target: folder,
      label:
        status === 'running'
          ? `正在移动「${folder}」`
          : status === 'failed'
            ? `移动「${folder}」失败`
            : `把「${folder}」移到了「${parent}」`,
    }
  }
  if (name === 'delete_folder') {
    const folder = extra?.name || args?.folder_name || '文件夹'
    return {
      target: folder,
      label:
        status === 'running'
          ? `正在删除「${folder}」`
          : status === 'failed'
            ? `删除「${folder}」失败`
            : `删除了「${folder}」`,
    }
  }
  if (name === 'list_questions') {
    const id = args?.question_id ?? extra?.question_id ?? extra?.id
    if (Number.isSafeInteger(id) && id > 0) {
      const target = '本地题目 #' + id
      return { target, label: status === 'running' ? '正在查询' + target : status === 'failed' ? '查询' + target + '失败'
        : extra?.found === false ? '在指定范围内未找到' + target : '查看了' + target }
    }
    const folder = extra?.folderName || args?.folder_name || '文件夹'
    const count = extra?.count ?? extra?.questions?.length
    return {
      target: folder,
      label:
        status === 'running'
          ? `正在查看「${folder}」里的题目`
          : status === 'failed'
            ? `查看「${folder}」题目失败`
            : count != null
              ? `查看了「${folder}」里的 ${count} 道题目`
              : `查看了「${folder}」里的题目`,
    }
  }
  if (name === 'search_questions') {
    const keyword = extra?.keyword || args?.keyword || '题目'
    const count = extra?.count ?? extra?.questions?.length
    return {
      target: keyword,
      label:
        status === 'running'
          ? `正在搜索「${keyword}」`
          : status === 'failed'
            ? `搜索「${keyword}」失败`
            : count != null
              ? `找到 ${count} 道与「${keyword}」相关的题目`
              : `搜索了「${keyword}」`,
    }
  }
  if (name === 'get_campus_status') {
    const school = extra?.campus || extra?.name || '校园题库'
    return {
      target: school,
      label:
        status === 'running'
          ? '正在查看校园账号'
          : status === 'failed'
            ? '查看校园账号失败'
            : extra?.loggedIn === false
              ? '还没有登录校园账号'
              : extra?.campus
                ? `查看了校园账号「${school}」`
                : '查看了校园账号',
    }
  }
  if (name === 'list_campus_courses') {
    const count = extra?.count ?? extra?.courses?.length
    const school = extra?.campus || '校园'
    return {
      target: school,
      label:
        status === 'running'
          ? '正在查看校园课程'
          : status === 'failed'
            ? '查看校园课程失败'
            : count != null
              ? `查看了 ${count} 门校园课`
              : '查看了校园课程',
    }
  }
  if (name === 'list_campus_papers') {
    const course = extra?.course || args?.course_name || '课程'
    const count = extra?.count ?? extra?.papers?.length
    return {
      target: course,
      label:
        status === 'running'
          ? `正在查看「${course}」的试卷`
          : status === 'failed'
            ? `查看「${course}」试卷失败`
            : count != null
              ? `查看了「${course}」的 ${count} 份试卷`
              : `查看了「${course}」的试卷`,
    }
  }
  if (name === 'list_campus_uncategorized_questions') {
    return {
      target: extra?.course || args?.course_name || '未分类题目',
      label: status === 'running' ? '正在查看未分类题目'
        : status === 'failed' ? '查看未分类题目失败'
          : `查到了 ${extra?.count ?? 0} 道未分类题目`,
    }
  }
  if (name === 'check_campus_question_duplicate') {
    return {
      target: args?.question || '校园题目',
      label: status === 'running' ? '正在检查校园题目是否重复'
        : status === 'failed' ? '校园题目查重失败'
          : extra?.message || '完成校园题目查重',
    }
  }
  if (name === 'rename_campus_course' || name === 'set_campus_paper_archived' || name === 'reorder_campus_paper_questions') {
    const action = name === 'rename_campus_course' ? '校园课程改名'
      : name === 'set_campus_paper_archived' ? '修改校园试卷归档状态' : '调整校园试卷题目顺序'
    return {
      target: extra?.paper || extra?.name || args?.name || action,
      label: status === 'running' ? `正在${action}`
        : status === 'failed' ? `${action}失败`
          : extra?.message || `已完成${action}`,
    }
  }
  if (name === 'list_campus_questions') {
    const paper = extra?.paper || args?.paper_name || '试卷'
    const count = extra?.count ?? extra?.questions?.length
    return {
      target: paper,
      label:
        status === 'running'
          ? `正在查看校园试卷「${paper}」`
          : status === 'failed'
            ? `查看校园试卷「${paper}」失败`
            : count != null
              ? `查看了「${paper}」里的 ${count} 道校园题`
              : `查看了「${paper}」里的校园题`,
    }
  }
  if (name === 'search_campus_questions') {
    const keyword = extra?.keyword || args?.keyword || '校园题'
    const count = extra?.count ?? extra?.questions?.length
    return {
      target: keyword,
      label:
        status === 'running'
          ? `正在搜索校园题「${keyword}」`
          : status === 'failed'
            ? `搜索校园题失败`
            : count != null
              ? `找到 ${count} 道校园题`
              : `搜索了校园题「${keyword}」`,
    }
  }
  if (name === 'list_campus_tags') {
    const count = extra?.count ?? extra?.tags?.length
    return {
      target: '平台标签',
      label:
        status === 'running'
          ? '正在查看校园平台标签'
          : status === 'failed'
            ? '查看校园平台标签失败'
            : count != null
              ? `查看了 ${count} 个校园平台标签`
              : '查看了校园平台标签',
    }
  }
  if (name === 'update_campus_paper') {
    const paper = extra?.paper || args?.paper_name || args?.name || '试卷'
    const tag = extra?.tag || args?.tag || args?.platform || args?.tag_name
    return {
      target: paper,
      label:
        status === 'running'
          ? `正在修改校园试卷「${paper}」`
          : status === 'failed'
            ? `修改校园试卷失败`
            : tag
              ? `把「${paper}」改成了「${tag}」`
              : `修改了校园试卷「${paper}」`,
    }
  }
  if (name === 'create_campus_course') {
    const course = extra?.name || args?.name || '课程'
    return {
      target: course,
      label: status === 'running'
        ? `正在创建校园课程「${course}」`
        : status === 'failed'
          ? '创建校园课程失败'
          : extra?.status === 'pending'
            ? `已提交校园课程「${course}」审核`
            : `创建了校园课程「${course}」`,
    }
  }
  if (name === 'create_campus_paper') {
    const paper = extra?.paper || extra?.name || args?.name || '试卷'
    return {
      target: paper,
      label:
        status === 'running'
          ? `正在创建校园试卷「${paper}」`
          : status === 'failed'
            ? `创建校园试卷失败`
            : extra?.already
              ? `校园试卷「${paper}」已存在`
              : `创建了校园试卷「${paper}」`,
    }
  }
  if (name === 'save_campus_questions') {
    const count = extra?.saved ?? extra?.count ?? (Array.isArray(args?.questions) ? args.questions.length : 0)
    const paper = extra?.paper || args?.paper_name || '校园试卷'
    const target = count ? `${count} 道题目` : '题目'
    return {
      target,
      label:
        status === 'running'
          ? `正在上传${target}到「${paper}」`
          : status === 'failed'
            ? `上传校园题失败`
            : `上传了${target}到「${paper}」`,
    }
  }
  if (name === 'update_campus_question') {
    const count = extra?.updated ?? extra?.count ?? (Array.isArray(args?.questions) ? args.questions.length : args?.campus_question_id ? 1 : 0)
    return {
      target: count ? `${count} 道校园题` : '校园题',
      label:
        status === 'running'
          ? '正在修改校园题'
          : status === 'failed'
            ? '修改校园题失败'
            : `修改了 ${count || 0} 道校园题`,
    }
  }
  if (name === 'move_questions') {
    const count = extra?.moved ?? (Array.isArray(args?.question_ids) ? args.question_ids.length : args?.question_id ? 1 : 0)
    const folder = extra?.targetName || args?.folder_name || '文件夹'
    const target = count ? `${count} 道题目` : '题目'
    return {
      target,
      label:
        status === 'running'
          ? `正在移动${target}`
          : status === 'failed'
            ? `移动${target}失败`
            : `把${target}移到了「${folder}」`,
    }
  }
  if (name === 'save_questions') {
    const count = extra?.saved ?? (Array.isArray(args?.questions) ? args.questions.length : 0)
    const folder = extra?.folderName || args?.folder_name || '题库'
    const target = count ? `${count} 道题目` : '题目'
    return {
      target,
      label:
        status === 'running'
          ? `正在写入${target}`
          : status === 'failed'
            ? `写入中断，已保存 ${extra?.total_saved ?? count} 道题目`
            : `写入了${target}到「${folder}」`,
    }
  }
  if (name === 'get_question_server_config' || (name === 'question_server' && ['config', 'ocs_json'].includes(extra?.action || args?.action))) {
    return { label: status === 'running' ? '正在查看本机题库配置' : status === 'failed' ? '读取本机题库配置失败' : '查看了本机题库配置' }
  }
  if (name === 'question_server') {
    const action = extra?.action || args?.action
    const running = extra?.running ?? args?.running
    const verb = action === 'start' ? '启动' : action === 'stop' ? '停止' : '查询'
    if (extra?.denied) return { label: '已取消' + verb + '本机题库服务' }
    return { label: status === 'running' ? '正在' + verb + '本机题库服务'
      : status === 'failed' ? verb + '本机题库服务失败'
        : typeof running !== 'boolean' ? '本机题库服务状态未知'
          : running ? '本机题库服务正在运行' : '本机题库服务已停止' }
  }
  if (name === 'update_question') {
    return { label: status === 'running' ? '正在修改本地题目' : status === 'failed' ? '修改本地题目失败'
      : extra?.updated === 0 ? '题目内容无需修改' : '已修改本地题目' }
  }
  if (name === 'update_question_metrics') {
    const count = extra?.updated ?? (Array.isArray(args?.question_ids) ? args.question_ids.length : args?.question_id ? 1 : 0)
    return {
      target: count ? `${count} 道题目` : '题目指标',
      label:
        status === 'running'
          ? '正在更新题目指标'
          : status === 'failed'
            ? '更新题目指标失败'
            : `更新了 ${count || 0} 道题目的指标`,
    }
  }
  if (name === 'list_recent_wrong_questions') {
    const count = extra?.count ?? extra?.questions?.length
    return {
      target: extra?.scope || '错题',
      label:
        status === 'running'
          ? '正在查看最近错题'
          : status === 'failed'
            ? '查看最近错题失败'
            : count != null
              ? `查看了 ${count} 道最近错题`
              : '查看了最近错题',
    }
  }
  if (name === 'get_practice_history') {
    const count = extra?.count ?? extra?.records?.length
    return {
      target: args?.question_id ? `题目 ${args.question_id}` : '练习记录',
      label:
        status === 'running'
          ? '正在查看练习记录'
          : status === 'failed'
            ? '查看练习记录失败'
            : count != null
              ? `查看了 ${count} 条练习记录`
              : '查看了练习记录',
    }
  }
  if (name === 'add_practice_note') {
    return {
      target: args?.question_id ? `题目 ${args.question_id}` : '备注',
      label:
        status === 'running'
          ? '正在写入备注'
          : status === 'failed'
            ? '写入备注失败'
            : '记下了一条练习备注',
    }
  }
  if (name === 'present_quiz') {
    const count = extra?.presented ?? (Array.isArray(args?.questions) ? args.questions.length : 0)
    const title = resolveQuizTitle(args) || extra?.title
    return {
      target: title && title !== '练习' ? title : (count ? `${count} 道练习` : '练习'),
      label:
        status === 'running'
          ? title && title !== '练习' ? `正在出「${title}」` : '正在出题'
          : status === 'failed'
            ? title && title !== '练习' ? `「${title}」出题失败` : '出题失败'
            : title && title !== '练习'
              ? `出示了「${title}」${count} 道可点选练习`
              : `出示了 ${count} 道可点选练习`,
    }
  }
  if (name === 'link_questions_to_knowledge') {
    const count = extra?.linked ?? (Array.isArray(args?.question_ids) ? args.question_ids.length : args?.question_id ? 1 : 0)
    return {
      target: count ? `${count} 道题目` : '题目',
      label:
        status === 'running'
          ? '正在关联知识点'
          : status === 'failed'
            ? '关联知识点失败'
            : `关联了 ${count || 0} 道题目的知识点`,
    }
  }
  if (name === 'list_knowledge_questions') {
    const title = extra?.node_name || args?.node_name || '知识点'
    return {
      target: title,
      label:
        status === 'running'
          ? `正在查看「${title}」的题目`
          : status === 'failed'
            ? '查看知识点题目失败'
            : `查看了「${title}」的相关题目`,
    }
  }
  if (name === 'merge_subjects') {
    return {
      target: extra?.name || args?.target_name || '科目',
      label:
        status === 'running'
          ? '正在合并科目'
          : status === 'failed'
            ? '合并科目失败'
            : extra?.message || '合并了学习科目',
    }
  }
  if (name === 'split_subject') {
    return {
      target: extra?.name || args?.name || '科目',
      label:
        status === 'running'
          ? '正在拆分科目'
          : status === 'failed'
            ? '拆分科目失败'
            : extra?.message || '拆分了学习科目',
    }
  }
  if (name === 'list_subjects') {
    return {
      target: '学习科目',
      label: status === 'running' ? '正在查看科目' : status === 'failed' ? '查看科目失败' : '查看了学习科目',
    }
  }
  if (name === 'get_subject') {
    const title = extra?.name || args?.subject_name || '科目'
    return {
      target: title,
      label: status === 'running' ? `正在查看「${title}」` : status === 'failed' ? `查看「${title}」失败` : `查看了「${title}」`,
    }
  }
  if (name === 'open_knowledge_graph') {
    const title = extra?.name || args?.subject_name || '思维导图'
    return {
      target: title,
      label: status === 'running' ? '正在展开思维导图' : status === 'failed' ? '展开思维导图失败' : `展开了「${title}」的思维导图`,
    }
  }
  if (name === 'evaluate_study_progress') {
    const title = extra?.name || args?.subject_name || '掌握度'
    const count = extra?.updated
    return {
      target: title,
      label: status === 'running'
        ? '正在评估掌握度'
        : status === 'failed'
          ? '评估掌握度失败'
          : extra?.started && count == null
            ? '正在后台评估学习效果'
            : count
              ? `评估完这次的学习效果，更新了 ${count} 个知识点`
              : extra?.message || '完成了学习效果评估',
    }
  }
  if (name === 'create_subject') {
    return {
      target: args?.name || extra?.name || '科目',
      label: status === 'running' ? '正在创建科目' : status === 'failed' ? '创建科目失败' : `创建了科目「${args?.name || extra?.name || ''}」`,
    }
  }
  if (name === 'rename_subject') {
    return {
      target: args?.new_name || '科目',
      label: status === 'running' ? '正在重命名科目' : status === 'failed' ? '重命名科目失败' : '重命名了科目',
    }
  }
  if (name === 'delete_subject') {
    return {
      target: args?.subject_name || '科目',
      label: status === 'running' ? '正在删除科目' : status === 'failed' ? '删除科目失败' : '删除了学习科目',
    }
  }
  if (name === 'attach_study_subject') {
    const title = extra?.name || args?.subject_name || '科目'
    return {
      target: title,
      label: status === 'running' ? '正在挂上学习状态' : status === 'failed' ? '挂上学习状态失败' : `挂上了「${title}」`,
    }
  }
  if (name === 'detach_study_subject') {
    return {
      target: extra?.name || '学习状态',
      label: status === 'running' ? '正在撤下学习状态' : status === 'failed' ? '撤下学习状态失败' : '撤下了学习状态',
    }
  }
  if (name === 'get_knowledge_graph') {
    const missed = extra?.found === false
    return {
      target: extra?.subject?.name || args?.subject_name || '知识图谱',
      label:
        status === 'running'
          ? '正在查看知识图谱'
          : status === 'failed'
            ? '查看知识图谱失败'
            : missed
              ? '未匹配到知识图谱'
              : '查看了知识图谱',
    }
  }
  if (name === 'set_knowledge_graph') {
    const count = extra?.subject?.node_count ?? extra?.nodes?.length ?? extra?.node_count ?? args?.nodes?.length
    return {
      target: extra?.subject?.name || args?.subject_name || '知识图谱',
      label:
        status === 'running'
          ? '正在绘制知识图谱'
          : status === 'failed'
            ? '绘制知识图谱失败'
            : `写入了 ${count || 0} 个知识点`,
    }
  }
  if (name === 'patch_knowledge_graph') {
    const count = extra?.added ?? (Array.isArray(args?.add) ? args.add.length : 0)
    return {
      target: extra?.subject?.name || args?.subject_name || '知识图谱',
      label:
        status === 'running'
          ? '正在添加知识点'
          : status === 'failed'
            ? '添加知识点失败'
            : count
              ? `添加了 ${count} 个知识点`
              : '更新了知识图谱',
    }
  }
  if (name === 'list_agent_skills') {
    return {
      target: 'Skill',
      label:
        status === 'running'
          ? '正在列出 Skill'
          : status === 'failed'
            ? '列出 Skill 失败'
            : '列出了 Skill',
    }
  }
  if (name === 'reset_agent_skill_file') {
    const path = args?.path || 'SKILL.md'
    return {
      target: args?.skill_id || 'Skill',
      label:
        status === 'running'
          ? `正在恢复 ${path}`
          : status === 'failed'
            ? `恢复 ${path} 失败`
            : `恢复了 ${path}`,
    }
  }
  if (name === 'read_agent_skill') {
    const id = args?.skill_id || extra?.id || 'Skill'
    return {
      target: id,
      label:
        status === 'running'
          ? `正在读取 Skill ${id}`
          : status === 'failed'
            ? `读取 Skill ${id} 失败`
            : `读取了 Skill ${id}`,
    }
  }
  if (name === 'read_agent_skill_file') {
    const path = extra?.path || args?.path || '文件索引'
    return {
      target: extra?.id || args?.skill_id || 'Skill',
      label:
        status === 'running'
          ? `正在读取 ${path}`
          : status === 'failed'
            ? `读取 ${path} 失败`
            : extra?.exists === false
              ? `本站尚无经验记录，可创建 ${path}`
            : `读取了 ${path}`,
    }
  }
  if (name === 'write_agent_skill_file') {
    const path = extra?.path || args?.path || '文件'
    return {
      target: extra?.id || args?.skill_id || 'Skill',
      label:
        status === 'running'
          ? `正在写入 ${path}`
          : status === 'failed'
            ? `写入 ${path} 失败`
            : extra?.unchanged === true
              ? `已核对 ${path}，内容未变`
            : `写入了 ${path}`,
    }
  }
  if (name === 'focus_knowledge_graph') {
    const title = extra?.node?.name || args?.node_name || '节点'
    return {
      target: extra?.subject?.name || args?.subject_name || '知识图谱',
      label:
        status === 'running'
          ? `正在聚焦「${title}」`
          : status === 'failed'
            ? `聚焦「${title}」失败`
            : `聚焦了「${title}」`,
    }
  }
  return { target: name, label: name || '未知动作' }
}

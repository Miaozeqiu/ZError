/** 通用浏览器原语。页面身份看网站地图，进度监控用 browser_watch。 */
import { INSTALL_WEBSITE_REPOSITORY_TOOL, WEBSITE_ICON_TOOL } from './websiteTools'
import { HISTORY_TOOLS } from './historyTools'
import { WEBSITE_WORKFLOWS_TOOL } from '../websiteRuntime/workflowDefinition'
import {
  LIST_AGENT_SKILLS_TOOL,
  READ_AGENT_SKILL_FILE_TOOL,
  READ_AGENT_SKILL_TOOL,
  RESET_AGENT_SKILL_FILE_TOOL,
  WRITE_AGENT_SKILL_FILE_TOOL,
} from '../skillTools'

const agreementEffect = { type: 'string', enum: ['accept_terms'], description: '仅用于明确标为同意协议的控件。自动登录、记住密码不是协议，未要求时不勾选。' }
const clickEffect = {
  type: 'string', enum: ['interact', 'draft', 'submit', 'accept_terms'],
  description: '普通交互 interact。仅保存可继续编辑的内容用 draft。最终提交、发布或可能不可撤销的操作用 submit。勾选协议必填 accept_terms。宿主独立核验。',
}
const target = {
  ref: { type: 'string' },
  selector: { type: 'string' },
  frame: { type: 'string' },
}
export const BROWSER_PRESS_KEYS = ['Enter', 'Tab', 'Escape', 'Backspace', 'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'Home', 'End', 'PageUp', 'PageDown', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ']
export const BROWSER_KEY_MODIFIERS = ['Alt', 'Control', 'Meta', 'Shift']

export const BROWSER_PRIMITIVE_TOOLS = [
  WEBSITE_WORKFLOWS_TOOL,
  ...(typeof navigator !== 'undefined' && /^Win/i.test(navigator.platform) ? [{
    type: 'function' as const,
    function: {
      name: 'browser_speech_input',
      description: '用户明确要求合成输入且目标允许时，在当前主页面指定录音按钮上准备一次合成语音。arm 后 30 秒内另行点击该按钮。仅支持纯音频 getUserMedia。ended 仅表示音频流结束，需核对页面回放。不得把合成音频称为本人录音。',
      parameters: { type: 'object', additionalProperties: false, required: ['action', 'origin'], properties: {
        action: { type: 'string', enum: ['arm', 'status', 'cancel'] },
        origin: { type: 'string', description: '当前页协议、主机和可选端口，无路径。' },
        selector: { type: 'string', maxLength: 500, description: 'arm 必填，录音按钮的 CSS 选择器。' },
        nth: { type: 'integer', minimum: 1, description: '匹配多个时必填，按 DOM 顺序从 1 开始，计入隐藏项。' },
        text: { type: 'string', maxLength: 300, description: 'arm 必填，单段合成文本，最多 300 字符。' },
        language: { type: 'string', enum: ['en-US', 'zh-CN'], description: 'arm 必填。' },
      } },
    },
  }] : []),
  ...HISTORY_TOOLS,
  WEBSITE_ICON_TOOL,
  INSTALL_WEBSITE_REPOSITORY_TOOL,
  { type: 'function', function: { name: 'browser_home_shortcuts', description: '首页入口。仅按用户要求改动，新增传 name 和完整网址。', parameters: {
    type: 'object', properties: {
      action: { type: 'string', enum: ['list', 'add', 'update', 'remove'] },
      target: { type: 'string', description: '更新或删除用 ID、完整名称或网址' },
      name: { type: 'string' },
      url: { type: 'string' },
    }, required: ['action'], additionalProperties: false,
  } } },
  { type: 'function', function: { name: 'browser_request_credentials', description: 'HTTPS 登录页先选对登录方式，再取凭据引用。自动识别可见的内嵌登录框，优先用返回的 form 引用填写和点击。用户取消即停。',
    parameters: { type: 'object', properties: { replace_rejected: { type: 'boolean', description: '凭据被拒或需重填时启用' } }, additionalProperties: false },
  } },
  { type: 'function', function: { name: 'browser_select_tab', description: '切换到当前对话拥有的已有标签，不新建或导航。browser_run_status 返回 tabs ID；切换后用 selectedPage 或重新读取页面，不复用旧 ref。', parameters: { type: 'object', properties: { browser_id: { type: 'string' } }, required: ['browser_id'] } } },
  { type: 'function', function: { name: 'browser_open_tab', description: '在当前对话新建标签，打开指定 HTTP(S) 地址并切换过去。', parameters: { type: 'object', additionalProperties: false, properties: { url: { type: 'string' } }, required: ['url'] } } },
  { type: 'function', function: { name: 'browser_close_tab', description: '关闭当前对话中的一个标签。用 browser_run_status 查标签 ID。', parameters: { type: 'object', additionalProperties: false, properties: { browser_id: { type: 'string' } }, required: ['browser_id'] } } },
  { type: 'function', function: { name: 'browser_upload', description: '请用户在系统选择器中选一个文件，交给当前网页的文件输入框。', parameters: { type: 'object', additionalProperties: false, properties: target } } },
  { type: 'function', function: { name: 'browser_downloads', description: '查看或等待当前标签的真实下载结果。点击下载入口后用此工具核对，下载完成后文件在下载目录的 ZError 文件夹内。', parameters: { type: 'object', additionalProperties: false, properties: {
    download_id: { type: 'string' }, wait_seconds: { type: 'integer', minimum: 0, maximum: 60 },
  } } } },
  { type: 'function', function: { name: 'browser_dialog', description: '查看、确定或取消当前网页的原生对话框。操作时填写最新 dialog_id，只有 prompt 可以填普通文字。', parameters: { type: 'object', additionalProperties: false, properties: {
    action: { type: 'string', enum: ['get', 'accept', 'dismiss'] }, dialog_id: { type: 'string' }, text: { type: 'string' },
  }, required: ['action'] } } },
  { type: 'function', function: { name: 'browser_run_status', description: '查看当前运行状态、预算、故障码和不含敏感正文的诊断轨迹。', parameters: { type: 'object', properties: {} } } },
  { type: 'function', function: { name: 'browser_verify_operation', description: '网页操作结果不确定时，先用 browser_select_tab 切回操作回执中的 browserId，读取新页面或截图后登记结果。新标签、旧快照和点击成功都不能代替原标签的回执。', parameters: {
    type: 'object', properties: { operation_id: { type: 'string' }, observation_id: { type: 'string' }, outcome: { type: 'string', enum: ['completed', 'not_completed'] }, evidence: { type: 'string', description: '直接摘录新页面的结果原文或网站字段，保留否定词与完整回执号。not_completed 必须有明确失败或未完成状态，超时、空列表和编号均不足。截图请描述可见结果。不得引用账号、密码、输入值或按钮。' } }, required: ['operation_id', 'observation_id', 'outcome', 'evidence'],
  } } },
  {
    type: 'function',
    function: {
      name: 'browser_set_checked',
      description: '按 ref 或题内唯一 selector 设置单选、复选。失败即停，只核验勾选状态，不提交。',
      parameters: {
        type: 'object', properties: {
          items: { type: 'array', minItems: 1, maxItems: 40, items: {
            type: 'object', properties: {
              ref: { type: 'string' }, selector: { type: 'string' },
              nth: { type: 'integer', minimum: 1 }, frame: { type: 'string' }, checked: { type: 'boolean' },
              effect: agreementEffect,
            }, required: ['checked'],
          } },
        }, required: ['items'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_get_state',
      description: '查看当前网址、标题、图谱节点和本站经验。看元素、点元素都用快照里的 ref。',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_site_graph',
      description: '查看网站图谱。应用内自建网站的图谱可增量修改，upsert_site 后用 upsert_node/upsert_edge 自动保存。仓库或自定义 HTTP 接口的图谱只读，导航补充写入本站本地经验。',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['list', 'get', 'upsert_site', 'upsert_node', 'remove_node', 'upsert_edge', 'remove_edge', 'set_notes', 'save', 'reset'],
            description: 'list/get 查看；upsert_site 建站；upsert_node/edge 增改节点边（自动保存）；save 把内存图谱落盘；reset 从文件恢复',
          },
          siteId: { type: 'string', description: '站点 id，学习通默认 chaoxing；新站点用主机名' },
          host: { type: 'string', description: 'upsert_site 的主机，如 example.com' },
          hostPattern: { type: 'string', description: '站点 URL 正则，默认按 host 转义' },
          name: { type: 'string', description: '站点显示名' },
          id: { type: 'string', description: '节点 id，如 homework-quiz' },
          title: { type: 'string', description: '节点标题' },
          path: { type: 'string', description: '路径说明，给用户看' },
          summary: { type: 'string', description: '节点短说明' },
          structure: { type: 'string', description: '页内结构：入口、iframe 与主要控件' },
          frame: {
            type: 'object',
            description: '页面中已确认的 iframe 外壳标识',
            properties: {
              name: { type: 'string', description: '页面中实际观察到的 iframe 名称或标识' },
              title: { type: 'string', description: '框里是什么' },
              open: { type: 'string', enum: ['top', 'stay'] },
            },
          },
          frames: {
            type: 'array',
            description: '同一 iframe 中实际观察到的页签，通常作为当前节点的子视图记录',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                tab: { type: 'string' },
                name: { type: 'string' },
                title: { type: 'string' },
                open: { type: 'string', enum: ['top', 'stay'] },
                patterns: { type: 'array', items: { type: 'string' } },
              },
            },
          },
          patterns: {
            type: 'array',
            items: { type: 'string' },
            description: 'URL 正则数组，命中任一即认为当前在此节点',
          },
          row: { type: 'integer', description: '布局行，0 起' },
          col: { type: 'integer', description: '布局列：-1 左 / 0 中 / 1 右' },
          from: { type: 'string', description: '边起点节点 id' },
          to: { type: 'string', description: '边终点节点 id' },
          label: { type: 'string', description: '边标签' },
          kind: { type: 'string', enum: ['forward', 'back', 'loop'], description: '边类型' },
          notes: { type: 'array', items: { type: 'string' }, description: '站点备注' },
          note: { type: 'string', description: '单条备注（等价 notes=[note]）' },
        },
        required: ['action'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_get_page',
      description: '读取当前页面及可用子框的快照与 ref。',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_find',
      description: '查本页含摘要外长表，返回命中行数和末项。同一行多控件时看 rowCount 和 lastRow。翻页用 nextOffset。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          regex: { type: 'boolean' },
          offset: { type: 'integer', minimum: 0 },
          limit: { type: 'integer', minimum: 1, maximum: 24 },
          context: { type: 'integer', minimum: 0, maximum: 3 },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_navigate',
      description: '打开 http/https 网址。',
      parameters: {
        type: 'object',
        properties: { url: { type: 'string' } },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_reload',
      description: '刷新当前网页。',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_go_back',
      description: '后退到上一页。',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_go_forward',
      description: '前进到下一页。',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_click',
      description: '点击最新 ref（不用 nth）、可见文字或已核实 CSS。nth 从 1，CSS 含隐藏项。先用返回的新快照核对，同页也可生效。结果不明勿重放写操作。',
      parameters: {
        type: 'object',
        properties: {
          ref: { type: 'string' },
          selector: { type: 'string' },
          text: { type: 'string' },
          nth: { type: 'integer' },
          frame: { type: 'string' },
          button: { type: 'string', enum: ['left', 'right'] },
          click_count: { type: 'integer', enum: [1, 2] },
          effect: clickEffect,
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_click_text',
      description: '按可见文案点击按钮或链接。同文案多个用 nth（从 1）；在某个 iframe 里用 frame。',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: '按钮或链接上的文字，尽量短且精确' },
          nth: { type: 'integer', description: '第几个匹配，从 1 开始。' },
          frame: { type: 'string', description: 'iframe 的 id / mid / src 子串。' },
          effect: clickEffect,
        },
        required: ['text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_hover',
      description: '悬停取新快照。优先 ref，point 用最新主截图左上角起算的 [0,1000) 坐标。',
      parameters: { type: 'object', additionalProperties: false, properties: {
        ...target,
        point: { type: 'object', additionalProperties: false, required: ['screenshot_id', 'x', 'y'], properties: {
          screenshot_id: { type: 'string' },
          x: { type: 'number', minimum: 0 },
          y: { type: 'number', minimum: 0 },
        } },
      } },
    },
  },
  { type: 'function', function: { name: 'browser_select_option', description: '设置原生下拉框。单选 value，多选 values，接受完整名称或值。若控件和选项已列出，直接用 ref。多个独立的查询筛选框可在同一轮分别选择，核对结果后再查询。联动框逐步选择。', parameters: { type: 'object', additionalProperties: false, properties: {
    ...target, value: { type: 'string' }, values: { type: 'array', maxItems: 50, items: { type: 'string' } },
  } } } },
  { type: 'function', function: { name: 'browser_drag', description: '把一个元素拖到同一文档的另一个元素。排序或滑块用 pointer，原生 HTML 拖放区用 html。', parameters: { type: 'object', additionalProperties: false, properties: { from_ref: { type: 'string' }, to_ref: { type: 'string' }, mode: { type: 'string', enum: ['html', 'pointer'] } }, required: ['from_ref', 'to_ref'] } } },
  {
    type: 'function',
    function: {
      name: 'browser_type',
      description: '填 textbox，不提交。优先 ref，其次 CSS（nth 从 1）。text 和 secret_ref 二选一，凭据只传完整变量。',
      parameters: {
        type: 'object',
        properties: {
          ref: { type: 'string' },
          selector: { type: 'string' },
          text: { type: 'string' },
          secret_ref: { type: 'string' },
          nth: { type: 'integer' },
          frame: { type: 'string' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_press',
      description: '核对焦点后发送按键。',
      parameters: { type: 'object', properties: {
        key: { type: 'string', enum: BROWSER_PRESS_KEYS },
        modifiers: { type: 'array', maxItems: 4, uniqueItems: true, items: { type: 'string', enum: BROWSER_KEY_MODIFIERS } },
      }, required: ['key'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_scroll',
      description: '默认翻动整个页面，内层列表加 region。用 amount 移动像素，或用 edge=start/end 到顶/底。默认下移 600px。',
      parameters: {
        type: 'object',
        properties: {
          ...target, amount: { type: 'integer' }, horizontal: { type: 'integer' },
          region: { type: 'string' },
          edge: { type: 'string', enum: ['start', 'end'] },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_eval',
      description:
        '只读检查快照缺失的结构、题干与选项关联或实际控件状态。读取子框时，先用 browser_get_page 找到 frames 中对应的 frameId 和 loaderId，再作为工具参数传入。脚本直接读取目标框的 document，禁止使用 iframe.contentDocument 或 contentWindow；frame 仅作兼容定位，all 默认 false。框失效时重新读取快照。按需一次返回结构化结果；有序内容按 DOM 顺序返回数组，每项绑定页面显示序号、原文和元素 ID/ref，不能按数字键排序推断题号。仅读取已渲染页面，不改值、勾选、点击、播放或调用隐藏接口。',
      parameters: {
        type: 'object',
        properties: {
          script: { type: 'string' },
          frameId: { type: 'string', description: '快照中的精确 frameId，优先使用；不要填 iframe 的 HTML id 或框路径。' },
          loaderId: { type: 'string', description: '与 frameId 同一份快照中的 loaderId，文档更换后必须重新读取。' },
          frame: { type: 'string', description: 'iframe 的 id / mid / src 子串。' },
          all: { type: 'boolean', description: '扫全部 frame。默认 false。' },
        },
        required: ['script'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_screenshot',
      description: '拍摄当前页可视区域，保留已有 ref。用于布局、遮挡、验证码识图。站点工具已标明题目需视觉核对时直接截图，不重复提取文字。验证码同时附原图（若有）。',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_watch',
      description: '挂上当前页视频进度监控。可以传快照里的 video ref。播完会叫醒。挂上之后 finish(watching)，不要用脚本盯进度。',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: '当前任务点标题，可选' },
          ref: { type: 'string', description: '快照里的 video / audio ref，如 e12' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_wait',
      description: '等待 until 条件，默认 30 秒，panel 等解析面板 180 秒。监控中 fn、selector 限 20 秒。',
      parameters: {
        type: 'object',
        properties: {
          seconds: { type: 'integer' },
          until: {
            type: 'string',
            enum: ['panel', 'url', 'selector', 'idle', 'fn', 'response'],
          },
          url: { type: 'string' },
          selector: { type: 'string' },
          fn: { type: 'string' },
          response: { type: 'string', description: '已观察的请求 URL 子串' },
          frame: { type: 'string' },
          idleMs: { type: 'integer' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_course_plan',
      description: '把一门课交给宿主循环。from_snapshot 用快照里的目录和 [done]/[current] 建计划，不用写 CSS。start 会自己点一条来验证下一节。视频和文档宿主自己做，测验和作业做不了时只叫醒这一条。',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['set', 'from_host', 'from_snapshot', 'save_recipe', 'start', 'resume', 'status', 'set_kind', 'skip', 'stop'],
          },
          items: {
            type: 'array',
            description: '清单。每条有 label、kind（video/quiz/homework/doc/other），可选 ref、frame、doneText',
            items: { type: 'object' },
          },
          skips: {
            type: 'object',
            description: 'quiz/homework: skip|save|ask；doc: skip|read',
          },
          recipe: { type: 'object', description: '导航配方，字段只有 item、current、done、next、nextButton、inner' },
          label: { type: 'string' },
          kind: { type: 'string', enum: ['video', 'quiz', 'homework', 'doc', 'other'] },
          host: { type: 'string' },
          courseId: { type: 'string' },
        },
        required: ['action'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_todo',
      description: '记录多步任务进度，set 写具体步骤，实际完成后 check。清单不是用户授权，也不能证明操作成功；有未完成步骤时不要 finish(done)。',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['set', 'add', 'check', 'clear'],
            description: 'set 整表重写；add 追加；check 勾选/改状态；clear 清空',
          },
          items: {
            type: 'array',
            items: { type: 'string' },
            description: 'set 时的步骤文案，3–8 条为宜，用你自己的话写清楚要做什么',
          },
          text: { type: 'string', description: 'add 的文案；check 也可传步骤原文来勾选' },
          id: { type: 'string', description: 'check 时的项 id' },
          index: { type: 'integer', description: 'check 时的序号，从 1 起。都不传就勾第一项未完成' },
          status: {
            type: 'string',
            enum: ['done', 'pending', 'cancelled'],
            description: 'check 目标状态，默认 done',
          },
          reason: { type: 'string', description: '取消步骤、替换或清空未完成清单时必填，说明用户目标或计划为何调整。任务受阻不能假装取消。' },
        },
        required: ['action'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_task',
      description: '派出 explore 或 execute 子 Agent。站点经验使用 write_agent_skill_file 记录。',
      parameters: {
        type: 'object',
        properties: {
          kind: {
            type: 'string',
            enum: ['explore', 'execute'],
            description: 'explore 只看页；execute 按目标点页面',
          },
          goal: { type: 'string', description: '子任务目标，必填' },
          todoId: { type: 'string', description: '对应清单项 id，子成功则自动 check' },
          maxRounds: {
            type: 'integer',
            description: '子循环上限。explore 默认 24，execute 默认 40',
          },
        },
        required: ['kind', 'goal'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_finish',
      description: '核实用户要求的结果已交付才用 done。还需用户选择或提供必要材料时用 blocked，说明已做和仍缺的内容。仅需对话草稿时交付草稿即可。等视频事件用 watching。summary 写实际结果。',
      parameters: {
        type: 'object',
        properties: {
          status: {
            type: 'string',
            enum: ['done', 'blocked', 'watching'],
          },
          summary: { type: 'string' },
          completion: {
            type: 'object', description: '仅限用户明确指定章节编号，核对全部完成标记。整课不能缩小范围。',
            properties: {
              observation_id: { type: 'string', description: '只用最新 get_page 或 screenshot 回执。' },
              targets: { type: 'array', items: { type: 'string' }, description: '指定章节编号，不增不漏。' },
              evidence: { type: 'string', description: '具体页面标记或提交回执，保留实际分数。' },
            }, required: ['observation_id', 'targets', 'evidence'],
          },
          learning: {
            type: 'object', description: '可选，仅报告实际处理过的经验；常规流程省略，covered 必须读过本站 Skill，updated 必须先读后成功写入，deferred 需权限禁止/写入失败证据。',
            properties: {
              decision: { type: 'string', enum: ['updated', 'covered', 'no_new', 'deferred'] },
              reason: { type: 'string', description: '具体的新经验、已有覆盖位置或不保存理由；不要把勾选成功当答案正确。' },
            }, required: ['decision', 'reason'],
          },
        },
        required: ['status', 'summary'],
      },
    },
  },
  LIST_AGENT_SKILLS_TOOL,
  READ_AGENT_SKILL_TOOL,
  READ_AGENT_SKILL_FILE_TOOL,
  WRITE_AGENT_SKILL_FILE_TOOL,
  RESET_AGENT_SKILL_FILE_TOOL,
]


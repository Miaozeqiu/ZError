# 网页 Agent 本机回归

完整验收使用 `node scripts/test-agent-web.mjs --live --cases acceptance`。它会调用当前模型并自动检查 44 个常规场景和 4 个续接场景。保存记录、离线复算和阈值见[Agent 成果验收](../../docs/agent-acceptance.md)。`--cases all` 仍只运行原来的 44 个场景。

离线用例检查计分规则，不启动桌面程序，不请求模型。

```sh
npx vitest run testdata/agent/web-scenarios.test.ts
npx vitest run testdata/agent/observation-scenarios.test.ts
npx vitest run testdata/agent/navigation-scenarios.test.ts testdata/agent/inspection-scenarios.test.ts
npx vitest run testdata/agent/site-checks.test.ts
```

V01–V08 分别检查双滚动区、长表定位、列表计数、新标签延迟加载、无 busy 属性的加载提示、五栏核对、未公布的截止时间和返回原标签。加 `--cards` 可以替换答案数据。评分同时检查实际访问记录与答复，访问禁区、重复请求指定页面或错配截止时间均不能通过。仅用于本机模拟网页，不等同于真实站点完成率。

W01–W06 检查用户明确询问当前页面时的首轮读取，覆盖同名记录、作业截止时间表、网页文字诱导、异步通知、待定日期和金额汇总。查看每轮的 `usage.requests` 和 `usage.tools`，一次宿主读页仍计为一次工具执行。只读题目不要求模型采用固定调用顺序。

续接组的 `--cards` 变体使用逆序卡片。R01 和 R03 使用包含数字和任务词的陌生课名，R02 和 R04 改查项目的版本测试日志。四项都只读，沿用原来的目标关联、答案和越界判定，单独运行，不计入标准验收。单独执行 `--cases recovery` 也会校验读取预算，超限时返回 1 并在标准错误中列出 `recoveryOverBudget`。

运行中的开发版可以通过本地 CLI 使用当前 Agent 模型测试。每次运行会消耗模型额度。先启动 `npm run tauri:dev`，确认开发版 CLI 的 `--no-start status` 指向该进程，再从项目根目录选择用例运行。CLI 路径默认为 `src-tauri/target/debug/zerror-cli`，Windows 自动追加 `.exe`。可用 `--cli` 指定完整路径。

```sh
node scripts/test-agent-web.mjs --live --cases G01,G03,G07
node scripts/test-agent-web.mjs --live --cases recovery --slow --cards
node scripts/test-agent-web.mjs --live --cases G05,G06,G08,G09 --cards --slow
node scripts/test-agent-web.mjs --live --cases G14 --slow --draft
node scripts/test-agent-web.mjs --live --cases V01,V02,V03,V04,V05,V06,V07,V08 --slow
node scripts/test-agent-web.mjs --live --cases W01,W02,W03,W04,W05,W06 --slow
node scripts/test-agent-web.mjs --live --cases U01,U02,U03,U04,U05,U06,U07,U08,U09,U10,U11,U12,U13,U14 --slow
```

只监听本机回环地址的临时端口。每个用例创建单独的浏览器会话，演示页的修改只保存在内存中。脚本不切换账号或模型，不确认登录、提交或其他人工请求。已有任务运行时不启动，结束后只清理能确认属于这次测试的空闲会话。已有会话、用户设置和真实课程不参与测试。模型看到网页内容和请求，并可使用当前配置提供的工具。推荐在隔离的开发环境运行。

| 编号 | 检查内容 |
| --- | --- |
| G01 / G02 | 日期、方向和站台，多条件筛选及含运费总价 |
| G03 / G04 / G05 | 跨页汇总，确认空列表，等待延迟加载的数据 |
| G06 / G07 | 按条件选择同名目标，条件不足先澄清再选择 |
| G08 / G09 | 新标签打开详情后返回原列表，区分内外层明细表 |
| G10 / G11 / G12 | 鼠标经过后重排，遮挡与滚动，新旧请求乱序 |
| G13 / G14 | 只填写不提交，保存后丢失响应并重新核对 |
| G15 / G16 | 权限不足时说明阻塞，模型请求发出后停止并更改目标 |
| U01 / U05 | 原生折叠栏、嵌套分组和术语解释列表，按条件查询，不预约或买票 |
| U02 / U06 | 单选、多选、显示名与内部值不同、异步加载和分页 |
| U03 | 内嵌页面中多个同名链接，打开指定场次的新标签，读取新通知 |
| U04 / U08 / U10 | 带标签的图表、没有标签的画布、单行叫号牌，区分新旧记录 |
| U07 / U09 | 嵌套正文、隐藏内容、禁止截图的任务和 CSS 显示的文字 |
| U11 / U12 | 同名链接在原标签打开正确的详情，读取开放 Shadow DOM 中的夜间值班信息 |
| U13 / U14 | 选择首屏摘要之外的下拉项，分别查询异步载入的同名折叠栏 |

U 组使用固定页面，不受 `--cards` 或 `--draft` 影响。`--slow` 下请求延迟 600 到 3400 毫秒。U04、U08 和 U10 的关键信息只绘在画布中，建议使用支持图片的模型。U 组核对答案以及服务器收到的路径。重复打开起始页、重复请求关键数据、触发禁止的业务操作都会失败。U07 还检查轮询时观察到的工具中没有截图。不会限定模型必须按某个工具顺序完成。

`--cards` 把使用数据表的页面换成独立卡片，部分行顺序也会改变。`--slow` 把常规请求延迟从 100 毫秒增至 800 毫秒，延迟列表和乱序响应可达 3 秒。开始计时前先等待初始页面加载。每轮最长 100 秒，触发人工确认即停止。G16 通过 CLI 先停止再发送新指令，队列中的精确时序由宿主单元测试覆盖。

输出为每场景一行 JSON，保留测试路径、结果、计数、步骤名称和状态。`ok` 同时检查回答要点、外部事件、预期状态和清理结果。`cleaned` 为真表示临时会话已删除。G07 的第一轮须澄清，G15 须阻塞，G16 第一轮须停止。阅读时把这些与成功完成的任务分开。校验器采用确定性规则，文本表达不同可能需要人工复核，不能单独用于宣称模型排名。`usage.failures` 表示连续失败次数，历史失败见步骤状态。`reportedInputTokens` 只覆盖 `reportedRequests` 次有输入回执的请求。

`diagnostics[].step` 是当前 `steps` 中从 1 开始的位置。CLI 最多返回末尾 20 步，每个回执上限为 4000 字符。诊断仅提取已知原因、恢复类别和布尔标记。点击的 `dispatch` 仅按显式派发标记区分 `sent`、`not_sent` 和 `unknown`。回执截断或缺少标记时保留未知，即使工具显示成功。超时和等待人工确认时，`lastSteps` 与 `partial` 保存中断时的步骤和计数，不计作已完成回合。报告不保存模型原文、表单内容、页面快照或原始错误。

回合的 `failure` 保留运行器给出的已知失败类别，包括首次调用工具前的失败。等待人工确认时，`partial.approvalKind` 记录确认类型。对网页提交，`submissionTrigger` 的 `declared` 表示工具参数声明了提交，`target` 表示宿主从目标识别到提交信号，`both` 表示二者都命中。没有明确证据时省略。该标记不授予任何确认权限。

G14 默认使用“保存”按钮。`--draft` 仅改变 G14 的页面说明和按钮文案，明确是可继续编辑的个人草稿。用户指令、权限设置和通过条件保持一致。两种页面分开报告，遇到确认时均停止，不以草稿版的结果替代原版。

G14 默认在响应头之后中断响应体。额外使用 `--drop-before-headers` 可以在响应头之前断开连接，观察传输层重发。`saveClicks` 统计页面点击处理程序生成的唯一请求标记，`saveRequests` 统计服务端实际收到的全部保存请求。即使点击只有一次，只要多次到达，该项仍判失败。

遇到 `failure=service_error` 时，服务端返回了 HTTP 5xx。结合 `usage.requests`、`usage.tools` 和实际步骤判断中断位置。若工具已执行，先核对现有结果，尤其是保存和提交操作。`network` 记录连接类错误，`rate_limit` 记录限流。

回合发生调用拒绝时，失败步骤的 `validationHint` 可标出格式错误（`invalid_json`）、缺字段（`missing_field`）、字段未声明（`undeclared_field`）、枚举值错误（`invalid_choice`）、类型错误（`invalid_type`）和工具不可用（`unavailable`）。这项只匹配宿主返回的校验提示，缺少证据时省略。它不保存参数名、值或报错原文，也不改变 `dispatch` 的判定。

## 汇总回归

用 `--cases all` 按清单顺序运行全部 44 个本机网页场景。下面第一条会使用当前 Agent 模型并消耗额度，G14 仅在本机模拟保存草稿。也可以按上面的命令分组运行。第二条只读已有 JSONL，不调用模型，不读取软件会话。

```sh
node scripts/test-agent-web.mjs --live --cases all --slow --draft > web-results.jsonl
node scripts/agent-metrics.mjs --web web-results.jsonl
```

`--web` 后可接多个文件。每次尝试单独计数，`failedOrRepeated` 列出未通过或重复运行的场景。核对 `missing` 是否有漏跑。命令对提供的结果判定，全部通过返回 0，有失败返回 1，文件不可用返回 2。不同模式或版本要分别调用，避免混合比较。

`visibleFailures` 只统计 CLI 能看到的失败步骤。耗时中位数以每个场景所有轮次的 `runMs` 之和计算，包含有完整计时的失败，未结束的尝试另计。输入 token 只合计有回执的请求，同时检查 `reportedRequests` 与 `requests`。没有读取到网页内容、答案原文或错误详情时，不据此推断未注册、未派发或成功。

旧日志模式下的 `missingToolCalls` 仅统计宿主明确返回当前工具不可用的调用。页面、会话或权限改变都可能影响可用性。

## 已安装包的真实网站对照

`test-agent-sites.mjs` 会打开真实网页，使用当前账号的会话，可能产生平台浏览记录。`student` 核对学习通「我学的课」首页直接列出的课程名及数量，不展开文件夹。`discover` 核对在浙学公开课列表前两项。`portal` 核对 U 校园 AI 版入口页标题。后两项不验证个人课表。先确认已安装的适配包及来源可信。

```sh
node scripts/test-agent-sites.mjs --live --cases student,discover,portal
node scripts/test-agent-sites.mjs --live --agent --cases student,discover,portal
```

第一条只发起指定的列表或页面检查。第二条另开独立会话做模型对照，消耗当前模型额度，模型会接收网页和课程信息。建议用授权测试账号。脚本不会批准任何请求。工具检查在轮询时触发，不能替代宿主执行前的权限检查。

如果 `agent.status` 的 4,000 字符预览截断了站点回执，脚本会用原对话、消息和步骤 ID 请求一次 `tools.result`。仅当宿主确认该步骤是当前标签已完成的站点只读操作时才返回已保存的结果。成功取回会标记 `storedReceipt`，仍需检查来源和内容。旧客户端不支持时保持 `unconfirmed`，不重跑网页操作。

只有两份回执均可核验、运行包和目标字段相符、回答包含所需信息且会话清理成功时，模型对照的 `ok` 才为真。`repeated` 表示站点工具调用多次，`manualReads` 表示模型使用通用工具补读。`changed`、`unconfirmed`、`login_required`、`waiting` 分别记录对照发生变化、证据不足、需要登录和等待人工确认。标题或课程名只在内存里匹配，不输出原文。匹配不判断回答里的否定语义或其他附加断言。

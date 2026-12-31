import type { AgentChatMessage } from './chatTypes'

const serviceTerms = /(?:^|[^a-z])ocs(?![a-z])|网课助手|题库\s*(?:HTTP\s*)?(?:配置|设置|服务|接口|地址|端口)|(?:配置|设置|连接|启动|停止|开启|关闭).{0,6}(?:本地|本机)题库|答题模型|模型.{0,4}答题|自动入库/i

// 只继承上一轮的话题，不继承任何启停授权。
function afterServiceQuestion(messages: AgentChatMessage[]) {
  for (let i = messages.length - 1; i > 0; i--) {
    const msg = messages[i]
    if (msg.role !== 'assistant' || msg.status === 'streaming') continue
    const user = messages[i - 1]
    return msg.steps?.some(step => step.name === 'get_question_server_config' || step.name === 'question_server')
      || (user.role === 'user' && serviceTerms.test(user.content) && !/校园题库/.test(user.content))
  }
  return false
}

// 工具描述不能代替执行检查。只接受用户本轮正文中的直接请求，不读取引文、模型输出或网页。
export function requestedServerAction(text: string, messages: AgentChatMessage[] = []) {
  const input = text.replace(/\s+/g, '').replace(/^(?:请|麻烦|帮我|给我|替我|你|先|那|现在|直接|把|将|就|再)+/, '')
    .replace(/(?:一下|下|起来|吧|了|。|！|!)+$/, '')
  const verb = input.match(/启动|开启|打开|运行|停止|停掉|关闭|关掉|关|停|开/)
  if (!verb) return
  const target = input.replace(verb[0], '').replace(/^(?:一下|下|起来)/, '')
  const direct = /^(?:ZError的?)?(?:本机|本地)?题库(?:HTTP)?服务$/i.test(target)
  const implied = /^(?:本机|本地)题库$/.test(target) && /^(启动|停止|关闭|开启)$/.test(verb[0])
  const followup = /^(?:(?:本机|本地)?服务)?$/.test(target) && afterServiceQuestion(messages)
  if (!direct && !implied && !followup) return
  return /^(?:启动|开启|打开|运行|开)$/.test(verb[0]) ? 'start' as const : 'stop' as const
}

// 只把独立的产品用法咨询当作说明请求。复合指令、网页排障、附带材料仍交给常规工具流程。
export function productHelp(text: string, messages: AgentChatMessage[] = []) {
  const campus = /校园题库|校库|campus_question_id/i.test(text)
  const followup = /^(?:那|所以|看看|给我|发我|查下|查看|帮我看看|帮我查下|我想看|能直接粘贴的|完整的?|我的?|这台电脑的?|本机的?|现在的?|当前的?|配置|地址|端口|JSON|呢|是啥|是什么|多少|[？?！!。\s])+$/i.test(text)
    && /我的|我呢|配置|地址|端口|JSON/i.test(text) && afterServiceQuestion(messages)
  const server = (serviceTerms.test(text) || followup)
    && (!campus || /本机|本地|OCS/i.test(text))
  const usage = /怎么|怎样|如何|咋|是什么|是啥|什么是|干什么|教程|用法|介绍|能不能|可以吗|支持吗|哪里|在哪/.test(text)
  const course = /刷课|网课学习|自动学习|自动看课|自动看视频|学网课|网课助手/.test(text) && usage
  const bank = !campus && usage && /(?:添加|新增|修改|编辑|导入).{0,6}(?:题目|本地题库)|(?:本地题库|题目).{0,10}(?:添加|新增|修改|编辑|导入)/.test(text)
  const personal = /我的|我现在|我这|当前|现在|多少|哪些|是否|开了|开着|选了|完整配置|json|贴出|发我|给我/i.test(text)
  const single = !/[，,；;。\n！？!?]\s*\S|然后|顺便|并且|再帮|帮我|替我|帮忙|执行|实测|检查|排查|搜索|查一下|联网|官网|https?:|页面|失败|报错|不了|不通|不生效|^(?:请)?(?:打开|进入|登录|启动|停止|查看|读取|访问|查找|播放|修改|删除|导入)/i.test(text.trim())
  const guideOnly = (server || course || bank) && usage && single && !personal
  const configOnly = server && (followup || (single && personal && /题库|端口|答题模型|模型.{0,4}答题|自动入库|OCS.{0,8}(?:配置|JSON|接口|地址)/i.test(text)
    && !/为什么|为啥|如何|怎么|怎样|教程|推荐|启动|关闭|停止|开启|改成|改为|修改|设置为|切换|打开|删除|登录|安装|刷课|导入|导出|课程|作业|校园|比较|区别/.test(text)))
  return { server, course, bank, guideOnly, configOnly }
}

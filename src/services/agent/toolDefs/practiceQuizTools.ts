/** 写题 / 练习 / 出题 */

export const PRACTICE_QUIZ_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'get_question_server_config',
      description: '读本机题库服务配置、端口、OCS 地址、答题模型和自动入库。用户要复制 JSON 时 include_json=true。',
      parameters: {
        type: 'object', additionalProperties: false,
        properties: {
          include_json: { type: 'boolean' },
          reply_directly: { type: 'boolean', description: '仅需展示配置时设为 true，直接交付原文。' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'question_server',
      description: '本机题库服务。config 含状态，ocs_json 完整配置。仅展示用 reply_directly，启停由客户端按权限处理确认。',
      parameters: {
        type: 'object', additionalProperties: false, required: ['action'],
        properties: {
          action: { type: 'string', enum: ['status', 'config', 'ocs_json', 'start', 'stop'] },
          reply_directly: { type: 'boolean' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_question',
      description: '修改本地题库中已有的一道题，保留题号、文件夹和练习记录。只传要改的字段。用用户指定或 list_questions / search_questions 查到的本地题目 ID，重名时先核对。不可使用校园题库 ID、网页题号或练习序号。已自动读回核实，成功后无需再查。新增用 save_questions。',
      parameters: {
        type: 'object', additionalProperties: false, required: ['question_id'],
        properties: {
          question_id: { type: 'integer', minimum: 1 },
          folder_id: { type: 'integer', minimum: 0, description: '已知所属文件夹时传入核对，根目录为 0' },
          question: { type: 'string', description: '新题干' },
          options: { type: 'string', description: '完整新选项，每行一项。仅明确清空选项时传空字符串' },
          answer: { type: 'string', description: '新答案' },
          question_type: { type: 'string', description: '新题型' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'move_questions',
      description: '把指定题目移到另一个文件夹。必须用 question_ids（来自 list_questions / search_questions），或用 keyword 在源文件夹里匹配。不要用这个工具移动整个文件夹，移动文件夹请用 move_folder。一次最多 50 道。',
      parameters: {
        type: 'object',
        properties: {
          question_ids: {
            type: 'array',
            items: { type: 'integer' },
            description: '要移动的题目 Id 列表',
          },
          question_id: { type: 'integer', description: '只移一道时可用' },
          keyword: { type: 'string', description: '按题干匹配源文件夹中的题目' },
          source_folder_id: { type: 'integer' },
          source_folder_name: { type: 'string' },
          folder_id: { type: 'integer', description: '目标文件夹 Id' },
          folder_name: { type: 'string', description: '目标文件夹名称' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'save_questions',
      description: '把题目写入指定文件夹。用户要求保存、收录、导入题目时必须调用。questions 每批 1–20 道；或传 get_file_info 的 ready_import.result_id 或 run_file_script 的 result_id 自动保存全部解析结果（可取消、失败后用同一 result_id 续传）。两者只能传一个。无答案填空字符串，不要编造。以 complete 和 total_saved 核对是否完成。',
      parameters: {
        type: 'object',
        properties: {
          folder_id: { type: 'integer', description: '本地题库目标文件夹 Id；沿用上下文，未知时先查目录并自行选择或创建，不要求用户指定' },
          folder_name: { type: 'string', description: '文件夹名称，不知道 Id 时可用' },
          file_id: { type: 'string', description: '按附件分批传 questions 时标明来源，多附件时必填。用 result_id 时由宿主关联。' },
          result_id: { type: 'string', description: '当前会话 get_file_info 的 ready_import.result_id、run_file_script 的解析结果，或 save_questions 未完成时返回的续传引用。沿用原目录，不要重发 questions。' },
          questions: {
            type: 'array', minItems: 1, maxItems: 20,
            items: {
              type: 'object',
              properties: {
                question: { type: 'string' },
                options: { type: 'string' },
                answer: { type: 'string' },
                question_type: { type: 'string' },
                importance: { type: 'integer', description: '0未设置 1低 2中 3高' },
                mastery: { type: 'integer', description: '0未设置 1未掌握 2一般 3已掌握' },
                difficulty: { type: 'integer', description: '0未设置 1简单 2中等 3困难' },
                knowledge_point: { type: 'string', description: '对应知识点或节名' },
                node_name: { type: 'string', description: '图谱节点名，可与 knowledge_point 相同' },
                node_id: { type: 'integer', description: '已有知识点 Id' },
                parent_name: { type: 'string', description: '所属章名，没有对应节点时用来挂到该章下' },
                subject_id: { type: 'integer' },
              },
              required: ['question', 'answer'],
            },
          },
        },
        anyOf: [{ required: ['questions'] }, { required: ['result_id'] }],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_question_metrics',
      description: '更新题库题目的重要性、掌握程度或难度。必须用 list_questions / search_questions 拿到的 question_ids。取值 0–3，也可写低/中/高、未掌握/一般/已掌握、简单/中等/困难。',
      parameters: {
        type: 'object',
        properties: {
          question_ids: { type: 'array', items: { type: 'integer' } },
          question_id: { type: 'integer' },
          importance: { description: '重要性' },
          mastery: { description: '掌握程度' },
          difficulty: { description: '难度' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_recent_wrong_questions',
      description: '查看最近答错的题目。用户问错题、要订正、复习刚错过的题时调用。可按科目、知识点或文件夹筛选，返回题干、上次错选、错了几次、最近 5 次对错。',
      parameters: {
        type: 'object',
        properties: {
          subject_id: { type: 'integer', description: '学习科目 Id，挂着学习状态时可省略' },
          subject_name: { type: 'string' },
          node_id: { type: 'integer', description: '只看某个知识点及其子节点' },
          node_name: { type: 'string' },
          folder_id: { type: 'integer' },
          folder_name: { type: 'string' },
          days: { type: 'integer', description: '最近几天，默认 30' },
          limit: { type: 'integer', description: '最多返回多少道，默认 20，最大 40' },
          unresolved_only: { type: 'boolean', description: '只看最后一次仍是错的题，默认 false' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_practice_history',
      description: '查看某道题的历史作答和备注，出题或讲评前可调用，避免重复出刚错过的题或忽略用户备注。',
      parameters: {
        type: 'object',
        properties: {
          question_id: { type: 'integer' },
          limit: { type: 'integer', description: '默认 10，最多 30' },
        },
        required: ['question_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_practice_note',
      description: '给某道题追加一条备注，供以后出题和讲解参考。用户要求记下易错点、口诀或复习提示时使用。',
      parameters: {
        type: 'object',
        properties: {
          question_id: { type: 'integer' },
          note: { type: 'string' },
        },
        required: ['question_id', 'note'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'present_quiz',
      description: '向用户出示可点选的练习题。选择题必须用这个工具，不要把选项写成普通 Markdown。必须用 title 给这次练习起短名字。本地题用 question_ids；校园题用 campus_question_ids 或 paper_id，系统会按校园题库原文出题，不要抄选项。订正错题时先 list_recent_wrong_questions。也可以只传 count，从未掌握的本地题里抽。一次最多 10 道。',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: '练习卡片的短标题，包含实际主题或章节和练习类型，不要只用「练习」。' },
          question_ids: { type: 'array', items: { type: 'integer' }, description: '本地题库题目 Id 列表' },
          campus_question_ids: { type: 'array', items: { type: 'integer' }, description: '校园题 Id，来自 list_campus_questions。系统按原文出题。' },
          paper_id: { type: 'integer', description: '校园试卷 Id，出示这份试卷里的题' },
          paper_name: { type: 'string' },
          count: { type: 'integer', description: '未指定题目时自动抽取的数量，默认 5' },
          folder_id: { type: 'integer' },
          node_id: { type: 'integer', description: '这批题默认挂到的知识点 Id' },
          node_name: { type: 'string', description: '这批题默认挂到的知识点或节名' },
          knowledge_point: { type: 'string' },
          parent_name: { type: 'string' },
          questions: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                question_id: { type: 'integer', description: '本地题库题目 Id' },
                campus_question_id: { type: 'integer', description: '校园题 Id，有这个就不要再手写 options' },
                question: { type: 'string' },
                options: { type: 'string', description: 'A. ...\\nB. ...。校园题不要填这个字段' },
                answer: { type: 'string' },
                question_type: { type: 'string', description: '单选/多选/判断/填空' },
                explanation: { type: 'string' },
                knowledge_point: { type: 'string', description: '对应知识点或节名' },
                node_name: { type: 'string' },
                node_id: { type: 'integer' },
                parent_name: { type: 'string' },
              },
            },
          },
        },
      },
    },
  },
]

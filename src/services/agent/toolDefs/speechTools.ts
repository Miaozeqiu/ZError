export const SYNTHESIZE_SPEECH_TOOL = {
  type: 'function',
  function: {
    name: 'synthesize_speech',
    description: '用 Windows 本地系统音色将普通文本按顺序合成为独立 WAV 文件，可选试听。返回缓存目录、文件名和时长。不使用麦克风，不上传或提交。每批共 1600 字符以内，试听限 240 字符。',
    parameters: {
      type: 'object', additionalProperties: false, required: ['texts', 'language'],
      properties: {
        texts: { type: 'array', minItems: 1, maxItems: 16, items: { type: 'string', minLength: 1, maxLength: 300 },
          description: '每段对应一个文件，按朗读顺序传入纯文本。' },
        language: { type: 'string', enum: ['en-US', 'zh-CN'], description: '英文或普通话。' },
        rate: { type: 'integer', minimum: -5, maximum: 5, description: '默认 0，负数减慢，正数加快。' },
        play: { type: 'boolean', description: '用户需要听示范时传 true，默认只生成文件。' },
      },
    },
  },
}

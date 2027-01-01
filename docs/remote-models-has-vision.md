# 远程模型：用 `hasVision` 代替「文本 / 视觉」分类

客户端通过 `GET https://open.zerrorai.com/v1/config/models` 获取模型配置。每个对话模型在 `models` 中只下发一次，用布尔字段 `hasVision` 标明是否支持视觉输入。

ZE 平台的文生图型号单独放在 `imageModels`。设置页在「内置模型 → 生图」展示型号和 `questionCallsPerImage` 参考价格，缺失时不估算。默认选择保存为 `selectedImageModel`，对话中指定的型号仅用于当前调用。下文的分类规则只适用于对话模型。

客户端以 `async: true` 提交 `POST /ai/v1/images/generations`。提交断线且未收到任务 ID 时，在当前调用内复用原令牌、请求体和 `Idempotency-Key` 恢复任务。收到 ID 后只用 `GET /ai/v1/images/generations/{id}` 查询，默认每 2 秒一次。完成时从 `data[0].b64_json` 取图并随对话加密保存，实际消耗取 `usage.question_calls`。`failed`、`uncertain`、`expired` 和 HTTP 410 都会结束查询。停止对话只中断本机等待，不会撤销服务端已受理的任务。

---

## 1. 客户端怎么用

| 设置页 / 选择器 | 显示哪些远程模型 |
|-----------------|------------------|
| 文本 | 全部 |
| 总结 | 全部 |
| agent | 全部 |
| 视觉 | 仅 `hasVision === true` |

本地自定义模型也是同一套规则。远程模型的视觉开关由管理员下发，用户不能在客户端改。

同步时客户端会：

- 把远程模型的 `category` **强制写成 `text`**（本地不再存 `vision`）
- 用下面规则算出 `hasVision`，写入本地

---

## 2. 请改成这样

每个模型加一个布尔字段，**推荐只用 `hasVision`**：

```json
{
  "id": "gpt-4o",
  "modelId": "gpt-4o",
  "displayName": "GPT-4o",
  "hasVision": true,
  "enabled": true,
  "apiProtocol": "openai-chat",
  "enableThinking": false
}
```

没有视觉能力就写 `false`，或省略（省略 = 没有视觉能力，除非还走下面的旧字段兼容）。

不要再为同一个模型发两条（一条 `category: "text"`、一条 `category: "vision"`）。

---

## 3. 客户端认哪些字段（按优先级）

只看**模型对象**，不看平台。

| 优先级 | 字段 | 为真 | 为假 |
|--------|------|------|------|
| 1 | `hasVision` | 有视觉 | 无视觉，后面不再看 |
| 1 | `has_vision` | 同上 | 同上 |
| 1 | `vision` | 同上 | 同上 |
| 2 | `capabilities` 是数组，且含 `"vision"`（大小写不敏感） | 有视觉 | — |
| 2 | `capabilities` 是对象，且 `capabilities.vision === true` | 有视觉 | — |
| 3（兼容旧数据） | `category === "vision"` | 有视觉 | 无视觉 |

注意：

- 只要 `hasVision` / `has_vision` / `vision` **显式为 `true` 或 `false`**，就以它为准，不再看 `category`。
- 字符串 `"true"`、`1` **不算** true，必须是 JSON 布尔值。
- `jsCode`、`pricing`、`name`、`icon`、`description` 远程仍会忽略（和以前一样）。

推荐后台只维护 `hasVision`，不要同时写好几套字段，以免以后对不齐。

---

## 4. 旧客户端怎么办

线上如果还有**旧版** ZError（按 `category === "vision"` 筛视觉列表）：

- 只加 `hasVision: true`、同时把 `category` 改成 `text` → **旧客户端视觉列表会空**
- 过渡期建议：**有视觉的模型同时写**

```json
{
  "hasVision": true,
  "category": "vision"
}
```

新客户端会把本地 `category` 改成 `text`，视觉列表只看 `hasVision`。  
等旧客户端都升上去后，`category` 可以一律发 `text`，或干脆不发。

没有视觉能力的模型：

```json
{
  "hasVision": false,
  "category": "text"
}
```

---

## 5. 模型配置响应示例

顶层结构不用改，还是 `platforms[].models[]`。只改模型字段。

```json
{
  "providers_list": ["openai", "anthropic"],
  "model_icon_mappings": [],
  "platforms": [
    {
      "id": "openai",
      "name": "openai",
      "displayName": "OpenAI",
      "baseUrl": "https://api.openai.com",
      "enabled": true,
      "models": [
        {
          "id": "gpt-4o",
          "modelId": "gpt-4o",
          "displayName": "GPT-4o",
          "hasVision": true,
          "category": "vision",
          "enabled": true,
          "maxTokens": 4096,
          "temperature": 0.7,
          "topP": 0.9,
          "apiProtocol": "openai-chat",
          "enableThinking": false
        },
        {
          "id": "gpt-4o-mini",
          "modelId": "gpt-4o-mini",
          "displayName": "GPT-4o mini",
          "hasVision": true,
          "category": "vision",
          "enabled": true,
          "apiProtocol": "openai-chat"
        },
        {
          "id": "o3-mini",
          "modelId": "o3-mini",
          "displayName": "o3-mini",
          "hasVision": false,
          "category": "text",
          "enabled": true,
          "apiProtocol": "openai-chat",
          "enableThinking": true,
          "thinkingEffort": "medium"
        }
      ]
    }
  ]
}
```

`category` 在新客户端里不再参与筛选；上面仍写 `vision` 只是为了旧客户端。

---

## 6. 后台（ze-admin）建议怎么改

模型编辑里：

1. 去掉「模型类型 = 文本 / 视觉」这种互斥选项（如果有）。
2. 加一个开关：**视觉能力** → 写入 `hasVision`。
3. 保存配置时保留该字段，并在模型配置接口中返回。
4. 过渡期：`hasVision === true` 时继续写 `category: "vision"`，否则 `"text"`。
5. 库里如果同一个模型存了两条（文本一条、视觉一条），合并成一条，只保留 `hasVision`。

发布后检查 `GET /v1/config/models` 返回的 `platforms[].models[]`，确认修改已生效。

---

## 7. 改完自检

1. 有视觉的模型：`hasVision: true`（过渡期再加 `category: "vision"`）。
2. 纯文本模型：`hasVision: false` 或省略。
3. 没有重复的「同 id 一条 text、一条 vision」。
4. 客户端同步后：文本 / 总结 / agent 能看到全部；视觉列表只有带视觉能力的。
5. 远程模型点「查看」时，视觉开关是管理员下发的，本地改不了。

客户端在 `src/services/model/configRemote.ts` 获取配置，在 `src/services/model/configTypes.ts` 的 `resolveRemoteHasVision` 中解析视觉能力。

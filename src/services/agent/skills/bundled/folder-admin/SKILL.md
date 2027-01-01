---
name: folder-admin
description: 管理本地题库文件夹，修改题干、选项、答案和题型，移动题目、改指标、挂知识点。
compatibility: Requires ZError question-bank folder tools.
metadata:
  display-name: 题库文件夹
---

# 题库文件夹

用户要整理文件夹、修改本地题目、挪题、改指标或把题挂到某节时使用。细则见 [references/workflow.md](references/workflow.md)。

- 不确定目标时先 `list_folders` / `get_folder_info`
- 消息里有 `folder_id=` 必须用它
- 修改已有题目用 `update_question`，只传要修改的字段，保留原题号
- 默认文件夹（Id=0）不能重命名、移动或删除
- 删除文件夹必须用户说清楚，并说明题目是一起删还是留着

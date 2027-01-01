# 知识图谱工作流

学习页的科目和知识图谱独立于题库文件夹。

## 先看

- `list_subjects` 看有哪些科目
- `get_subject` 打开某一科
- `get_knowledge_graph` 改图、聚焦或讲解前先调用
- 用户只要求查看、打开或聚焦时，空图也只报告现状。读取失败或没有匹配科目时，先核对科目列表和用户目标
- 修改时用核对过的 `subject_id` 或完整名称。用户指定了科目时，不能改用当前挂载的其他科目
- 用户说想学某科：先 `list_subjects`，有同名就 `attach_study_subject`，没有就 `create_subject` 再挂上
- 用户说撤下、不学了：`detach_study_subject`
- 几门课合成一门：`merge_subjects`；某几章拆成新科目：先 `get_knowledge_graph` 再 `split_subject`

## 已有图谱

按用户这句话做事：说补、加、改名、删某一章/节就 `patch_knowledge_graph`。没说重画不要清空。不要为凑节点数继续加。

用户只说绘制或完善已有图谱时，先核对已有目录，只补缺失的章或节，保留已有节点及遗忘进度。

## 重画

只有用户说重画、推倒重来、全部重做才 `set_knowledge_graph`，必须 `replace=true`。

## 空图从零画

1. 用户要求绘制时，按其提供的材料、实际目录和要求的深度组织。没有目录时可依据学习目标拟定结构，说明这是建议结构，不声称来自指定教材。
2. 用 `patch_knowledge_graph` 写入所需节点。较大目录可分批，先写父节点，再用父节点的 key 或实际名称作为 `parent_key`。
3. 对照用户指定的范围核对返回结果。要求已满足即停止。写入结果不确定时，重新读取图谱，避免重复添加。

## 界面

- 点名某一章/节时调用 `focus_knowledge_graph`，`node_name` 用图谱里的实际名称。分批画图时不要对每个新节点 focus
- 打开/展开思维导图：`open_knowledge_graph`
- 新建科目：`create_subject`；重命名 `rename_subject`；删除须用户说清楚

## 进度

图谱进度是 7 段遗忘曲线，不是题目掌握度 0–3。不要用 `patch_knowledge_graph` 改 mastery，不要自己口头打分。仅查询进度时用 `get_subject`。实际讲解后或用户明确要求评估时调用 `evaluate_study_progress`。答完整组练习后请求解析，系统会根据作答记录自动评估，无需重复调用。`hint` 只写这次真正讲到、练到或用户点名的节名（叶子），不要写章名，不要写「基础/入门」。画图谱、只列出目录、只 focus、动笔讲解之前、只闲聊时不要调用。

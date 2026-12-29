# 登录和退出

优先用本站的登录或退出工具。先核对当前站点和登录状态，目标已达到时不用重做。跳转到统一认证页后，回到目标网站核对身份和状态。

## 登录

1. 在目标 HTTPS 登录页用 `browser_request_credentials` 获取本站凭据引用。不要让用户在聊天中发明文。用户消息中已有明文时，先用 `protect_credentials` 登记，可传消息 ID 为 `source_message_id`。只有已确认属于同一网站的域名才共用凭据。
2. “已隐藏的网站凭据”没有网站归属，不能用旧引用代替。遇到该标记、网站明确拒绝旧密码或用户要求修改时，调用 `browser_request_credentials(replace_rejected=true)`。取消后停止。手动填表时，`browser_type` 传 `secret_ref`，不把值放进 `text` 或脚本。
3. 协议复选框用 `browser_set_checked`，在 `items` 对应项中传当前控件的 `ref`、`checked=true`、`effect="accept_terms"`。等待宿主确认，不播报或提前结束，不用脚本、按键代替确认。收到 `agreement_declined` 后停止并回复“已取消登录”。
4. 只有协议说明和政策链接时，无需勾选。自动登录、保存密码属于可选偏好，只有用户明确要求时才设置，不能标记为协议。
5. 必需的协议已确认或页面没有协议控件时，点击登录。点击回执只证明操作已发出。等页面落地，检查账号菜单、头像或明确的已登录状态，不重复登录。

## 退出

先看当前页面。找不到退出项时，用 `browser_hover` 悬停账户菜单或头像，读取新快照再点击退出。快照找不到入口且允许截图时，可用截图和 `browser_hover` 的 `point` 定位头像。个人中心作为备选。用 `browser_get_page` 核对目标站登录入口或未登录状态。

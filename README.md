<div align="center">
  <img src="public/icons/app-icon.png" width="96" height="96" alt="ZError 图标">
  <h1>ZError</h1>
  <p><strong>用 AI 完成学习通、在浙学等平台的网课</strong><br>管理本地题库，支持 OCS 网课助手</p>
  <p>
    <a href="https://github.com/Miaozeqiu/ZError/releases/latest"><strong>下载最新版</strong></a> ·
    <a href="https://app.zerror.cc/">官网</a> ·
    <a href="https://www.bilibili.com/video/BV12PSQBLE5G">视频教程</a> ·
    <a href="docs/cli.md">命令行文档</a>
  </p>
</div>

![ZError 的 Agent 首页，提供完成网课、文件导入、题目讲解、出题练习和知识图谱等入口](docs/images/agent-home.png)

## 完成网课

在 **Agent → 新对话** 点击 **完成网课**，告诉 Agent 平台、课程名称和要完成的任务。也可以直接发消息。

- **学习通**　「帮我完成学习通《大学英语》第三章还没做完的任务，遇到测验先让我看答案。」
- **在浙学**　「帮我把在浙学《高等数学》第二章的视频看完，再检查一下还有哪些任务没完成。」

你可以在内置浏览器中查看进度，随时接管操作。使用内置 Agent 无需安装 OCS，也无需启动本机题库服务。

**U 校园 AI** 支持播放课时视频、核对学习进度和完成练习。**智慧树** 目前支持查看课表、打开指定课程。

在 **设置 → Agent 设置** 中可以管理[网站适配包](docs/website-repository.md)，并设置提交作业前是否需要确认。

## 第一次使用

从 [GitHub Releases](https://github.com/Miaozeqiu/ZError/releases/latest) 下载适合你电脑的安装包。

- **Windows 10/11**（x64）下载 `.exe`
- **macOS**（Apple Silicon）下载 `.dmg`
- **Linux**（x64，实验性）下载 `.deb` 或 `.AppImage`

打开 **设置 → 模型设置**，登录 ZE 默认平台，或启用其他平台并填写 API Key。要使用 Agent 完成网课或管理题库，请在 **Agent** 分类下选择一个模型。

### 用 Agent 管理题库和复习

- **导入题目**　拖入 Word 文档后说「把这些题放进『期末复习』文件夹，保留原答案，没给答案的先留空。」
- **讲解题目**　粘贴题目截图后说「先给我一个提示，等我选完再逐项解释。」
- **复习错题**　「从『期末复习』里挑 5 道我做错过的题，一次出一道。」

导入后可以在 **题库** 里核对题干、修改答案或调整文件夹。处理图片题时，请选择支持视觉的模型。

### 让 OCS 连接本机题库

1. 在 **模型设置 → 答题** 中至少选一个模型。答题模型和 Agent 模型分别设置。
2. 打开左侧的 **本机题库服务**，点击 **启动**。
3. 在同一页打开 **OCS 题库配置**，点击 **复制配置**，把完整的 JSON 粘贴到 OCS 网课助手的题库配置中。

查题时请保持服务运行。若 OCS 查不到题，先在 **本机题库服务** 查看请求记录。如果没有收到请求，检查端口是否一致。改过端口后，需要重新复制配置并更新到 OCS。

## 命令行

桌面安装包自带 [ZError CLI](docs/cli.md)。首次打开软件后，新开一个终端即可使用。

```sh
zerror status
zerror folders list
zerror agent run "查找条件概率题" --wait
```

如果终端找不到 `zerror`，前往 **设置 → 常规设置 → ZError CLI**，点击 **修复命令行**，然后重新打开终端。

## 开发与测试

ZError 使用 Vue、TypeScript 和 Tauri。安装 Node.js 22、Rust 稳定版和对应平台的 Tauri 依赖后，在仓库根目录运行以下命令。

```sh
npm ci
npm run tauri:dev
```

| 命令 | 用途 |
| --- | --- |
| `npm run dev` / `npm run build` / `npm run preview` | 启动前端、检查类型并构建、预览构建结果 |
| `npm run tauri:build` / `npm run tauri:build:win` | 构建桌面安装包 / 在 Windows 上打包 NSIS 并签署更新包 |
| `npm test` / `npm run test:mcp` | 运行全部前端测试 / 搜索专项测试 |
| `npm run rust:check` / `npm run rust:test` | 通过 Bash 脚本检查 Rust 代码 / 运行原生单元测试 |
| `npm run test:release` | 执行前端、原生、CLI 与 Skill 安装升级回归 |

<details>
<summary>Linux 构建与 AppImage 启动</summary>

以 Debian / Ubuntu 为例，先安装系统依赖，再在仓库根目录构建。

```sh
sudo apt install libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev libasound2-dev patchelf libsecret-tools
npm ci
npm run tauri:build -- --bundles appimage
```

AppImage 默认输出到 `src-tauri/target/release/bundle/appimage/`。运行时需要 FUSE 2，未安装时可用 `APPIMAGE_EXTRACT_AND_RUN=1 ./ZError.AppImage` 启动，请将文件名换成实际下载的文件名。需要提权时，软件通过 Polkit 的 `pkexec` 请求授权。

</details>

发布前请按[上线前测试说明](docs/release-testing.md)验证安装后的桌面流程。GitHub Actions 在当前提交通过回归和三平台安装包验证后签署更新包。

## 许可证

[MIT](LICENSE)

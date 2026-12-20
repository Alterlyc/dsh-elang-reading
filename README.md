# 慧学外语阅读练习助手（DSH 插件）

一个面向 DeepSeek Harness（DSH）的本地插件：在 DSH 对话里使用 `elang_reading` 工具，辅助完成浙江大学[慧学外语](https://elang.zju.edu.cn/)「书海遨游」阅读练习。

> 非官方项目，与浙江大学、慧学外语、DeepSeek Harness 无隶属或背书关系。请在遵守学校规定和课程要求的前提下，仅用于自己的账号与学习。

## 它能做什么

- 读取当前登录账号可见的阅读主题，由使用者自己选择主题，**不内置任何人的默认主题**。
- 列出一个主题中的篇目、完成状态和未完成数量，打开第一篇未完成篇目。
- 返回原文、作答说明、题目和选项；支持页面中出现的判断题、选择题、下拉填空题。
- 将模型阅读后给出的答案写入页面，并回读确认是否选中。
- 按站点规则完成解锁：把原文滚到底、在题目区滚动查看，再等待计时达到 2:00 后点击“提交”和“确定”。
- 核验结果页上的答题数、正确率、交卷日期，并返回当前主题还剩多少篇未完成。
- 未提交的答案受保护、已完成篇目默认不重开；需要人工处理的登录和验证码会明确交还使用者。

插件不捆绑题库或答案，不保证得分，也不会绕过验证码、登录或站点计时。实际答题由你在 DSH 中使用的模型阅读当前文章后完成。

## 系统要求

| 项目 | 要求 |
| --- | --- |
| 宿主 | DeepSeek Harness Desktop，已在 `0.3.0-rc.4` 验证；`engines.dsh` 为 `^0.3.0-rc.4` |
| 操作系统 | 已在 Windows 上实测；macOS / Linux 有路径与启动逻辑但**尚未实测** |
| 浏览器 | 本机已安装 Microsoft Edge 或 Google Chrome；不包含在仓库里，也不会启动 Firefox/Safari |
| 账号 | 使用者本人的浙江大学账号，能正常访问 elang.zju.edu.cn 的“书海遨游” |
| 运行插件 | 不需要另装 Node 依赖。仓库已带 `playwright-core`，直接由 DSH 加载 |
| 开发/测试 | Node.js 22.8 或更高（仅运行仓库测试时需要） |

**不是“任意浏览器”插件**：它由 DSH 调用 Playwright 启动一个独立的 Edge/Chrome 会话。不是浏览器扩展，不能直接用于其他 AI 客户端，也不是独立网站。

## 安装

1. 下载或克隆本仓库到本机普通目录，例如 `D:\tools\dsh-elang-reading`，不要在压缩包预览窗口里直接安装。
2. 在 DSH Desktop 打开 **插件 / Plugins** 页面，选择 **添加插件 / Add plugin**（本地目录），选中包含 `package.json` 的仓库根目录。
3. 安装后确认插件 **Elang reading practice assistant / 慧学外语阅读练习助手** 已启用。工具列表会出现 `elang_reading`，技能列表会出现 `zju-elang-reading`。
4. 新开一个对话，直接说：

   > 用“慧学外语阅读练习助手”，先列出可选的阅读主题。

也可以让 DSH 助手通过 `plugin_manager` 的 `install_bundle` 安装该本地目录，再确认其 `application` 为 `applied`。

### 更新

拉取仓库最新版本后，在插件的管理界面禁用再启用，或让助手用 `plugin_manager` 的 `set_plugin` 对已安装的插件行传 `enabled: true` 重新加载。更新仅替换插件代码，不会删除你的独立浏览器配置；如果新版改变状态文件格式，请先阅读 [CHANGELOG.md](CHANGELOG.md)。

## 第一次使用

### 1. 选择自己的主题

插件首次没有保存主题时，对 DSH 说“列出阅读主题”或“开始做阅读练习”。助手会调用 `list`，得到类似 `choose_topic` 的结果：

```json
{
  "ok": true,
  "status": "choose_topic",
  "subjects": [
    { "name": "旅游与交通", "resourceCount": 6 },
    { "name": "历史与文化", "resourceCount": 14 },
    { "name": "商业与经济", "resourceCount": 16 }
  ]
}
```

把列表给用户看，由使用者选择。例如选择“商业与经济”后，助手调用：

```json
{ "action": "list", "subjectName": "商业与经济" }
```

插件通过网页可见的主题卡片选中它，并从地址读取对应编号；之后该选择保存在本机。以后只说“做当前主题一篇”即可。也可以在首次调用 `{"action":"subjects"}` 单独查看主题。

> 不同学号登录后能看到的主题或篇目可能不同；主题必须以**登录后网页实际显示的列表**为准。只指定 `subjectId` 时，只有它等于已保存主题才会复用保存的名称；否则必须同时提供 `subjectName`。正常使用只提供页面显示的完整名称即可。

### 2. 登录自己的账号

首次使用、登录失效或换账号时，工具可能返回 `login_required`。让助手调用：

```json
{ "action": "login" }
```

插件会打开一个独立的可见 Edge/Chrome 窗口。**账号、密码、短信验证码只由使用者本人在这个窗口输入**，不要发到聊天里。登录后告诉助手“登录好了，继续”，插件会复用该窗口里的会话。

插件自带的是新的独立浏览器配置，不会读取你平时用的 Edge/Chrome 配置，也不会复制浏览器已有登录状态；因此第一次通常需要登录一次。登录会话只用于当前这份 `dataDir`，换系统账户或换 `dataDir` 后需分别登录。

### 3. 开始一篇

可以这样说：

> 用“慧学外语阅读练习助手”，完成当前主题下 1 篇未完成篇目。

助手的工作流是：`list` → `open` → 读原文和题目 → `answer` → `submit`。每一篇 `submit` 都按页面要求等待计时，可能耗时两三分钟。

## 工具参考

DSH 中实际暴露的工具名是 `elang_reading`，通过 `action` 选择操作。

| `action` | 用途 | 主要参数 |
| --- | --- | --- |
| `subjects` | 只读列出当前账号可见的阅读主题与资源数 | 可选 `discard` |
| `list` | 选择/切换主题并读取当前主题的篇目与状态 | `subjectName`；或 `subjectId` + `subjectName`；可不传以使用已保存主题；只传 `subjectId` 只可重申已保存主题 |
| `open` | 打开当前主题中第一篇未完成篇目，或按 `title` / `index` 指定 | 可选 `title`、`index`、`retake`、`discard` |
| `answer` | 将答案写入页面并回读确认，不提交 | `answers`，如 `{"1":"A","2":"B","6-1":"F"}` |
| `prepare` | 滚动原文和题目、检查提示、计时与按钮状态；用于诊断 | 无 |
| `submit` | 检查是否漏题，解锁并等计时，点击提交和确定，核验结果 | 可选 `wait`（默认 `true`） |
| `status` | 不改页面，查看当前状态或上一次结果 | 无 |
| `captcha` | 提交主题/篇目时若出现验证码，将读到的字符填入 | `code` |
| `login` | 打开可见的独立浏览器窗口供用户登录 | 无 |

### `open` 返回什么

- `passage`：原文纯文本。
- `title`、`resourceId`、`logId`、`timerSeconds`、`timer`、`total`、`answered`、`unansweredIds`、`hint`。
- `questions`：每题有 `id`、`type`（`true_false` / `choice` / `fill`）、`prompt`、`selected`。
  - 判断题/选择题：`options` 包含 `key`（A、B…）、`label` 和 `text`。
  - 下拉填空题：题目带 `optionBank`，指向顶层的 `fillOptionBanks[下标]`，公共选项组只返回一次。

### 保护行为

| 情况 | 返回的 `status` | 行为 |
| --- | --- | --- |
| 第一次没有主题 | `choose_topic` | 不自行选择，返回 `subjects` 供用户决定 |
| 阅读页已经有选择但未提交，此时调用 `list` / `open` / `subjects` | `unsaved_answers` | 留在当前页，不静默丢弃；只有明确同意放弃才传 `discard: true` |
| 阅读页还没作答但未提交，试图离开 | `active_reading` | 同上，先确认再离开 |
| 试图打开列表标记为“已完成”的篇目 | `already_completed` | 默认不重开；用户明确要求重做并传 `retake: true` 才尝试，站点可拒绝 |
| 答案里有不存在的题号、无法匹配的选项，或 `answers` 为空 | `invalid_answers` | 不写入任何答案，返回 `errors` |
| `prepare` 发现还有题目未滚动到底 | `not_ready` | 不提交，返回 `hint` 与滚动进度 |
| 计时读不到或不足 2:00 | `timer_unreadable` / `waiting_for_timer` | 不算就绪；`submit` 默认会等到满 2:00 |
| 点击“确定”后仍未识别到结果页 | `submission_unverified` | 不重复点击，先用 `status` 查看 |

`submit` 成功时会返回结构化的 `result`：`title`、`resourceId`、`total`、`correct`、`accuracy`、`submittedAt`、`scoreText`、`url`；`listing` 里包含当前主题的 `total`、`completed`、`unfinished`、`nextUnfinished`、`allCompleted`。

## 配置

`cordis.patch.yml` 中默认只开启 `headless: true`，**没有默认主题、账号、路径或令牌**。可在 DSH 的插件配置中设置以下可选项：

| 配置项 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `headless` | boolean | `true` | 日常是否无头运行。`login` 需要用户输入时会临时使用可见窗口 |
| `dataDir` | string | 操作系统用户数据目录 | 独立浏览器配置、`state.json`、验证码截图的根目录 |
| `browserPath` | string | 自动查找 | Edge/Chrome 可执行文件的完整路径；找不到浏览器时设置 |
| `defaultSubjectId` | string 或 number | 未设置 | 可选的预设主题编号，仅在明确要固定主题时使用；需与 `defaultSubjectName` 同时设置 |
| `defaultSubjectName` | string | 未设置 | 同上，完整主题名 |

默认数据目录：

| 系统 | 路径 |
| --- | --- |
| Windows | `%LOCALAPPDATA%\dsh-elang-reading` |
| macOS | `~/Library/Application Support/dsh-elang-reading` |
| Linux | `${XDG_DATA_HOME:-~/.local/share}/dsh-elang-reading` |

也支持环境变量 `DSH_ELANG_DATA_DIR` 和 `DSH_ELANG_BROWSER`。优先级为：插件配置 > 环境变量 > 默认值。

### 同一台电脑有多个使用者？

最稳妥的是每人使用自己的系统账户。若多人共用一个系统账户，请为每个人设置不同的 `dataDir`（或不同的 `DSH_ELANG_DATA_DIR`）。否则他们默认会共用同一份 `%LOCALAPPDATA%\dsh-elang-reading\profile`，后登录的人会覆盖前一人的网站会话。不要把同一个 `profile` 目录复制给别人使用。

## 隐私与仓库卫生

以下内容位于 `dataDir`，**不属于源码，不要上传 GitHub**；[`.gitignore`](.gitignore) 已排除它们：

- `profile/`：Playwright 持久化的 Edge/Chrome 配置，包含该网站的登录 Cookie、本地存储、缓存。它只保存在本机并由操作系统账户权限保护；插件源码不会把其中的值写入回复、日志或工作区文件。
- `state.json`：仅保存已选主题、最近一次公开结果的结构化摘要（标题、编号、题数、答对数、正确率、日期、URL）和更新时间，不包含账号名、答案、Cookie 或 token。
- `captcha.png`：仅在出现验证码时生成的当前页面截图，可能包含账号昵称等页面信息。助手读取它来识别验证码；不需要时应关闭会话或清除数据目录。
- `tmp/`：Playwright 启动浏览器时的临时文件。

插件的回复不会返回账号昵称或整页结果摘录。不要把自己的 `dataDir`、截图或带 Cookie 的请求日志放到公开 Issue；报告问题请先阅读 [SECURITY.md](SECURITY.md)。许可证与第三方组件声明见 [LICENSE](LICENSE) 和 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## 验证范围与限制

已实际验证：

- 私有原型在 Windows + DSH Desktop `0.3.0-rc.4` 中实际加载为 Host 工具与运行时技能，并通过独立无头 Edge 完成了多篇「书海遨游」练习、核验到结果页。公开版沿用同一 DSH 注册结构，发布前通过模拟注册上下文检查了工具、技能、参数与 schema；**公开目录本身未在桌面 profile 中用 Add plugin 再安装一遍**，安装说明按 DSH 本地 bundle 规范编写。
- 2026-12-20 的公开版发布前检查：使用已登录测试配置**只读**验证了主题发现、按名称/唯一片段选择主题、主题记忆与切换、篇目列表读取（例如选择“商业与经济”显示 16 个资源包）；又用全新的空白浏览器配置确认会返回 `login_required`，且 `login` 能打开独立可见 Edge 到浙大统一身份认证输入页。没有输入任何凭据，也没有为发布测试提交任何新成绩。
- `test/` 中的无浏览器回归用例、JavaScript 语法检查与清单/仓库卫生检查。

实现但**尚未在真实失效场景完整验证**：

- 用户通过可见窗口实际完成登录并回到后续工具调用的完整流程：已验证窗口能打开并到认证页，但没有代替用户输入账号或短信验证码；首次真实登录时请按 `login_required` 提示操作。
- `captcha` 识别后的解锁：分支代码存在，测试中没有遇到真实验证码阻断，需要首次遇到时留意状态返回；连续两次无法识别请改由用户手动处理。
- macOS 与 Linux：浏览器路径、数据目录和命令回滚已考虑，但没有在这些系统实跑。
- 其他题型：当前解析覆盖实际观察到的判断题、单选题与下拉词义填空；听力、口语、写作、拖拽或其他交互不在范围内。

慧学外语的页面结构、接口、计时或“已完成”标记可能随时变化。若返回 `unexpected_page`、`not_ready`、`selection_unconfirmed` 或超时，请停下并按 `status` / `prepare` 的提示检查，不要为了提高成功率修改为绕过计时、重复点击提交或伪造结果。

## 开发与测试

无需安装依赖。使用 Node.js 22.8+：

```bash
npm run check
npm test
```

`test/elang.test.mjs` 覆盖选项解析、主题参数解析、主题选择流程、未保存答案保护、准备就绪判定等；`test/plugin.test.mjs` 覆盖 DSH 工具/技能注册以及发布清单、许可证、忽略规则和“无个人默认主题”检查。测试不启动真实浏览器、不登录也不访问站点。

## 许可证

本项目代码以 [MIT License](LICENSE) 发布。随仓库分发的 `vendor/playwright-core` 为 Microsoft Corporation 的 [Playwright](https://github.com/microsoft/playwright) `playwright-core` `1.62.1`，采用 Apache License 2.0；原许可证和第三方声明原样保留，详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。本仓库不分发任何浏览器二进制或网站内容。

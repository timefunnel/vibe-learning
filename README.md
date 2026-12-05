# Vibe Learning

想学什么，写一句话。AI 回答你的时候，会一边讲一边把背后的道理画成一张图：有哪几样东西、它们怎么连、背后是哪条规律。看懂了图，你就能自己往下推。

它在你自己的 Mac 上运行，支持 Codex 和 dsh 的 DeepSeek 通道。

![首页：写一句想学的](docs/images/home.png)

![一步步翻的图：每页出一个变化，讲它的话就画在旁边](docs/images/step.png)

![翻到最后，整张图连起来](docs/images/answer.png)

## 能做什么

- **每个回答一张 AI 自己画的图**。图上写真名字（术语），每个跟一句大白话。讲的是有先后的事，图会一页一页翻：每页出一个变化，讲它的那句话就画在旁边，像老师在白板上边讲边画。
- **哪段没看懂，选中它接着问**。问答挂在旁边的备注里，备注还能展开成一整页，里面再选中再问。
- **记着你一路是怎么问下来的**。左边的目录、顶上的地图，重点的页可以标颜色。
- **复述**：想看看自己是不是真懂了，用自己的话讲一遍。AI 把你讲的画出来，和正确的对比，改掉想错的地方。改好的图可以收进首页的「思维模型」。
- **都在你自己的电脑上**：学习记录存在本机，提问用的是你自己的 Codex 登录和额度。

## 安装（本地 Codex 适配版）

需要 Mac、Node 18 以上，以及已登录的 Codex CLI，或已配置 DeepSeek 的 DeepSeek Harness。本版默认使用 `codex app-server`；DeepSeek 通道使用 Harness 自带的原生 LLM 和凭据服务。

把此适配版放在 `~/.codex/skills/vibe-learning/` 后，在终端运行：

```bash
bash ~/.codex/skills/vibe-learning/install.sh
```

安装脚本检查 Codex 登录、创建应用图标和桌面快捷方式，然后打开首页。也可以直接运行 `node ~/.codex/skills/vibe-learning/serve.mjs`。在 Codex 里说「打开 Vibe Learning」会使用该技能打开应用。

此脚本只安装本地 Codex 适配源码。上游仓库的安装命令仍是 Claude 版，不能用它覆盖此版本。

## 怎么用

- **打开**：点桌面上的「Vibe Learning」（「应用程序」里也有，可以拖到程序坞），或者在 Codex 里说「打开 Vibe Learning」。
- **学**：在首页写一句想学的东西，按回车。有先后的事，图会分几页，点「下一步」往下翻。
- **追问**：哪一段没看懂，用鼠标选中它，点「问 AI」。
- **复述**：鼠标移到回答上，点右上角的复述图标，用自己的话讲一遍。

## 要知道的

- **选择回答通道**：首页和学习页底部有「回答通道」。默认 Codex，旧项目不自动切换；可选 dsh 中已配置的 DeepSeek 官方账户、官方 API、CommandCode。项目保存通道和模型，失败不会换通道。正在开题或回答时请等结束再切换。
- **用各自的认证和额度**：Codex 沿用已登录的账号和模型，`VIBE_LEARNING_MODEL` 可明确指定 Codex 模型；DeepSeek 复用 dsh 的凭据、原生模型目录和 CommandCode 账户规则，密钥不复制到本应用。
- **学习记录**存在 `~/.vibe-learning/`，只在你的电脑上。
- **AI 能碰什么**：能上网查资料；只读得到每个学习项目自己的文件夹；只能往项目的 `files/` 里存东西；不能运行命令。想让它讲你电脑上的代码、软件，在 Codex 里说「让 Vibe Learning 能读我电脑上的文件」（会先跟你说清楚风险）。
- 目前只支持 Mac，页面和回答都是中文。

## 更新和卸载

- **更新**：在 Codex 里说「更新 Vibe Learning」；合并上游变化时须保留本地 Codex 适配。安装脚本用于重新安装本地版本，学习记录不动。
- **卸载**：在 Codex 里说「卸载 Vibe Learning」。

## Codex 适配

`codex-agent.mjs` 通过 App Server 的 `item/agentMessage/delta` 逐段返回回答。Codex 自身以只读沙箱运行，并关闭命令执行、插件、MCP 和电脑控制；读资料和保存资料通过共用的 `file-tools.mjs` 完成。默认只读当前学习项目和明确列入 `sources` 的资料，保存始终限制在项目的 `files/`。`readAnywhere` 只扩大读取范围，不扩大写入或命令权限。

每次提问使用临时会话，不保存 Codex 会话历史。最终失败、中断、协议错误都明确返回错误，不把部分回答当成功。

## 它是怎么运转的

```
浏览器里的页面  ⇄  serve.mjs（本机的小服务，127.0.0.1:4178）  ⇄  codex app-server（你自己的 Codex）
                         │
                  ~/.vibe-learning/<项目>/：问答、资料
```

页面把问题和这一页的来龙去脉发给本机的小服务，小服务调用你电脑上的 Codex，回答边写边传回页面，页面边收边画。回答的格式和画图的规矩在 `answer-spec.md`，设计为什么是现在这样在 `docs/design.md`，改它之前先读 `AGENTS.md`。

## 协议

[MIT](LICENSE)。页面用到的开源库（marked、DOMPurify、KaTeX）和它们的协议见 [`vendor/`](vendor/README.md)。

## DeepSeek 适配

`deepseek-agent.mjs` 启动 Harness 自带 Electron 的 Node 模式，通过独立管道与 `deepseek-runtime.mjs` 通信。运行进程只加载 dsh 原生凭据、认证、模型适配器和联网服务，不启动完整 coding agent，不开放命令执行。`deepseek-loop.mjs` 保留原生工具调用与 replay 信息，只在明确的最终完成状态返回成功。

默认只读组合现有 desktop profile 的 bundle、profile patch、home patch，使用 dsh 原生配置表达式和验证。支持 `DSH_HOME`、`VIBE_LEARNING_DSH_APP`、`VIBE_LEARNING_DSH_PROFILE`。不修改 dsh 配置，不导出密钥，不将官方账户令牌作为普通 API Key 转发。

搜索沿用 dsh 当前选定的服务；当前加载官方联网服务和 CommandCode 搜索。若 dsh 选择第三方抓取器（如 fs-quality-fetch），网页抓取会明确报未挂载，不自动改用其他抓取器。DeepSeek 文件桥接目前支持文本；图片输入会明确报不支持，SVG 输出正常。

验证：`node --test codex-agent.test.mjs deepseek-agent.test.mjs`。真实问答使用独立临时数据和端口，不动现有学习记录。

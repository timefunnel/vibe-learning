---
name: vibe-learning
description: 打开 Vibe Learning：一个在本机网页里学东西的小程序，问一句，AI 边讲边画一张图讲给你听。用户说「/vibe-learning」「打开 Vibe Learning」「打开学习页」「我想学 X」「用 Vibe Learning 学 X」「Vibe Learning 怎么用」「更新 Vibe Learning」「让 Vibe Learning 能读我电脑上的文件」「Vibe Learning 打不开 / 报错」「卸载 Vibe Learning」时使用。
---

# Vibe Learning

这个 skill 所在的文件夹（一般是 `~/.codex/skills/vibe-learning`）就是整个程序。这是本地 Codex / DeepSeek 适配版：在浏览器里学习，默认通过本机 `codex app-server` 调用 Codex，也可选择 dsh 已配置的 DeepSeek 官方账户、官方 API 或 CommandCode，逐段显示文字和 SVG 图。跟用户说话用中文、用大白话。

下面的命令里，`$VL` 指这个文件夹。

## 打开

```
open -a "Vibe Learning"
```

它会在后台开好本机服务（`http://127.0.0.1:4178`），再在浏览器里打开首页。找不到这个应用，运行 `node "$VL/setup.mjs"` 重新做图标、打开首页（没有 `node` 命令，就用 `~/.vibe-learning/_node/bin/node`）。

打开以后，用一两句话告诉他首页在浏览器里开好了。他是第一次用、或者问怎么用，照下面「怎么用」讲给他。

## 我想学 X

先照「打开」把服务开起来，等 `curl -s --noproxy '*' http://127.0.0.1:4178/__vl` 有回应，再替他开一个项目（`<他的原话>` 照原样放进 JSON）：

```
curl -s --noproxy '*' -X POST -H 'Content-Type: application/json' -H 'Origin: http://127.0.0.1:4178' -d '{"q":"<他的原话>"}' http://127.0.0.1:4178/api/new
```

拿到 `slug` 后运行 `open "http://127.0.0.1:4178/<slug>/?ask=<他的原话，URL 编码>"`，页面会自己开始回答这句话。告诉他回答在浏览器里。

## 怎么用（讲给他听）

- 在首页写一句想学的东西，按回车。AI 一边讲一边画图；有先后的事，图会分几页，点「下一步」往下翻。
- 哪一段没看懂，用鼠标选中它，点「问 AI」，问答会挂在旁边；还能在旁边接着追问，或者点开成一整页。
- 想看看自己懂没懂：鼠标移到回答上，点右上角的复述图标，用自己的话讲一遍，AI 会把他讲的画出来、帮他改对。改好的图能收进首页的「思维模型」。
- 首页「回答通道」默认是 Codex；也可选已配置的 DeepSeek 通道。每个项目记住自己的选择，学习页底部可以手动切换，正在回答或开题时不能切换。旧项目继续使用 Codex。
- Codex 沿用本机登录和模型；DeepSeek 复用 dsh 的原生认证、模型目录和 CommandCode 多账户规则，不复制密钥。官方账户与独立 API Key 是不同通道，仅显示已配置的。失败不会自动换通道。学习记录只存在本机 `~/.vibe-learning/`。

## 更新

`bash "$VL/install.sh"` 只从本地适配源码安装或修复图标，不下载上游原版。上游 `main` 仍使用 Claude，直接覆盖会丢失 Codex 适配。用户请求更新时，先比较上游变化，再保留 Codex、DeepSeek 运行模块、共享 `file-tools.mjs` 和相关调用、安装、权限及页面适配后合并，验证通过再重启。学习记录不动。

## 让它能读电脑上的文件

页面上的 AI 默认只读得到每个学习项目自己的文件夹。他想让它讲自己电脑上的代码、软件、设置时，先用一句话说清：打开以后它能读这台电脑上的所有文件；它也会上网查资料，网页里万一藏着骗 AI 的话，可能被骗去读私人文件。他同意了，在 `~/.vibe-learning/settings.json` 里写 `{"readAnywhere": true}`（文件已经有别的内容就只加这一项），下一次提问起生效。想关掉，删掉这一项。

## 出问题

- **点图标没反应、首页打不开**：运行 `node "$VL/serve.mjs"` 看它说什么；日志在 `~/.vibe-learning/server.log`。端口被占了，告诉他是哪个程序占的。
- **找不到 codex 命令**：检查 Codex CLI 的安装位置，运行 `node "$VL/setup.mjs"` 重新记录路径并制作图标。
- **没有登录**：先运行 `codex login status`，未登录时运行 `codex login`。
- **连不上 Codex**：检查终端中 Codex 是否能使用，查看日志中实际的网络、权限或协议错误。代理写在 `~/.zshrc` 中时，先 `node "$VL/serve.mjs" stop`，再点图标重新读取代理。
- **DeepSeek 不在列表或报错**：先确认 dsh 对应通道可用。默认读取 DeepSeek Harness.app 的 desktop profile；`VIBE_LEARNING_DSH_APP` 可指定应用路径，`VIBE_LEARNING_DSH_PROFILE` 可指定已有 profile，`DSH_HOME` 可指定配置目录。不要启动或重写用户的 desktop profile。DeepSeek 调用不经过 Codex，也不调用完整 dsh coding agent。
- **DeepSeek 查网页报自定义抓取器缺失**：当前桥接加载 dsh 官方联网服务和 CommandCode 搜索；未挂载的第三方网页抓取插件会明确报错，不能暗中改成其他服务。
- **用量到上限**：等额度恢复再问。

## 卸载

先 `node "$VL/serve.mjs" stop`，再删掉「应用程序」里的 `Vibe Learning.app`、桌面上的「Vibe Learning」快捷方式和 `$VL` 这个文件夹。学习记录在 `~/.vibe-learning/`，要不要删问他。

## 改它

先读 `$VL/AGENTS.md`。Codex 协议在 `codex-agent.mjs`，DeepSeek 的进程桥接、原生认证和工具循环分别在 `deepseek-agent.mjs`、`deepseek-runtime.mjs`、`deepseek-loop.mjs`；共同的文件权限在 `file-tools.mjs`，业务、HTTP 和数据存储在 `serve.mjs`。保留真实错误，不把中断后的部分输出当成功。测试真实问答要使用临时数据目录和独立端口，测完清理，不改用户的学习记录。

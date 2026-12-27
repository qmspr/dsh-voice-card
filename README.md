# 声鉴卡 · dsh-voice-card

一个给 DeepSeek Harness（DSH）用的声鉴卡插件：在输入框右侧点一下声波图标，录一段约 20 秒的说话声，就得到一张声鉴卡。

| 能力 | 说明 |
| --- | --- |
| 主音色 | 萝莉 / 少萝 / 少女 / 少御 / 御姐 / 御妈 / 大妈，正太 / 少年 / 青年 / 青叔 / 大叔 |
| 辅音色 | 明亮音、气声、磕音、烟酒嗓、幼齿音、鼻音、气泡音、温暖音，取最显著 3 个 |
| 六维雷达 | 甜、亮、厚、气、净、稳 |
| 等级 | S / SS / SSS |
| 最佳 CP | 按声线互补推荐的搭档音色 |
| 模型听觉 | 可选：让实时听觉模型返回音色、质感、节奏、情绪与建议 |

默认「本地分析」：录音只在浏览器内存里，分析完即丢，不上传、不落盘。想要大模型点评，可在设置里切到「模型听觉」，自己配置供应商、听觉模型与密钥。

![icon](icon.svg)

## 安装

收录后可在 DSH 插件市场里搜索「声鉴卡」一键安装。

也可以命令行安装：

```bash
dsh plugin add dsh-voice-card
```

插件 host 侧不塞任何依赖到目标 profile，装完重启 DSH 即可。需要支持 Web 端的 DSH 版本；设置项在 DSH 设置的「声鉴卡 · 分析方式」。

## 使用

1. 在对话输入框右侧找到五条竖线的声波图标，点开。
2. 点「开始录音」，允许麦克风，按平时说话的样子说 15–30 秒（最长 60 秒，自动停）。
3. 稍等片刻，看到主音色、辅音色、六维雷达、等级与最佳 CP。
4. 也可以点「选音频文件」，用一段已有录音。

### 模型听觉（可选）

打开 DSH 设置 →「声鉴卡 · 分析方式」，选「模型听觉」：

- **模型供应商**：从内置列表里选，或选「自定义接口」。
- **听觉模型**：填一个支持听音的实时模型名称（普通文本模型不支持听音）。
- **API 地址**：HTTPS 基础地址或完整的 WSS 地址；留空使用供应商默认地址。
- **API Key**：填独立密钥；或留空，沿用内置供应商在 DSH 里已保存的密钥或环境变量。

先点「测试连接」，成功后点「保存模型配置」。之后每次分析都会把这段录音（最多前 60 秒）发给你配置的供应商，并把返回的五项点评显示在卡片上；失败会直接报错，不会退回本地结果。

注意：测试连接会建立实时会话或发送 1 秒静音，模型听觉会真的发送你的录音，都可能产生费用。独立密钥以明文保存在本机 `~/.dsh/voice-card/settings.json`（权限 0600）。

## 隐私

- 本地分析：录音只在当前页面内存中，不上传、不落盘；选文件也在本地解码。
- 模型听觉：只发往你自己配置的供应商；服务端只接受本机地址或带密钥的地址，请求带 Origin 时会校验同源。
- 模型配置由本机服务共享；分析方式的选择只存在当前浏览器的本地存储里。

## 开发与构建

无运行时依赖，纯静态浏览器端文件加一个 host 路由模块。

```bash
node dev/build.mjs        # 把 dev/voice-core.mjs 内联进 dev/ui-main.js，生成根目录 client.js（带语法自检）
node dev/test-core.mjs    # 合成音测试 F0 / 分类
node dev/test-client.mjs  # 客户端接线检查
node dev/test-listen.mjs  # 路由输入校验（加 --sample 才做真实模型调用）
```

改界面或核心请改 `dev/` 下的源文件，不要手改根目录 `client.js`。

## 目录结构

```
dsh-voice-card/
├── index.js            # host 半边：/voice-card/settings、/voice-card/listen
├── client.js           # 浏览器端产物（由 dev/build.mjs 生成）
├── cordis.patch.yml    # DSH bundle 入口
├── icon.svg
├── locale/             # zh.json / en.json
├── docs/DETAIL.md      # 详细说明：结果含义、准确度、隐私、实现
├── dev/                # 源文件与测试脚本
└── package.json
```

详细说明见 [docs/DETAIL.md](docs/DETAIL.md)。

## 许可

MIT

## English

**dsh-voice-card** is a DeepSeek Harness plugin that draws a voice card from a short recording: main voice type, secondary timbre traits, a six-axis radar, an S/SS/SSS grade and a best-match companion voice. By default everything is analysed locally in the browser and audio never leaves the machine. Optionally switch to *Model hearing* in DSH settings to send the clip (up to 60 seconds) to a realtime audio model that returns timbre, texture, pace, mood and advice.

Install from the DSH plugin market, or `dsh plugin add dsh-voice-card`. See [docs/DETAIL.md](docs/DETAIL.md) for details.

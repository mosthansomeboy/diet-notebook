# AI 助手接入说明（食小卡 · RAG 对话）

> 接的是 CloudBase **ACP 协议 Agent**（cloudbase-agent 模板），Agent ID `agt-shixiaoka-2gbgbtwqe8e6dd1a`，环境 `cloud1-d0g54bgpf8705f783`。

---

## 一、调用方式：小程序直连 SDK，不需要云函数

官方文档（`/ai/agent-development/integration/miniprogram`）给出的方式是 `wx.cloud.extend.AI.bot.sendMessage`：

```js
const res = await wx.cloud.extend.AI.bot.sendMessage({
  data: {
    botId: 'agt-shixiaoka-2gbgbtwqe8e6dd1a',
    jsonrpc: '2.0',
    id: 1,
    method: 'session/prompt',
    params: { prompt: [{ type: 'text', text: '你好' }] }
  }
})
// 返回 res.eventStream，SSE，逐帧解析 agent_message_chunk
```

也就是说：

- **不用建云函数转发**，云端那个 `ai-chat` 云函数可以删掉（或留着不用）。
- **不用把 API Key 放到前端**，鉴权由云开发 SDK 用当前小程序登录态完成。
- 端点 `https://{envId}.api.tcloudbasegateway.com/v1/aibot/bots/{agentId}/acp` 直接 `curl` 会返回 `401 MISSING_CREDENTIALS`（验证过），那是给服务端带 `Authorization: Bearer <API_KEY>` 用的，前端不要走这条路。

---

## 二、前置条件（必须先满足）

| 项 | 要求 | 当前状态 |
|---|---|---|
| 基础库版本 | **3.15.1 及以上** | `project.config.json` 里 `libVersion` 是 **3.5.5**，不够 |
| 云开发环境 | 已 `wx.cloud.init`（`utils/cloud.js` 的 `initCloud()` 负责） | 已具备 |
| AI 能力 | 环境已开通 AI+ | 已具备（Agent 建在同环境） |

**要做的一步**：微信开发者工具 → 详情 → 本地设置 → 调试基础库，选 **3.15.1 或更高**；真机预览时手机微信也要较新版本。基础库不够时页面会直接提示"基础库版本过低"，不会白屏。

---

## 三、代码落点

| 文件 | 作用 |
|---|---|
| `utils/ai.js` | **会话内核单例**：`BOT_ID`、提示词、本地库 RAG、请求组装、SSE 逐帧解析、80ms 节流、多轮 `sessionId`、错误文案 |
| `components/ai-chat` | **对话面板**：免责条 + 消息流 + 快捷提问 + 输入栏 + 键盘避让（`keyboardAware`），全屏页与抽屉共用 |
| `pages/ai/ai.js` | 仅 `Page({})`，逻辑全在组件与内核中 |
| `pages/ai/ai.wxml` | 只有一个 100vh 容器 + `<ai-chat/>` |
| `app.json` | `pages` 注册 `pages/ai/ai`；`tabBar.custom: true` |
| `custom-tab-bar/` | 底部自定义导航：4 项 + 正中凸起「食小卡」按钮，点击开半屏抽屉（`sheet` + `ai-chat`） |
| `components/sheet` | 抽屉容器；`z-index: 600`，高于 tabBar 500，保证输入框不被底部栏遮挡 |

> 2026-11-12 变更：入口从「我的」页卡片迁到 TabBar 中央，我的页的 `openAi()` 与 `.aientry` 等样式已删除；上一版顶部 `ai-bar` 胶囊方案同日回退并移除。

---

## 四、两个实现细节

### 1. 系统提示词放在代码里

cloudbase-agent 模板的控制台没有可视化提示词/人设配置页（只有「接入 & 调试」和代码下载），所以 `ai.js` 里把规则前置到用户消息：

```
你是「食卡小本」的饮食营养助手。必须遵守以下规则：
1. 只回答饮食、热量、食物营养、膳食搭配、体重管理相关的科普问题。
2. 不诊断疾病、不给用药建议、不解读检查报告；遇到医疗问题一律回复「这类问题建议咨询医生，我不做医疗判断」。
3. 若下面给了「本地食物库参考数据」，必须优先按它作答，数字不得与数据矛盾。
4. 没有依据的问题直接说「这个问题我暂时答不上来」，绝不编造数值。
...
```

想改人设，改 `ai.js` 顶部的 `SYSTEM` 常量即可，比改 `agent.yaml` + CLI 部署轻得多。

### 2. 本地食物库做最小 RAG

用户问题里只要出现本地库中某个食物名，就把该食物每 100g 的热量/碳水/蛋白/脂肪拼成参考数据一起发给模型：

```
【本地食物库参考数据（每 100g 可食部）】
- 米饭：热量 116 kcal，碳水 25.9 g，蛋白 2.6 g，脂肪 0.3 g
```

- 数据来源：`store.getFoodsAll()`（本地 839 条内置库），热量用 `nutri.kcalOf()`
- 匹配规则：`问题.indexOf(食物名) >= 0`，最多取 4 条
- 好处：热量这类硬数字不靠模型记忆，不会胡编；零延迟、零费用
- 局限：只覆盖"问某个食物"，问"三餐怎么搭"这类仍靠模型通识

---

## 五、已验证 / 未验证

已验证（本地静态）：

- `ai-check.js` 36 项通过：页面四件套、事件方法齐全、标签配对、令牌全部已定义、无硬编码密钥、`app.json` 已注册、mine 入口存在
- `build-check.js` 96 / `page-smoke.js` 40 / `comp-check.js` 30 全绿（`build-check` 的「页面总数」断言已从 7 更新为 8）

**未验证**：真实 `wx.cloud.extend.AI.bot.sendMessage` 调用。这需要小程序运行环境，我这边跑不了，必须你在开发者工具或真机上点一次。若基础库不够会直接走"版本过低"提示分支。

---

## 六、下一步

1. **删掉多余的 `ai-chat` 云函数**（直连方案用不到，留着白占配额）。
2. 把调试基础库切到 3.15.1+，在模拟器里问一句「100g 米饭多少热量」，看是否流式出字。
3. 想让它答得更准，再考虑上知识库：把食物成分表整理成 Markdown 传到云开发「知识库」并绑到 Agent，替换掉现在的本地匹配。
4. 入口已在底部 TabBar 正中（自定义栏），无需再找「我的」页；真机重点验键盘弹起时输入框是否贴在键盘上方。

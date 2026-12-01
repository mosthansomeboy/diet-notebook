# 免费 API 核实（V4）

> 2026-11-14 · 只记录「官方页面写了什么」，不记录我记忆里的价格。额度与模型名变动频繁，**上线前以控制台实际可用列表为准**。

## 1 结论

| 用途 | 选型 | 官方口径 | 证据 |
|---|---|---|---|
| 生成（chat） | 智谱 `GLM-4.5-Flash` | 模型页写「完全免费开放使用」，128K 上下文；价格页 FAQ 另称 `GLM-4.7-Flash`（200K）输入/输出/缓存均免费 | https://docs.bigmodel.cn/cn/guide/models/free/glm-4.5-flash · https://bigmodel.cn/pricing |
| 向量化（embedding） | 硅基流动 `BAAI/bge-m3` | 价格页标「免费」；官方描述支持稠密/多向量/稀疏检索、100+ 语言、最长 8192 token | https://siliconflow.cn/pricing · https://cloud.siliconflow.cn/models |
| 可选精排 | 硅基流动 `BAAI/bge-reranker-v2-m3` | 同样标「免费」 | 同上 |

两家的**两处口径不一致**必须自己确认，别当结论用：

- 智谱价格页 FAQ 说的是 `GLM-4.7-Flash`，模型页说的是 `GLM-4.5-Flash`——哪个在控制台可选，以你账号里看到的为准。
- 「免费」通常指**单价为 0**，不等于**无限调用**；免费档一般另有 QPS/并发/日调用上限，我在页面里没有拿到明确数字（**待验证**）。

## 2 对方案的影响

1. **模型名不硬编码**：`LLM_MODEL`、`EMBED_MODEL` 走环境变量，默认值写在代码里但不参与逻辑判断。免费模型随时可能改名/下架，硬编码等于把一次下架变成一次发版。
2. **两家都是 OpenAI 兼容协议** → 云函数里只写一套 `chat/completions` 与 `embeddings` 客户端，换供应商只改 baseURL 和 key。
3. **128K 上下文对 topK=4 是过剩的**：真正的成本在延迟不在长度。所以 `topK` 维持 4，不因为上下文大就往里塞 20 块。
4. **免费档的 QPS 限制才是真约束**：单用户问答场景压力小，但 `retrieve` 若加了「LLM 改写」会翻倍调用次数——这也是 §8 里改写必须 800ms 硬超时、且只在必要时触发的原因。

## 3 还没验证的三件事（都要你或我在控制台侧确认）

- 免费档是否有**每日调用上限 / QPS 上限**，数字是多少。
- 智谱免费模型**是否支持流式**（v1 用一次性返回，不阻塞；但真流式开关要实现时必须确认）。
- 硅基流动 `bge-m3` 返回维度是否 1024（方案里若上 pgvector，建表维度要对齐）。

## 4 凭证管理

```
云函数环境变量：
  LLM_BASE_URL   https://open.bigmodel.cn/api/paas/v4
  LLM_API_KEY    <占位，不入库、不进前端>
  LLM_MODEL      GLM-4.5-Flash
  EMBED_BASE_URL https://api.siliconflow.cn/v1
  EMBED_API_KEY  <占位>
  EMBED_MODEL    BAAI/bge-m3
  AI_DAILY_QUOTA 50
```

小程序侧**不出现任何 key**；`utils/ai.js` 只调 `callFunction`。

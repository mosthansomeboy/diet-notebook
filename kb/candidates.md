# 语料候选清单（待审批）

> 2026-11-14 · 每条都给了 license 判定结论与证据来源；「待确认」= 我没有拿到可引用的条款原文，不许当已确认用。
> 审批通过前不要往 `kb/docs` 放任何文件。

## 0 三条结论先说

1. **数值层不碰《中国食物成分表》**——按你的判定执行，我也没找到任何允许再分发的授权声明。数值层基线用自有 839 条 + USDA FDC（CC0）。
2. **「从 GitHub 下载中文营养语料」这条路基本不成立**：中文权威文本是「非商业性使用」或「版权归学会、仅限公益传播」，社区仓库又多数是无 LICENSE 的爬虫产物。文本层只能**自写原创摘要 + 标注出处**，不能把原文切块落库。
3. **`npm` / GitHub 仓库的 LICENSE 只覆盖代码，不覆盖它下载的数据**。这是最容易踩的坑：一个 MIT 的 `food-composition` 包，数据源可能仍归某机构所有。

## 1 数值层（可落 Postgres 表，走精确查询）

| # | 来源 | 地址 | License 判定 | 口径 | 建议用途 |
|---|---|---|---|---|---|
| D1 | 自有内置库 839 条 | 本项目 `utils/store.js` / `footdb.js` | 自建，无第三方权利 | 每 100g，kcal | **基线**，先跑通全链路 |
| D2 | USDA FoodData Central | https://fdc.nal.usda.gov/api-guide/ · /download-datasets/ | **已确认 CC0 1.0 / 公有领域**（官方原文：data are in the public domain and they are not copyrighted … published under CC0 1.0） | 每 100g 与「每份」混排，需按 `Foundation`/`Survey` 优先、`Branded` 慎用 | 通用条目补充，尤其英文食物 |
| D3 | Open Food Facts | https://cn.openfoodfacts.org/data | **已确认 ODbL（库）+ DbCL（内容）+ CC-BY-SA（图片）** | 众包，口径不齐、缺可食部 | 只做长尾补充；share-alike 有传染性，商用前重评 |
| D4 | 《中国食物成分表》标准版（北大医学出版社） | — | **不可用**（无再分发授权） | — | 排除 |
| D5 | 各类 `food-composition` npm/GitHub 包 | 例：`@ifct2017/compositions`（MIT，印度 IFCT 2017 数据） | 代码 MIT，**数据权利未随代码转让** → 若要用须逐库确认数据源条款 | 印度食物 | 默认不用 |

**落地口径（重要）**：数值层不追求「全表覆盖」，按「实际记录过的食物」反推补充清单——从 `diet_days.items` 统计高频食物 top 100，只补这些的权威数值。全表导入既不必要，也会把口径噪音一起带进来。

## 2 文本层（进 BM25 索引，必须原创改写）

| # | 来源 | 地址 | License 判定 | 能否落库 | 建议用途 |
|---|---|---|---|---|---|
| T1 | WHO 出版物 | https://www.who.int/zh/about/policies/publishing/open-access | **已确认 CC BY-NC-SA 3.0 IGO**（非商业可复制/改编，须署名、同协议） | **不落库**：只引结论、不搬表达（事实不受版权保护，NC 约束的是「使用与复制」） | 文本层来源之一，表达全部自写 |
| T2 | 中国营养学会 科普工具包 | https://www.cnsoc.org/notice/852100200.html | **已确认**「版权归中国营养学会所有…仅限用于公益活动传播使用，禁止用于任何商业用途」 | **不可直接落库** | 只取「八准则」「膳食宝塔」等**事实性条目**自写解释 |
| T3 | 中国营养学会 会员/官网内容 | https://member.cnsoc.org/members/reg.html | **已确认**网站文字/图片/数据权利归学会 | 不可 | 同上，仅引用结论 |
| T4 | 《中国居民膳食指南（2022）》图书 | 人民卫生出版社 | **有版权，不可再分发** | 不可 | 只用公开的事实（如每日盐 <5g、宝塔分层克数）自写 |
| T5 | Dietary Guidelines for Americans（USDA/HHS） | dietaryguidelines.gov | **待确认**（美国联邦政府作品通常为公有领域，但我没拿到该页条款原文） | 待确认后可用 | 英文权威补充，需翻译改写 |
| T6 | ISSN / ACSM 运动营养立场声明 | 期刊站 | **不可**（期刊版权，全文不可再分发） | 不可 | 仅取结论自写，注明期刊出处 |
| T7 | GitHub 上的中文营养/健身科普仓库 | — | 多数**无 LICENSE 或明确「仅供学习交流」** | 不可（「仅供学习交流」= 不授权） | 默认排除 |

**改写纪律**：自写摘要必须做到「只搬事实，不搬表达」——数字与结论可以有，句式和段落结构必须自己写，并在 front-matter 标 `source` 原始链接 + `license` 实际条款。

## 3 「GitHub 下载」还能怎么用

能用的只剩两种，且都不是「下载中文语料」：

1. **拿代码不拿数据**：USDA FDC 的导出/清洗脚本（MIT/Apache 常见），产出物受 CC0 约束，安全。
2. **CC0/CC-BY 数据集**：极少，且基本是英文；中文侧没有对等产物。

检索式（找到后按第 4 节流程核验，不许直接 clone 进 `kb/docs`）：

```
site:github.com "food composition" license:cc0
site:github.com 营养成分表 数据集 中文
site:github.com nutrition dataset "CC BY"
```

## 4 每个候选的核验流程（五步，缺一不可）

1. 找到 license 文件或页面条款原文，复制进候选表（不能只写「看起来是开源的」）。
2. 区分**代码许可**与**数据许可**；数据许可未明示 → 视为不可用。
3. 查口径：kcal vs kJ、每 100g vs 每份、生重 vs 熟重、可食部是否扣除。
4. 查更新年份与来源机构（决定 `effective_from` 与冲突裁决顺序）。
5. 决定归层：数值层（Postgres）/ 文本层（改写后进 `kb/docs`）/ 不用。

## 5 落地顺序（等审批）

1. 你批 D1+D2 → 我写 `tools/fdc-import.js`（CSV → 插入 Postgres，含口径清洗与去重）。
2. 你批 T1/T2/T3 的「事实可用、表达自写」口径 → 我写第一批 `kb/docs/*.md`（8–12 篇，覆盖 16 个 tag 中的高频 8 个）。
3. 跑 `node tools/build-kb.js` 首次生成索引，回填 `kb/eval/cases.json` 的 `chunkIds`。
4. 跑 B1/N 对照，反推 `ratio` 与 `minCov`。

## 6 已拍板的决定（2026-11-14）

1. **文本层全线自写**，形态为「结构化事实卡」（claim + figure + caveat + references），不是散文。表达自己写，只搬结论与数字。
2. **WHO 的 NC 不接**：不复制段落、不切块落库，只在事实卡的 `references` 里标来源名。NC 约束「使用与复制」，不约束「事实本身」，因此没有未来下线的负债。
3. **Open Food Facts 不进 v1**：ODbL 的 share-alike 会传染到我们自己的索引（索引即衍生库）；数值层用 839 条本地库 + USDA FDC（CC0）子集。
4. 数值层**不追求全表**：按 `diet_days.items` 统计的高频食物 top 100 定向补齐。

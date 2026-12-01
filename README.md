# 食卡日记 · 饮食记录微信小程序

记录每日三餐摄入、体重与营养目标的微信原生小程序。内置食物库、营养计算内核，后端使用微信云开发（云函数 + 云数据库），支持多端同步与 AI 营养助手。

## 技术栈

| 层 | 实现 |
| --- | --- |
| 前端 | 微信原生 WXML / WXSS / JS，无第三方 UI 组件库 |
| 后端 | 微信云开发：4 个云函数（`login` / `data` / `ai` / `ocrNutri`） |
| 设计 | CSS 变量设计令牌，暖橙主色 `#E68A5E`，iOS 风格，全面屏安全区适配 |
| 数据 | 本地缓存 + 云函数增量/全量同步，串行写队列防并发覆盖 |

## 功能

- **今日总览**：日期切换、摄入/目标/体重、四餐次条目，左滑删除、点克重改份量、点食物名看成分表
- **添加食物**：搜索 / 分类 / 常用列表，输入克重实时换算营养
- **食物库**：839 条内置食物，支持自建、编辑、软删除
- **记录日历**：摄入与体重日历视图
- **AI 助手**：云函数接入大模型，支持按知识库问答
- **OCR 营养识别**：拍摄营养成分表自动识别（`ocrNutri` 云函数）

## 目录结构

```
├─ app.js / app.json / app.wxss     入口、路由、设计令牌
├─ pages/                           9 个页面：index / login / picker / ai / foods
│                                   / foodedit / calendar / mine / settings
├─ subpackages/export/              导出分包
├─ components/
│  ├─ fab/                          可拖动悬浮球（纯 touch 实现，贴边记忆）
│  ├─ swipe-cell/                   左滑删除（方向锁、同屏单开、快滑判定）
│  └─ numedit/                      数字编辑弹层
├─ custom-tab-bar/                  自定义 tabBar
├─ utils/
│  ├─ store.js                      数据源 + 云同步编排 + 写队列
│  ├─ nutri.js                      营养计算内核（每 100g 换算、千焦/千卡容错）
│  ├─ footdb.js                     内置食材种子
│  ├─ cloud.js                      云函数封装
│  └─ kb.js / date.js / fuzzy.js    键盘高度、日期工具、模糊匹配
├─ cloudfunctions/                  云函数：login / data / ai / ocrNutri
├─ kb/                              知识库：词典、标签、候选集
├─ docs/                            开发文档与数据库迁移脚本
└─ tools/                           辅助脚本
```

## 运行方式

1. 微信开发者工具导入项目根目录
2. 填入自己的小程序 AppID（`project.config.json` 中的 `appid` 需替换）
3. 云开发控制台创建环境，开通云数据库与云函数，部署 `cloudfunctions/` 下 4 个函数
4. 执行 `docs/migrations/` 下 SQL 初始化集合结构

## 文档

`docs/` 下保留了完整开发过程文档，是本项目的主要设计沉淀：

| 文档 | 内容 |
| --- | --- |
| `RAG检索层方案.md` | 检索增强方案设计（约 49 KB） |
| `AI助手接入说明.md` / `AI助手提示词.md` | 大模型接入与提示词设计 |
| `设计规范.md` | 视觉与交互规范 |
| `食物数据来源.md` | 839 条食物库的数据来源与口径 |
| `开发上下文.md` | 架构、页面、组件、决策记录 |
| `连通性验证清单.md` | 云开发联调检查项 |
| `migrations/*.sql` | 数据库结构与配额表 |

## 说明

- 仓库中 `project.config.json` 的 AppID 已保留原始值，使用前请替换为自己的
- `project.private.config.json` 与本地构建产物已加入 `.gitignore`

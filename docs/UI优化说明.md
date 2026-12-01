# UI 增量优化说明 · 食卡日记

工程根：`C:\Users\书衣\Desktop\.workbuddy\tmp\selfmgmt\diet-mp\`
设计稿：`C:\Users\书衣\Desktop\.workbuddy\tmp\selfmgmt\diet-mp\ui-proto\食卡日记-UI设计稿.html`
回退点：`tmp\diet-mp-before-ui\`（175 个文件）—— 快照已于 2026-11-09 随工作区清理删除，本节仅作历史记录
校验脚本：`tmp\ui-verify.js` —— 已随工作区清理删除

---

## 一、结论

11 个文件，全部是样式与配置：9 个 wxss、1 个 `app.json`、1 个 `login.wxml`（只多一个状态类名）。
业务 JS 零改动（24 个文件哈希一致）、依赖零新增（`package.json` / `package-lock.json` 未变）、页面结构零改动。

---

## 二、四个 skill 的调用情况

| skill | 路径 | 是否调用 | 处理 |
|---|---|---|---|
| `mobile-app-ui-design` | `C:\Users\书衣\.workbuddy\skills\mobile-app-ui-design\SKILL.md` | 已调用 | 采用 8 点网格、44×44pt 点按区、四态设计、阴影带背景色相、强调数值而非标签；弃用 Tailwind / Lucide / Recharts / backdrop-blur 的实现要求 |
| `impeccable` | `C:\Users\书衣\.workbuddy\skills\impeccable\SKILL.md` | 已调用 | 采用 Operate 模式（工具界面以扫描性、一致性优先）与「精修保留既有身份」；未运行 `scripts/impeccable context`（首次运行会下载独立二进制，工程内无 PRODUCT.md / DESIGN.md），按其失败分支直接读现有代码 |
| `design-taste-frontend` | `C:\Users\书衣\.workbuddy\skills\design-taste-frontend\SKILL.md` | 未调用 | 要求 Node 22 + Chrome 跑 `draw.mjs` / `lint.mjs` / `inspect.mjs` 并新建页面，与「不改结构、不引依赖」冲突 |
| `browser-skill` | `C:\Users\书衣\.workbuddy\skills\browser-skill\SKILL.md` | 未调用 | 需要 bsk CLI + 浏览器扩展做网页回归，本任务无网页目标 |

两处 skill 与现有代码冲突，按「以现有代码为准」处理：

1. **字号与字重档位**：skill 要求「最多 4 个字号、2 个字重」，现有体系是 8 档字号 + 4 个字重（300/400/500/600）。这是数据密集界面的既有层级，压到 4 档会让「标签 / 数值 / 辅助」三层塌成两层，保留原体系。
2. **按钮外发光**：skill 要求主按钮带主色发光，设计稿与现有代码已明确「去掉橙色外发光、改轻薄阴影」（`index.wxss` 的 hero 注释），故不做常态发光，只在按压时减影。

---

## 三、设计令牌对照

| 令牌 | 改前 | 改后 | 说明 |
|---|---|---|---|
| `--r-card` | 40rpx | **48rpx** | 对齐稿子的 24px；影响 11 处卡片/弹层 |
| `--r-sm` | 无 | **24rpx** | 新增；小尺寸块专用（餐次图标、四宫格、抽屉内嵌卡） |
| `--c-primary-line` | 无 | **rgba(230,138,94,.28)** | 新增；主色浅描边，给「＋添加」虚线用 |
| `--sh-card` | 单层 `0 8rpx 32rpx .07` | **双层** `0 20rpx 60rpx .07, 0 4rpx 16rpx .04` | 远投一层 + 贴边一层，浅底上卡片边缘更清楚 |
| `--sh-press` | 无 | **0 2rpx 6rpx rgba(43,33,24,.05)** | 新增；按钮按压时减影 |

**没有搬稿子里的 `--sh-float`、`--ok-weak`、`--fs-num`**：前两个在稿子里只出现在 `:root` 定义行、全文零引用，搬进来就是死变量；`--fs-num` 是 64px=128rpx，套到首页热量数字会破坏现有字阶。

`app.json` 的 `backgroundColor` 由 `#F7F7F5` 改为 `#F7F5F2`，与页面底色一致（下拉回弹时不再闪一块偏冷的白）。

---

## 四、按钮状态矩阵

小程序没有鼠标悬停（`:hover`）和键盘焦点（`:focus`）语义，也没有属性选择器（`[disabled]` 不生效），因此四态落成下表：

| 状态 | 触发方式 | 视觉 |
|---|---|---|
| 默认 | — | 主色填充 / 浅底次要，无描边，字重 600 |
| 按压（合并 hover + active） | `<button>` 由组件自动加 `.button-hover`；`<view class="btn">` 走 `:active` | `scale(.97)` + 透明度 `.88` + 减影，150ms |
| 禁用 | `.is-disabled` 类（WXSS 无法用 `[disabled]`） | 透明度 `.42`，`pointer-events: none`，无阴影 |
| 加载 | `.is-loading` 类 | `::before` 画 26rpx 圆环，800ms 匀速旋转，`pointer-events: none` |

过渡只作用于 `transform / opacity / box-shadow`，150ms，不碰 `height / padding`，避免重排。

**当前唯一接线**：`pages/login/login.wxml` 的「进入」按钮使用页面已有的 `checking` 状态：

```html
<button class="btn btn-main btn-block lg-enter {{checking ? 'is-loading is-disabled' : ''}}" bindtap="enter">
```

其余按钮没有禁用/加载路径，类名已预置，不写死绑定。

---

## 五、逐文件改动

### 1. `app.wxss`
| 改动点 | 旧 → 新 | 目的 |
|---|---|---|
| 令牌块 | 见第三节 | 圆角、阴影、描边令牌统一 |
| `.card` | 内距 `32` → `32 40`；外边距 `0 24 24` → `0 32 24` | 页边距 24→32rpx、卡内横向 32→40rpx，对齐稿子的 16px / 20px；纵向不动，页面不变高 |
| `.btn` | 字号 `30/500` → `32/600`；过渡加 transform / box-shadow | 按钮文字更立得住，按压有位移反馈 |
| `.btn:active, .btn.button-hover` | 新增 | 统一按压态，按钮与 view 按钮同一套反馈 |
| `.is-disabled` / `.is-loading` | 新增 | 补全禁用与加载态 |
| 点击反馈白名单 | 追加 `.datebox` `.wnum` `.fname` `.mtext` `.day` `.nickname` `.exdel` `.exadd` | 这 8 个可点元素原本完全没有反馈；只加类名，不写 `view:active`（沿用文件里的既有约定） |

### 2. `pages/index/index.wxss`
| 改动点 | 旧 → 新 | 目的 |
|---|---|---|
| `.hero` | 内距 `32` → `32 40`；横向外边距 `24` → `32`；阴影补第二层 | 与餐次卡同轴、同影法 |
| `.meal` | 内距 `32 32 24` → `32 40 24`；横向外边距 `24` → `32` | 同上 |
| `.micon` | `border-radius: 50%` → `var(--r-sm)` | 稿子的餐次图标是圆角方，圆形色块在 64rpx 上偏「头像感」 |
| `.msum .pill.hl` | `22/500` → `24/600` | 餐次热量是这一行的结果，不该比餐次名弱 |
| `.sum-rv` | `22/300 + --c-text-3` → `22/500 + --c-text-2` | 右侧「已摄入/目标」比左侧标签还淡，层级倒了 |
| `.tipbar` | 底部 `32rpx` → `48rpx` | 与其它页底部留白一致 |

### 3. `pages/foods/foods.wxss`、`pages/picker/picker.wxss`
| 改动点 | 旧 → 新 | 目的 |
|---|---|---|
| `.topbar` | 横向 `24rpx` → `40rpx` | 搜索框与卡片边对齐 |
| `.calc-card`（picker） | `var(--r-card)` → `var(--r-sm)` | 抽屉（48rpx）里再套 48 会过圆，嵌套块守「外圆角 − 内距」 |
| `.sheet.gram-sheet`（picker） | `32rpx 32rpx 0 0` → `var(--r-card) var(--r-card) 0 0` | 克重抽屉与全站卡片圆角统一 |

### 4. `pages/foodedit/foodedit.wxss`
| 改动点 | 旧 → 新 | 目的 |
|---|---|---|
| 局部 `.card` / `.sec-title` / `.sec-tip` | 删除 | 这三条覆盖了全局：卡片没阴影、下边距 16、内距 24、标题 500。删除后继承全局，一次修好观感不一致 |
| `.fl` | `28/400` → `26/300` | 标签降一档 |
| `.fi` | `30/400` → `32/500` | 数值升一档，形成「标签轻、数值重」 |
| `.exadd` | 虚线 `--c-fill-2` → `--c-primary-line`，文字改 `--c-primary-ink` | 原来的虚线几乎看不见，改主色 28% 才像可点的「＋添加」 |

### 5. `pages/calendar/calendar.wxss`
| 改动点 | 旧 → 新 | 目的 |
|---|---|---|
| `.monthbar` | 横向 `60rpx` → `40rpx` | 历史遗留的过大留白；比卡片 32rpx 多 8rpx，补偿圆形箭头的光学内缩 |
| `.pad` | `40rpx` → `calc(48rpx + env(safe-area-inset-bottom))` | 与其它页统一，并显式处理全面屏安全区 |

`.day` 的 30rpx 圆角保持不变：日格是 100rpx 方块，24rpx 会偏尖，按比例 30rpx 更接近稿子的 12/40。

### 6. `pages/mine/mine.wxss`
| 改动点 | 旧 → 新 | 目的 |
|---|---|---|
| `.gcard` | `var(--r-card)` → `var(--r-sm)` | 四宫格块宽约 137rpx，48rpx 接近胶囊，24rpx 才像卡片 |
| `.plab` / `.pval` | 标签 `28/400` → `26/300 + --c-text-2`；数值 `28/400` → `30/500` | 原来两者同字号同字重，整段没有层级 |
| `.bs-sheet` | `32rpx 32rpx 0 0` → `var(--r-card) var(--r-card) 0 0` | 抽屉圆角统一 |
| `.pad` | `60rpx` → `calc(48rpx + env(safe-area-inset-bottom))` | 统一并补安全区 |

### 7. `pages/login/login.wxss` + `login.wxml`
| 改动点 | 旧 → 新 | 目的 |
|---|---|---|
| `.lg` | 左右 `48rpx` → `40rpx` | 与全站 32rpx 页边距同一节奏，登录页保留略宽 |
| `.lg-field` | 内距 `0 32rpx` → `0 40rpx` | 与卡片横向内距一致 |
| `login.wxml` | 按钮追加 `{{checking ? 'is-loading is-disabled' : ''}}` | 唯一 WXML 改动，接上已有的 `checking` 状态，不动 JS |

### 8. `components/numedit/numedit.wxss`
| 改动点 | 旧 → 新 | 目的 |
|---|---|---|
| `.nm-sheet` | `32rpx 32rpx 0 0` → `var(--r-card, 48rpx) var(--r-card, 48rpx) 0 0` | 数字弹层与页面卡片圆角统一；组件是 `apply-shared`，能继承页面变量，带兜底值 |

---

## 六、视觉层次：只用三招

1. **数值 > 标签**：标签 300/400 + `--c-text-2`，数值 500/600 + `--c-text`。落点：我的页身体资料、成分表表单、首页餐次汇总。
2. **组内 8/12、组间 24/32**：不新增间距档位，只用现有 `--sp-1..7`（都是 4 的倍数）。
3. **卡片靠留白分区**：唯一新增描边是 `.exadd` 的主色虚线，它是「可添加」的功能提示，不是分区线。

没有做：阴影继续加深、渐变增色、字号整体放大。数据密集型工具界面，层级靠字重与透明度已经够。

---

## 七、为什么不做桌面端适配

微信小程序在 PC 微信里是把 750rpx 按窗口宽度等比放大，没有「桌面断点」这一层。加 `@media (min-width: 600px)` 只会在宽窗口两侧留白，手机上没有任何变化；要做真两栏布局就得改 WXML 与 tab 结构，与「最小改动、不改结构」冲突。

因此 PC 端只保证等比放大后不错位，不写媒体查询。

---

## 八、验证结果（脚本实跑）

`tmp/ui-verify.js` 全部通过：

- **令牌**：37 个变量，所有 `var()` 引用都有定义；3 个新令牌都有真实引用（无死变量）
- **按钮**：按压态 `scale(.97)` 同时覆盖 `:active` 与 `.button-hover`；禁用态屏蔽点击；加载态纯 CSS 转圈；过渡 150ms 且只含 transform / opacity / box-shadow
- **平台写法**：全项目 `:root` / `[disabled]` / `:hover` / `:focus` / `@media` / `backdrop-filter` 命中 0
- **只动样式层**：wxml 只有 `login` 1 个文件变动，且差异仅是那个状态类名；24 个业务 JS 哈希一致；`package.json`、`package-lock.json` 未变
- **结构**：原生 button 21 个（含分包）、`view.btn` 6 个，与改动前一致；`app.json` 背景色为 `#F7F5F2`；12 个 wxss 括号配平
- **逐页落点**：16 项选择器/数值断言全部命中

---

## 九、未验证（需要 IDE / 真机）

1. 微信开发者工具编译与真机渲染：本机无法运行 IDE。
2. 双层阴影在真机浅米白底上的观感：如果卡片下缘发灰，把 `--sh-card` 第二层的 `.04` 降到 `.03`。
3. 48rpx 圆角在 3 个降档块（`.micon` / `.calc-card` / `.gcard`）之外的实际观感。
4. 登录页「进入」按钮的加载转圈：`checking` 为真时显示，最长 5 秒。
5. PC 微信宽窗口下只验证等比放大无错位（不做断点）。

---

## 十、回退

覆盖回 `tmp\diet-mp-before-ui\` 即可，11 个文件全部还原（该快照已于 2026-11-09 清理，如需回退请改用版本控制或重新拉取历史版本）。

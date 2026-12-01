var D = require('./date.js')
var N = require('./nutri.js')
var DB = require('./footdb.js')
var cloud = require('./cloud.js')
var K = {
  foods: 'sm_foods_v2',     // 只存用户自己录入的食物（预置食材不入库，见 getFoodsAll）
  builtinUse: 'sm_food_use_v2', // 预置食材的使用次数，本地单独存，不上云
  days: 'sm_days_v2',      // 每日记录 { date: {items, note} }
  goal: 'sm_goal_v2',      // 目标 {carb,pro,fat}
  meta: 'sm_meta_v2',      // 元数据 {startDate, meals}
  profile: 'sm_profile_v2',// 身份 {nickname, avatarUrl}
  openid: 'sm_openid',     // openid 缓存
  auth: 'sm_auth_v1',      // 登录态 {state:'guest'|'cloud'|'local', openid, at}
  dirty: 'sm_dirty_v2',    // 是否有未同步到云的本地变更
  seedIds: 'sm_seed_ids_v1' // 已导入用户库的内置食物 id（用于增量导入 + 删除后不重建）
}
/* ---------------- 餐次模型（时间可改 + 每天多顿加餐） ----------------
   每天一套餐次，顺序：早餐 → 午餐 → 晚餐 → 加餐（加餐内部按时间升序）
   - 三餐固定，id 为 bf / lu / di，不可删除、不可改名
   - 加餐任意多顿，id 以 sn 开头，可改名、可删除，不填名字时按顺序编号
   - 时间「当天为主 + 记住默认」：当天时间存 days[date].meals，默认时间存 meta.mealDefaults，
     新的一天按默认时间显示；改当天时间时可选择是否同时写入默认
   - 餐次元数据随 items 一起上云（保留键 items.__meals），云端表结构不用改 */
var MEAL_META_KEY = '__meals'
var MAIN_MEALS = [
  { id: 'bf', name: '早餐', icon: '🌅' },
  { id: 'lu', name: '午餐', icon: '☀️' },
  { id: 'di', name: '晚餐', icon: '🌙' }
]
var SNACK_ICON = '🍎'
var DEFAULT_TIMES = { bf: '07:30', lu: '12:00', di: '18:30' }
var DEFAULT_SNACK_TIME = '15:30'
// 老数据 items 用中文餐名做 key，读取时折算成 id
var LEGACY_MEAL = { '早餐': 'bf', '午餐': 'lu', '晚餐': 'di', '加餐': 'sn_legacy' }
var snackSeq = 0
function pad2(n) { return (n < 10 ? '0' : '') + n }
// 当前时间，分钟向下取 5 的倍数：新增加餐的默认时间
function hhmm(d) {
  d = d || new Date()
  return pad2(d.getHours()) + ':' + pad2(Math.floor(d.getMinutes() / 5) * 5)
}
function isSnack(meal) { return !!meal && meal.kind === 'snack' }
function isTime(t) { return /^\d{2}:\d{2}$/.test(String(t || '')) }
function getMealDefaults() {
  var d = (MEM.meta && MEM.meta.mealDefaults) || {}
  return {
    bf: d.bf || DEFAULT_TIMES.bf,
    lu: d.lu || DEFAULT_TIMES.lu,
    di: d.di || DEFAULT_TIMES.di
  }
}
function setMealDefault(id, time) {
  var meta = clone(MEM.meta || defaultMeta())
  if (!meta.mealDefaults) meta.mealDefaults = {}
  meta.mealDefaults[id] = time
  saveMeta(meta)
}
function defaultMeals() {
  var t = getMealDefaults()
  return MAIN_MEALS.map(function (m) {
    return { id: m.id, kind: 'main', name: m.name, time: t[m.id] }
  })
}
function findMealIn(list, id) {
  for (var i = 0; i < (list || []).length; i++) if (list[i] && list[i].id === id) return list[i]
  return null
}
function get(key, def) {
  try {
    var v = wx.getStorageSync(key)
    if (v === '' || v === null || v === undefined) return def
    return v
  } catch (e) { return def }
}
function set(key, v) {
  try { wx.setStorageSync(key, v) } catch (e) { }
}
/* ---------------- 内存态（数据源） ---------------- */
var MEM = {
  foods: [],       // 用户库（种子首次使用时迁入，含 deleted 标记的墓碑行）
  days: {},        // {date: {items,note,weight}}
  goal: null,
  meta: null,
  profile: { nickname: '', avatarUrl: '' },
  openid: '',
  auth: { state: 'guest', openid: '', at: 0 },
  ready: false
}
var readyQueue = []
var authP = null          // bootstrap 的 Promise，登录页用它等 openid

/* ---------------- 派生缓存（性能） ----------------
   这几个缓存解决的是「记录页切一次月份就要扫全年 365 天」带来的重复开销：
   - seedDone：内置食材只迁移一次（原来每次读食物都会重建几百条种子数据）
   - foodIndex：id → 食物，替代 resolveEntryPer100 里的数组 filter（O(n) → O(1)）
   - dataVersion：days / 体重 / 食物库的修改版本号，页面据此判断要不要重算
   - daysDirty：懒归一化产生的写盘需求，合并成一次写（原来读一天写一次全量 days） */
var seedDone = false
var foodIndex = null
var dataVersion = 0
var daysDirty = false
var daysFlushTimer = null
var statsCacheVer = -1
var statsCacheMap = null

function bumpData() { dataVersion++; statsCacheVer = -1 }
function getDataVersion() { return dataVersion }
function invalidateFoods() { foodIndex = null }
function markDaysDirty() {
  daysDirty = true
  if (daysFlushTimer) return
  daysFlushTimer = setTimeout(function () {
    daysFlushTimer = null
    if (!daysDirty) return
    daysDirty = false
    set(K.days, MEM.days)
  }, 30)
}
// 需要立刻落盘时调用（如切后台前）
function flushDays() {
  if (daysFlushTimer) { clearTimeout(daysFlushTimer); daysFlushTimer = null }
  if (!daysDirty) return
  daysDirty = false
  set(K.days, MEM.days)
}
// 未删除食物的 id 索引，给「条目 → 现行营养值」用
function getFoodIndex() {
  if (foodIndex) return foodIndex
  var idx = {}
  var l = getFoodsVisible()
  for (var i = 0; i < l.length; i++) if (l[i] && l[i].id) idx[l[i].id] = l[i]
  foodIndex = idx
  return idx
}
/* ---------------- 工具 ---------------- */
function clone(o) { return JSON.parse(JSON.stringify(o)) }
// 从食物列表提取「用户自建」数据：只排除 builtin === true 的历史残留，其余全部保留。
// 注意：不能反过来「只保留非内置的白名单」，否则任何字段判定偏差都会让用户食物在 pushAll 时被删掉。
function extractUserFoods(list) {
  var out = []
  ;(list || []).forEach(function (f) {
    if (!f || f.builtin === true) return
    var row = foodRow(f)
    row.builtin = false
    out.push(row)
  })
  return out
}
// 云端/备份里的食物 → 本地列表：丢掉 builtin 残留，统一标成用户食物
function buildMerged(userFoods) {
  var out = []
  ;(userFoods || []).forEach(function (f) {
    if (!f || f.builtin === true) return
    out.push({
      id: f.id,
      name: f.name,
      cat: f.cat || '其他',
      kj: f.kj,
      c: f.c, p: f.p, f: f.f,
      extra: f.extra || [],
      tip: f.tip || '',
      use: Number(f.use) || 0,
      deleted: !!f.deleted,
      builtin: false
    })
  })
  return out
}
function defaultMeta() {
  return {
    startDate: D.today(),
    // 三餐的默认时间：改当天时间时勾「同时设为默认」会写到这里，新的一天按它初始化
    mealDefaults: {
      bf: DEFAULT_TIMES.bf, lu: DEFAULT_TIMES.lu, di: DEFAULT_TIMES.di
    }
  }
}
/* ---------------- 目标形状归一 ---------------- */
function numOr0(v) { var n = Number(v); return (isFinite(n) && n > 0) ? n : 0 }
// 统一为 {carb, pro, fat, kcal, set, src}
// set=false 表示「用户从未设过目标」：首页据此显示「去设置目标」，不再回落 194/124/70。
// src='auto' 由身体资料推算，资料变更时可被覆盖；src='manual' 为用户手改，永不被自动覆盖。
function normalizeGoal(g) {
  var out = {
    carb: numOr0(g && g.carb),
    pro: numOr0(g && g.pro),
    fat: numOr0(g && g.fat)
  }
  var k = Number(g && g.kcal)
  var hasKcal = isFinite(k) && k > 0
  // 老数据只存了总热量、没存三大营养素：按默认配比拆回克数
  if (!out.carb && !out.pro && !out.fat && hasKcal) {
    var rg = N.rescaleGoal({}, k)
    out.carb = rg.carb; out.pro = rg.pro; out.fat = rg.fat
  }
  out.set = !!(out.carb || out.pro || out.fat)
  out.kcal = out.set ? (hasKcal ? Math.round(k) : N.goalKcal(out)) : 0
  out.src = out.set ? ((g && g.src === 'auto') ? 'auto' : 'manual') : 'none'
  return out
}
/* ---------------- 老数据清理：丢掉内置食物残留 ---------------- */
// 老版本把内置食物写进了本地缓存。只按 builtin 字段判定，不依赖内置库是否还存在。
function migrateLegacyFoods() {
  var list = get(K.foods, null)
  if (!Array.isArray(list)) return
  var kept = list.filter(function (f) { return f && f.builtin !== true })
  if (kept.length !== list.length) set(K.foods, kept)
}
/* ---------------- 初始化（同步，本地兜底） ---------------- */
function init() {
  migrateLegacyFoods()
  MEM.foods = get(K.foods, null)
  if (!Array.isArray(MEM.foods)) { MEM.foods = []; set(K.foods, MEM.foods) }
  MEM.goal = normalizeGoal(get(K.goal, null))
  set(K.goal, MEM.goal)
  MEM.meta = get(K.meta, null)
  if (!MEM.meta) { MEM.meta = defaultMeta(); set(K.meta, MEM.meta) }
  MEM.days = get(K.days, null)
  if (!MEM.days) { MEM.days = {}; set(K.days, {}) }
  MEM.profile = get(K.profile, { nickname: '', avatarUrl: '' })
  MEM.openid = get(K.openid, '')
  MEM.auth = get(K.auth, null)
  if (!MEM.auth || !MEM.auth.state) {
    // 老版本没有登录态记录：有 openid 视为已登录，否则按未登录处理
    MEM.auth = { state: MEM.openid ? 'cloud' : 'guest', openid: MEM.openid, at: 0 }
  }
  if (MEM.auth.openid) MEM.openid = MEM.auth.openid
}
/* ---------------- 登录 / 云同步编排（异步） ---------------- */
function bootstrap() {
  if (!cloud.initCloud()) {
    // 未配置云环境：纯本地模式，直接就绪
    markAuthed('local')
    setReady()
    return Promise.resolve(MEM.auth)
  }
  var seq0 = writeSeq   // 拉取前的本地修改序号：用于判断拉取期间有没有新改动
  authP = cloud.callLogin().then(function (res) {
    var openid = (res && res.openid) || ''
    if (!openid) {
      // 云函数没拿到身份（未部署 / 未配密钥）：降级本地，不阻断使用
      markAuthed('local')
      return MEM.auth
    }
    MEM.openid = openid
    set(K.openid, openid)
    markAuthed('cloud', openid)
    var hasLocal = hasLocalData()
    var dirty = get(K.dirty, false)
    if (!res.hasCloudData && hasLocal) {
      // 首次迁移：本地 -> 云
      return pushAll().then(function () {
        set(K.dirty, false)
        return MEM.auth
      })
    } else if (dirty) {
      // 有未同步的本地变更：本地优先，全量覆盖到云
      return pushAll().then(function () {
        set(K.dirty, false)
        return MEM.auth
      })
    } else if (res.hasCloudData) {
      // 先清掉云端残留的内置食物，再拉取。顺序反了会「拉回来又被清掉」来回拉锯。
      // 幂等，失败就当没发生（不置 dirty，不影响后续使用）。
      return cloud.purgeBuiltinFoods().then(function () {
        return pullAll(seq0)
      }).then(function () { return MEM.auth })
    }
    return MEM.auth
  }).catch(function () {
    // 登录失败：只有还没进入 cloud 状态时才降级，避免同步偶发失败把已登录改成受限
    if (MEM.auth.state !== 'cloud') markAuthed('local')
    return MEM.auth
  }).then(function (a) {
    setReady()
    return a
  })
  return authP
}
/* ---------------- 登录态（三态） ----------------
   guest：本机没有登录记录，页面应跳登录页
   cloud：已拿到 openid，云同步可用
   local：云端不可用或用户选择本地使用，不跳登录页，页面顶部提示 */
function getAuthState() { return (MEM.auth && MEM.auth.state) || 'guest' }
function isAuthed() { return getAuthState() !== 'guest' }
function markAuthed(state, openid) {
  MEM.auth = {
    state: state || 'guest',
    openid: (openid === undefined ? (MEM.auth.openid || MEM.openid || '') : openid),
    at: Date.now()
  }
  set(K.auth, MEM.auth)
  return MEM.auth
}
function markLocal() { return markAuthed('local') }
function authReady() { return authP || Promise.resolve(MEM.auth) }
// 退出登录：只清登录态与待发队列，本地记录和食物库保留
function logout() {
  dayQueue = {}
  foodQueue = {}
  dayBusy = {}
  foodBusy = {}
  pushChain = Promise.resolve()
  inflight = 0
  lastError = ''
  set(K.dirty, false)
  MEM.openid = ''
  MEM.auth = { state: 'guest', openid: '', at: Date.now() }
  set(K.auth, MEM.auth)
  set(K.openid, '')
  MEM.profile = { nickname: '', avatarUrl: '' }
  set(K.profile, MEM.profile)
}
function hasLocalData() {
  return Object.keys(MEM.days).length > 0 || extractUserFoods(MEM.foods).length > 0
}
function buildPayload() {
  return {
    // 餐次元数据要跟着 items 上云，全量快照里必须补上 __meals
    days: daysForSync(),
    foods: extractUserFoods(MEM.foods),
    goal: MEM.goal,
    meta: MEM.meta,
    nickname: MEM.profile.nickname || '',
    avatarUrl: MEM.profile.avatarUrl || ''
  }
}
function pushAll() {
  return cloud.callSync(buildPayload())
}
// ==========【修复后的 pullAll 函数，核心改动在这里】==========
function pullAll(seq0) {
  return Promise.all([cloud.pullProfile(), cloud.pullDays(), cloud.pullFoodsUser()]).then(function (r) {
    // 退出登录后旧会话的拉取结果必须丢弃，否则会把上一个账号的数据写回本机
    if (MEM.auth.state !== 'cloud') return
    // 只要【拉取期间本地发生任何修改】，直接放弃云端覆盖，推送本地最新数据上云
    if (typeof seq0 === 'number' && writeSeq !== seq0) {
      return pushAll().then(function () { set(K.dirty, false) })
    }
    var prof = r[0], days = r[1], userFoods = r[2]
    if (prof) {
      // 仅当拉取全程本地无改动，才允许云端数据覆盖本地内存
      if (prof.goal) {
        MEM.goal = normalizeGoal(prof.goal);
        set(K.goal, MEM.goal)
      }
      if (prof.meta) { MEM.meta = prof.meta; set(K.meta, MEM.meta) }
      // 非空优先：避免云端空昵称/空头像冲掉本地已保存的值
      MEM.profile = {
        nickname: (prof.nickname || MEM.profile.nickname || ''),
        avatarUrl: (prof.avatarUrl || MEM.profile.avatarUrl || '')
      }
      set(K.profile, MEM.profile)
    }
    MEM.days = days || {}; set(K.days, MEM.days)
    MEM.foods = buildMerged(userFoods || []); set(K.foods, MEM.foods)
    // 数据整体换了一批：食物索引、种子标记、按天汇总缓存全部作废
    seedDone = false
    invalidateFoods()
    bumpData()
  })
}
function setReady() {
  MEM.ready = true
  var q = readyQueue
  readyQueue = []
  q.forEach(function (cb) {
    try { cb() } catch (e) { }
  })
}
function onReady(cb) {
  if (MEM.ready) { try { cb() } catch (e) { } }
  else readyQueue.push(cb)
}
function isReady() { return MEM.ready }
function getOpenid() { return MEM.openid }
/* ---------------- 云写队列 ----------------
   之前每次改动都立刻发请求，同一份数据连改两次就会并发上传，
   网络慢时「先发的后到」会把新值覆盖回旧值（删掉的条目又复活）。
   这里改成：同一份数据串行上传，排队期间只保留最新一份。 */
var writeSeq = 0         // 本地修改序号，用于判断「拉取期间有没有新改动」
var inflight = 0         // 正在上传的请求数
var lastError = ''       // 最近一次失败原因（给「我的」页显示）
var dayQueue = {}        // date -> 最新 payload
var dayBusy = {}         // date -> 是否有请求在飞
var foodQueue = {}       // fid -> 食物 | {id, del:true}
var foodBusy = {}
var pushChain = Promise.resolve()   // 目标/元数据/全量快照，串行
function setDirty() { set(K.dirty, true) }
function beginWrite() { writeSeq++; inflight++ }
function endWrite(err) {
  inflight = inflight > 0 ? inflight - 1 : 0
  if (err) {
    lastError = String((err && err.message) || err)
    setDirty()
  } else if (inflight === 0) {
    lastError = ''
  }
}
function enqueueDay(date, items, note, weight) {
  if (!cloud.ready()) return
  beginWrite()
  dayQueue[date] = { items: items, note: note, weight: weight }
  flushDay(date)
}
function flushDay(date) {
  if (dayBusy[date]) return
  var job = dayQueue[date]
  if (!job) return
  delete dayQueue[date]
  dayBusy[date] = true
  cloud.upsertDay(date, job.items, job.note, job.weight).then(function () {
    endWrite(null)
  }, function (e) {
    endWrite(e)
  }).then(function () {
    dayBusy[date] = false
    if (dayQueue[date]) flushDay(date)
  })
}
function enqueueFood(food) {
  if (!cloud.ready()) return
  beginWrite()
  foodQueue[food.id] = food
  flushFood(food.id)
}
function enqueueFoodDel(id) {
  if (!cloud.ready()) return
  beginWrite()
  foodQueue[id] = { id: id, del: true }
  flushFood(id)
}
function flushFood(id) {
  if (foodBusy[id]) return
  var job = foodQueue[id]
  if (!job) return
  delete foodQueue[id]
  foodBusy[id] = true
  var task = job.del ? cloud.removeFoodsUser(id) : cloud.upsertFoodsUser(job)
  task.then(function () {
    endWrite(null)
  }, function (e) {
    endWrite(e)
  }).then(function () {
    foodBusy[id] = false
    if (foodQueue[id]) flushFood(id)
  })
}
function queueProfile(patch) {
  if (!cloud.ready()) return
  beginWrite()
  pushChain = pushChain.then(function () {
    return cloud.upsertProfile(patch).then(function () { endWrite(null) }, function (e) { endWrite(e) })
  })
}
function queuePush() {
  if (!cloud.ready()) return
  // 全量快照会覆盖一切，先清掉排队的增量，避免它们晚到又写回旧值
  dayQueue = {}
  foodQueue = {}
  beginWrite()
  pushChain = pushChain.then(function () {
    return cloud.callSync(buildPayload()).then(function () { endWrite(null) }, function (e) { endWrite(e) })
  })
}
function getSyncState() {
  var pending = inflight + Object.keys(dayQueue).length + Object.keys(foodQueue).length
  if (!cloud.ready()) return { state: 'offline', pending: 0, error: '未连接云端（数据只存本机）' }
  if (pending > 0) return { state: 'busy', pending: pending, error: '' }
  if (get(K.dirty, false)) return { state: 'dirty', pending: 0, error: lastError || '有改动未同步' }
  return { state: 'ok', pending: 0, error: '' }
}
function getWriteSeq() { return writeSeq }
/* ---------------- 食物库 ---------------- */
function getFoods() { return MEM.foods }

// 页面读食物统一走这个。
// 内置食材在首次调用时一次性「迁移」进用户本地库，成为普通可编辑/可删除食物：
// - 迁移只发生一次（seed 标记），删除后不会被重新加回
// - 迁移时去掉 builtin/src 只读标记、并入历史使用次数，随后参与正常云同步
// 食物名归一化：全角/半角括号、空白差异视为同名。只用于「旧库优先、重名跳过」的判断，不写进用户数据。
function normFoodName(n) {
  return String(n || '')
    .replace(/［/g, '（').replace(/］/g, '）')
    .replace(/\(/g, '（').replace(/\)/g, '）')
    .replace(/[\s\u3000]/g, '')
}

// 页面读食物统一走这个。
// 内置食材在首次调用时一次性「迁移」进用户本地库，成为普通可编辑/可删除食物：
// - 迁移只发生一次（seed 标记），删除后不会被重新加回
// - 迁移时去掉 builtin/src 只读标记、并入历史使用次数，随后参与正常云同步
// - 重名跳过：库里已有同名（含用户自建、含已删除行）就不再导入，保证两批内置数据与用户数据不重复
function seedBuiltin() {
  // 迁移只做一次：种子导入是幂等的，重复跑纯属浪费（每次都要重建几百条内置数据）
  if (seedDone) return
  // 已导入过的内置 id 集合：只增补「新增/未导入」的，用户删过的种子食物不会重新加回
  var list = get(K.foods, null)
  if (!Array.isArray(list)) list = []
  var imported = get(K.seedIds, null)
  if (!Array.isArray(imported)) imported = []
  var importedSet = {}
  imported.forEach(function (id) { importedSet[id] = true })
  var haveSet = {}
  var nameSet = {}
  list.forEach(function (f) {
    if (!f) return
    if (f.id) haveSet[f.id] = true
    if (f.name) nameSet[normFoodName(f.name)] = true
  })
  var useMap = get(K.builtinUse, {}) || {}

  var builtin = DB.build()
  var changed = false
  for (var i = 0; i < builtin.length; i++) {
    var b = builtin[i]
    if (importedSet[b.id] || haveSet[b.id]) continue
    var key = normFoodName(b.name)
    if (nameSet[key]) {
      // 同名已在库里：记进已导入，下次不再重复判断（用户删掉同名旧条目也不会突然冒出来一条新的）
      imported.push(b.id)
      changed = true
      continue
    }
    b.builtin = false
    delete b.src
    delete b.fdcId
    delete b.code
    b.use = Number(useMap[b.id]) || 0
    list.push(b)
    nameSet[key] = true
    imported.push(b.id)
    changed = true
  }
  if (changed) {
    MEM.foods = list
    set(K.foods, list)
    set(K.seedIds, imported)
    invalidateFoods()
    bumpData()
  }
  // 使用次数已并入食物本身，旧的独立计数不再需要
  set(K.builtinUse, {})
  seedDone = true
}

function getFoodsAll() {
  seedBuiltin()
  return MEM.foods
}

// 页面列表用这个：已标记删除的食物不出现。
// 历史记录不查列表，条目自带营养快照，所以删了也照常显示。
function getFoodsVisible() {
  seedBuiltin()
  return MEM.foods.filter(function (f) { return f && !f.deleted })
}

// 某个食物在历史里被用过多少条（每条餐食算 1 条），用于删除前的确认提示
function countFoodUsage(fid) {
  if (!fid) return 0
  var n = 0
  var days = MEM.days || {}
  for (var d in days) {
    if (!days.hasOwnProperty(d)) continue
    var items = (days[d] && days[d].items) || {}
    for (var meal in items) {
      if (!items.hasOwnProperty(meal) || meal === MEAL_META_KEY) continue
      var arr = items[meal] || []
      for (var i = 0; i < arr.length; i++) if (arr[i] && arr[i].fid === fid) n++
    }
  }
  return n
}

// 恢复默认食材：只动预置种子（id 以 fdc 开头且出现在 K.seedIds 里），
// 用户自建食物 id 恒为 u 开头，永不触碰。
// - 行还在但 deleted=true：只清标记，不覆盖用户改过的名称与营养
// - 行已消失（旧版本物理删除）：按种子原始数据补回，不重复新增
function restorePresetFoods() {
  seedBuiltin()
  var list = MEM.foods.slice()
  var byId = {}
  list.forEach(function (f) { if (f && f.id) byId[f.id] = f })
  var imported = get(K.seedIds, null)
  if (!Array.isArray(imported)) imported = []
  var importedSet = {}
  imported.forEach(function (id) { importedSet[id] = true })

  var syncRows = []
  var added = 0, restored = 0

  DB.build().forEach(function (b) {
    var cur = byId[b.id]
    if (cur) {
      if (cur.deleted) {
        cur.deleted = false
        restored++
        syncRows.push(cur)
      }
      return
    }
    // 没导入过的不在这里补，交给 seedBuiltin 下次补
    if (!importedSet[b.id]) return
    b.builtin = false
    delete b.src
    delete b.fdcId
    delete b.code
    b.use = 0
    list.push(b)
    added++
    syncRows.push(b)
  })

  if (added || restored) {
    saveFoods(list)
    set(K.seedIds, imported)
    // 用批量写而不是 queuePush：pushAll 会先清空全表再重写，代价太大
    if (syncRows.length && cloud.upsertFoodsBatch) {
      cloud.upsertFoodsBatch(syncRows).then(function (r) {
        if (r && r.ok === false) set(K.dirty, true)
      })
    }
  }
  return { added: added, restored: restored }
}

function saveFoods(list) {
  // 兜底：万一有人把预置食材塞进来，这里直接剔掉，避免污染本地库和云端
  var clean = []
  for (var i = 0; i < list.length; i++) {
    if (list[i] && list[i].builtin === true) {
      console.warn('saveFoods 拒绝了预置食材：', list[i] && list[i].name)
      continue
    }
    clean.push(list[i])
  }
  MEM.foods = clean
  set(K.foods, clean)
  // 食物营养值变了，历史记录的热量会跟着变：索引和按天汇总都要失效
  invalidateFoods()
  bumpData()
}

// 查食物：先查用户库，再兜底查预置食材
function findFood(id) {
  var l = MEM.foods
  for (var i = 0; i < l.length; i++) if (l[i].id === id) return l[i]
  if (String(id).indexOf('fdc') === 0) {
    var b = DB.build()
    for (var j = 0; j < b.length; j++) if (b[j].id === id) return b[j]
  }
  return null
}

// 餐条目渲染时的每100g取值（联动食物库 + 快照兜底）：
// - 食物库中仍存在该 fid（未删除）→ 取食物库最新 c/p/f/kj，改食物后历史餐自动跟随刷新
// - 食物已被删除/不存在 → 回退条目自带的 c100/p100/f100/kj100 快照，数值保留、不再联动
// 返回 { c100, p100, f100, kj100, name, live }，live=true 表示来自食物库最新值
function resolveEntryPer100(e) {
  e = e || {}
  // 走 id 索引：记录页一次要算全月，数组 filter 的 O(n) 会放大成几千次遍历
  var f = e.fid ? getFoodIndex()[e.fid] : null
  if (f) {
    return {
      c100: f.c, p100: f.p, f100: f.f, kj100: f.kj || 0,
      name: f.name, live: true
    }
  }
  return {
    c100: e.c100, p100: e.p100, f100: e.f100, kj100: e.kj100 || 0,
    name: e.name || '', live: false
  }
}
function upsertFood(food) {
  var l = MEM.foods
  var idx = -1
  for (var i = 0; i < l.length; i++) if (l[i].id === food.id) idx = i
  if (idx >= 0) l[idx] = food
  else l.push(food)
  saveFoods(l)
  enqueueFood(strip(food))
  return food
}
function removeFood(id) {
  // 软删除：只置标记，保留行与营养数据。历史条目本就带快照，不受影响。
  var l = MEM.foods
  var hit = false
  for (var i = 0; i < l.length; i++) {
    if (l[i] && l[i].id === id) { l[i].deleted = true; hit = true }
  }
  if (!hit) return false
  saveFoods(l)
  enqueueFoodDel(id)
  return true
}
function foodRow(f) {
  var kj = Number(f.kj)
  // 云端表只有 kj 一列。种子数据带的是 kcal、没有 kj，
  // 直接丢会导致换设备后按 4/4/9 重算、热量漂移，这里先折算回千焦。
  if (!(kj > 0)) {
    var kc = Number(f.kcal)
    if (kc > 0) kj = Math.round(kc * 4.184)
  }
  return {
    id: f.id, name: f.name, cat: f.cat,
    kj: (isNaN(kj) || kj <= 0) ? '' : kj,
    c: f.c, p: f.p, f: f.f,
    extra: f.extra || [],
    tip: f.tip || '',
    use: Number(f.use) || 0,
    deleted: !!f.deleted,
    builtin: !!f.builtin
  }
}
function strip(f) { return foodRow(f) }
function bumpUse(id) {
  var l = MEM.foods
  for (var i = 0; i < l.length; i++) {
    if (l[i].id === id) { l[i].use = (l[i].use || 0) + 1; saveFoods(l); return }
  }
  // 没在用户库里找到，说明是预置食材：次数单独记在本地，不参与云同步
  if (String(id).indexOf('fdc') === 0) {
    var m = get(K.builtinUse, {}) || {}
    m[id] = (Number(m[id]) || 0) + 1
    set(K.builtinUse, m)
  }
}
function newId() {
  return 'u' + Date.now().toString(36) + Math.floor(Math.random() * 1000).toString(36)
}
function clearFoods() {
  // 软清空：全部置删除标记，保留行。之后可用「恢复默认食材」把预置项找回来。
  var l = MEM.foods
  for (var i = 0; i < l.length; i++) if (l[i]) l[i].deleted = true
  saveFoods(l)
  queuePush()
}
/* ---------------- 每日记录 ---------------- */
function getDays() { return MEM.days }
function saveDays(d) { MEM.days = d; set(K.days, d); bumpData() }

// 旧结构 / 云端镜像 → 统一形状：{items:{mealId:[条目]}, note, meals:[{id,kind,name,time}]}
// 返回是否发生过改动（有改动才写本地缓存，避免每次刷新都写一遍 storage）
function normalizeDay(rec) {
  if (!rec || typeof rec !== 'object') return false
  var changed = false
  if (!rec.items || typeof rec.items !== 'object') { rec.items = {}; changed = true }

  // 1. 中文餐名 key → 餐次 id（老版本的记录都在这里一次性迁掉）
  var legacySnack = null
  for (var lk in LEGACY_MEAL) {
    if (!LEGACY_MEAL.hasOwnProperty(lk) || !rec.items.hasOwnProperty(lk)) continue
    var to = LEGACY_MEAL[lk]
    var arr = rec.items[lk]
    delete rec.items[lk]
    if (!Array.isArray(arr)) arr = []
    rec.items[to] = (Array.isArray(rec.items[to]) ? rec.items[to] : []).concat(arr)
    if (to === 'sn_legacy') {
      legacySnack = { id: 'sn_legacy', kind: 'snack', name: '', time: DEFAULT_SNACK_TIME }
    }
    changed = true
  }

  // 2. 云端镜像取出后立刻摘掉，否则会被当成「某一餐的食物数组」
  var mirror = Array.isArray(rec.items[MEAL_META_KEY]) ? rec.items[MEAL_META_KEY] : null
  delete rec.items[MEAL_META_KEY]

  // 3. 餐次列表：优先本地 rec.meals，其次云端镜像，最后默认三餐
  var src = Array.isArray(rec.meals) ? rec.meals : mirror
  if (!Array.isArray(src)) { src = defaultMeals(); changed = true }
  var defaults = getMealDefaults()
  var meals = []
  src.forEach(function (m) {
    if (!m || !m.id) return
    var id = String(m.id)
    var kind = (m.kind === 'snack' || id.indexOf('sn') === 0) ? 'snack' : 'main'
    meals.push({
      id: id,
      kind: kind,
      name: m.name ? String(m.name).slice(0, 8) : '',
      time: isTime(m.time) ? String(m.time) : (kind === 'snack' ? DEFAULT_SNACK_TIME : (defaults[id] || DEFAULT_TIMES.bf))
    })
  })
  if (meals.length !== src.length) changed = true
  rec.meals = meals

  // 4. 三餐必须存在且名字固定
  MAIN_MEALS.forEach(function (mm) {
    var hit = findMealIn(rec.meals, mm.id)
    if (!hit) {
      rec.meals.push({ id: mm.id, kind: 'main', name: mm.name, time: defaults[mm.id] })
      changed = true
    } else if (hit.kind !== 'main' || hit.name !== mm.name) {
      hit.kind = 'main'
      hit.name = mm.name
      changed = true
    }
    if (!Array.isArray(rec.items[mm.id])) { rec.items[mm.id] = []; changed = true }
  })

  // 5. 老版本那顿「加餐」补回成一顿加餐
  if (legacySnack && !findMealIn(rec.meals, 'sn_legacy')) { rec.meals.push(legacySnack); changed = true }

  // 6. items 里有 sn 键但餐次列表里没有 → 补成加餐（云端镜像丢失时的兜底）
  Object.keys(rec.items).forEach(function (k) {
    if (k === MEAL_META_KEY || k.indexOf('sn') !== 0) return
    if (findMealIn(rec.meals, k)) return
    rec.meals.push({ id: k, kind: 'snack', name: '', time: DEFAULT_SNACK_TIME })
    changed = true
  })

  // 7. 顺序：三餐固定在前，加餐按时间升序
  var ordered = []
  MAIN_MEALS.forEach(function (mm) {
    var hit = findMealIn(rec.meals, mm.id)
    if (hit) ordered.push(hit)
  })
  rec.meals.filter(isSnack)
    .sort(function (a, b) { return a.time < b.time ? -1 : (a.time > b.time ? 1 : 0) })
    .forEach(function (m) { ordered.push(m) })
  var same = ordered.length === rec.meals.length
  for (var i = 0; same && i < ordered.length; i++) if (ordered[i] !== rec.meals[i]) same = false
  if (!same) { rec.meals = ordered; changed = true }

  return changed
}

function getDay(date) {
  var rec = MEM.days[date]
  if (!rec) return { items: {}, note: '', meals: defaultMeals() }
  // 只读场景（日历/图表）不要为了归一化把整份 days 同步写一遍，合并到下次空闲再落盘
  if (normalizeDay(rec)) markDaysDirty()
  return rec
}
function saveDay(date, rec) {
  MEM.days[date] = rec
  set(K.days, MEM.days)
  bumpData()
}
// 读改之前的入口：保证这一天的记录存在且已归一
function ensureDay(date) {
  var rec = MEM.days[date]
  if (!rec) {
    rec = { items: {}, note: '', meals: defaultMeals() }
    MEM.days[date] = rec
    normalizeDay(rec)
    set(K.days, MEM.days)
    return rec
  }
  if (normalizeDay(rec)) markDaysDirty()
  return rec
}
// 本地落盘 + 排队上云（上云时把餐次元数据装进 items.__meals）
function syncDay(date, rec) {
  MEM.days[date] = rec
  set(K.days, MEM.days)
  bumpData()
  enqueueDay(date, itemsForSync(rec), rec.note || '', rec.weight)
}

// 上云用的 items：真实食物数组 + 保留键 __meals（云端表结构不变，仍然是这一个 jsonb）
function itemsForSync(rec) {
  var out = {}
  var items = (rec && rec.items) || {}
  for (var k in items) {
    if (k === MEAL_META_KEY || !items.hasOwnProperty(k)) continue
    out[k] = items[k]
  }
  out[MEAL_META_KEY] = ((rec && rec.meals) || []).map(function (m) {
    return { id: m.id, kind: m.kind, name: m.name || '', time: m.time }
  })
  return out
}
function daysForSync() {
  var out = {}
  for (var d in MEM.days) {
    if (!MEM.days.hasOwnProperty(d)) continue
    var rec = MEM.days[d] || {}
    var row = { items: itemsForSync(rec), note: rec.note || '' }
    if (rec.weight !== undefined) row.weight = rec.weight
    out[d] = row
  }
  return out
}

// 页面用的餐次视图：三餐固定在前，加餐按时间升序；不填名字的加餐自动编号
function getMeals(date) {
  var rec = getDay(date || D.today())
  var defaults = getMealDefaults()
  var out = []
  MAIN_MEALS.forEach(function (mm) {
    var hit = findMealIn(rec.meals, mm.id)
    out.push({
      id: mm.id, kind: 'main', type: mm.name, icon: mm.icon,
      time: (hit && hit.time) || defaults[mm.id],
      cls: 'me-' + mm.id, defTime: defaults[mm.id]
    })
  })
  var snacks = (rec.meals || []).filter(isSnack)
  snacks.forEach(function (m, i) {
    out.push({
      id: m.id,
      kind: 'snack',
      type: m.name || (snacks.length > 1 ? ('加餐 ' + (i + 1)) : '加餐'),
      name: m.name || '',
      icon: SNACK_ICON,
      time: m.time,
      cls: 'me-sn',
      defTime: ''
    })
  })
  return out
}

// 改某一餐的时间。asDefault=true 时同时写入「以后每天的默认时间」（仅三餐有效）
function setMealTime(date, mealId, time, asDefault) {
  if (!isTime(time)) return false
  var rec = ensureDay(date)
  var meal = findMealIn(rec.meals, mealId)
  if (!meal) return false
  if (meal.time === time && !asDefault) return true
  meal.time = time
  syncDay(date, rec)
  if (asDefault && meal.kind === 'main') setMealDefault(mealId, time)
  return true
}

// 新增一顿加餐：默认时间是「现在」向下取整到 5 分钟，名字可留空（留空则自动编号）
function addSnack(date, opts) {
  opts = opts || {}
  var rec = ensureDay(date)
  snackSeq += 1
  // 连续快速点击时时间戳可能相同，序号参与 id，避免两顿加餐撞同一个 id
  var id = 'sn' + Date.now().toString(36) + snackSeq
  var meal = {
    id: id,
    kind: 'snack',
    name: String(opts.name || '').trim().slice(0, 8),
    time: isTime(opts.time) ? opts.time : hhmm()
  }
  rec.meals.push(meal)
  rec.items[id] = []
  normalizeDay(rec)
  syncDay(date, rec)
  return meal
}

// 给某顿加餐改名；传空字符串则恢复自动编号
function renameSnack(date, mealId, name) {
  var rec = ensureDay(date)
  var meal = findMealIn(rec.meals, mealId)
  if (!meal || meal.kind !== 'snack') return false
  // 名字归一：空白（含全角空格）压成一个、首尾去掉；超过 8 个字符（按码点算，中文/emoji 各算 1 个）截断。
  // 空字符串是合法输入，语义是「恢复自动编号」。
  var next = String(name || '').replace(/[\s\u3000]+/g, ' ').trim()
  var chars = typeof Array.from === 'function' ? Array.from(next) : next.split('')
  if (chars.length > 8) next = chars.slice(0, 8).join('')
  if (meal.name === next) return true
  meal.name = next
  syncDay(date, rec)
  return true
}

// 删除一顿加餐（连带它自己的食物条目）；三餐不允许删除
function removeSnack(date, mealId) {
  var rec = ensureDay(date)
  var meal = findMealIn(rec.meals, mealId)
  if (!meal || meal.kind !== 'snack') return { ok: false, removed: 0 }
  var removed = (rec.items[mealId] || []).length
  rec.meals = rec.meals.filter(function (m) { return m.id !== mealId })
  delete rec.items[mealId]
  syncDay(date, rec)
  return { ok: true, removed: removed }
}

function addEntry(date, mealId, entry) {
  var rec = ensureDay(date)
  if (!rec.items[mealId]) rec.items[mealId] = []
  rec.items[mealId].push(entry)
  syncDay(date, rec)
  bumpUse(entry.fid)
}
function updateEntry(date, mealId, index, patch) {
  var rec = ensureDay(date)
  if (!rec.items || !rec.items[mealId]) return
  if (!rec.items[mealId][index]) return
  rec.items[mealId][index] = Object.assign({}, rec.items[mealId][index], patch)
  syncDay(date, rec)
}
function removeEntry(date, mealId, index) {
  var rec = ensureDay(date)
  if (!rec.items || !rec.items[mealId]) return
  rec.items[mealId].splice(index, 1)
  syncDay(date, rec)
}
// 清空当天食物，但保留餐次结构（时间与加餐都还在）
function clearDay(date) {
  var rec = ensureDay(date)
  rec.items = {}
  ;(rec.meals || []).forEach(function (m) { rec.items[m.id] = [] })
  rec.note = ''
  syncDay(date, rec)
}
/* ---------------- 体重（并入 days，不新建集合） ---------------- */
function getWeight(date) {
  var rec = MEM.days[date]
  return (rec && typeof rec.weight === 'number') ? rec.weight : null
}
function saveWeight(date, w) {
  var rec = ensureDay(date)
  var n = Number(w)
  if (w === null || w === undefined || w === '' || isNaN(n)) { delete rec.weight }
  else { rec.weight = n }
  syncDay(date, rec)
}
// 该日期之前最近一次体重（用于算增减）
function lastWeight(beforeDate) {
  var ds = allDates().filter(function (d) {
    return d < beforeDate && getWeight(d) !== null
  })
  if (!ds.length) return null
  var d = ds[ds.length - 1]
  return { date: d, w: getWeight(d) }
}
function allDates() {
  return Object.keys(MEM.days).sort()
}
/* ---------------- 按天汇总索引（读性能） ----------------
   记录页每次切月都要展示日历格、月度汇总、年度总览、图表，
   原来是以「12 个月 × 每天」的方式反复调 dayNut()，把同一份 days 算了上千遍。
   这里一次遍历有记录的日期，算出 { kcal, c, p, f, count, w }，
   结果按 dataVersion 缓存；任何写操作（记录、体重、食物库）都会让它自动失效。
   注意：只做只读汇总，不触发 normalizeDay 的落盘。 */
function getDayStats() {
  if (statsCacheVer === dataVersion && statsCacheMap) return statsCacheMap
  var map = {}
  var days = MEM.days || {}
  for (var date in days) {
    if (!days.hasOwnProperty(date)) continue
    var rec = days[date]
    if (!rec) continue
    var items = rec.items || {}
    var c = 0, p = 0, f = 0, n = 0
    for (var meal in items) {
      if (meal === MEAL_META_KEY || !items.hasOwnProperty(meal)) continue
      var arr = items[meal]
      if (!Array.isArray(arr)) continue
      for (var i = 0; i < arr.length; i++) {
        var e = arr[i]
        if (!e) continue
        var per = resolveEntryPer100(e)
        var nut = N.calcFoodIntake({ c100: per.c100, p100: per.p100, f100: per.f100, kj100: per.kj100, g: e.g })
        c += nut.c; p += nut.p; f += nut.f; n++
      }
    }
    map[date] = {
      date: date,
      c: c, p: p, f: f, count: n,
      kcal: n ? Math.round(N.kcal(c, p, f)) : 0,
      w: (typeof rec.weight === 'number') ? rec.weight : null
    }
  }
  statsCacheVer = dataVersion
  statsCacheMap = map
  return map
}
/* ---------------- 目标 / 设置 / 身份 ---------------- */
function getGoal() { return MEM.goal }
// src：'manual' 用户手改（默认），'auto' 由身体资料推算。
// 只有 auto 的目标会在资料变更时被重算覆盖。
function saveGoal(g, src) {
  var next = Object.assign({}, g || {})
  next.src = src || 'manual'
  MEM.goal = normalizeGoal(next)
  set(K.goal, MEM.goal)
  queueProfile({ goal: MEM.goal })
  return MEM.goal
}
function getMeta() { return MEM.meta }
function saveMeta(m) {
  MEM.meta = m
  set(K.meta, MEM.meta)
  queueProfile({ meta: m })
}
function getProfile() { return MEM.profile }
function saveProfile(patch) {
  MEM.profile = Object.assign({}, MEM.profile, patch)
  set(K.profile, MEM.profile)
  queueProfile({ nickname: MEM.profile.nickname || '', avatarUrl: MEM.profile.avatarUrl || '' })
}
/* ---------------- 用户资料（身体数据） ----------------
   存在 meta.user 里：meta 本身是 jsonb，云端原样同步，不需要给 diet_profile 加列。
   形状：{gender, height, weight, age, activity} */
function getUser() {
  var m = (MEM.meta && MEM.meta.user) || {}
  return {
    openid: MEM.openid,
    nickname: MEM.profile.nickname || '',
    avatarUrl: MEM.profile.avatarUrl || '',
    gender: m.gender || '',
    height: Number(m.height) || 0,
    weight: Number(m.weight) || 0,
    age: Number(m.age) || 0,
    activity: m.activity || ''
  }
}
function saveUser(patch) {
  var m = clone(MEM.meta || defaultMeta())
  m.user = Object.assign({}, m.user || {}, patch || {})
  saveMeta(m)
  applyAutoGoal()
  return getUser()
}
// 资料完整且目标不是手动设置时，按资料重算目标与三大营养素
function applyAutoGoal() {
  var g = MEM.goal
  if (g && g.src === 'manual') return null
  var u = getUser()
  var t = N.calcTarget(u)
  if (!t) return null
  var mac = N.calcMacro(t, u.weight)
  if (!mac) return null
  return saveGoal({ carb: mac.carb, pro: mac.pro, fat: mac.fat, kcal: mac.kcal }, 'auto')
}
/* ---------------- 清空 ---------------- */
function clearAll() {
  MEM.days = {}
  MEM.foods = []
  set(K.days, {})
  set(K.foods, MEM.foods)
  invalidateFoods()
  bumpData()
  queuePush()
}
/* ---------------- 备份 / 恢复 ---------------- */
function snapshot() {
  return {
    _app: 'diet-mp',
    version: 2,
    exportedAt: Date.now(),
    openid: MEM.openid,
    profile: MEM.profile,
    goal: MEM.goal,
    meta: MEM.meta,
    foods: extractUserFoods(MEM.foods),
    days: MEM.days
  }
}
function restore(snap) {
  if (!snap || snap._app !== 'diet-mp') throw new Error('BAD_FILE')
  if (snap.goal) { MEM.goal = normalizeGoal(snap.goal); set(K.goal, MEM.goal) }
  if (snap.meta) { MEM.meta = snap.meta; set(K.meta, MEM.meta) }
  if (snap.profile) {
    MEM.profile = { nickname: snap.profile.nickname || '', avatarUrl: snap.profile.avatarUrl || '' }
    set(K.profile, MEM.profile)
  }
  if (snap.days) { MEM.days = snap.days; set(K.days, MEM.days) }
  MEM.foods = buildMerged(snap.foods || []); set(K.foods, MEM.foods)
  seedDone = false
  invalidateFoods()
  bumpData()
  queuePush()
}
module.exports = {
  K: K, get: get, set: set, init: init,
  bootstrap: bootstrap, onReady: onReady, isReady: isReady, getOpenid: getOpenid,
  getAuthState: getAuthState, isAuthed: isAuthed, markAuthed: markAuthed, markLocal: markLocal,
  authReady: authReady, logout: logout,
  getFoods: getFoods, getFoodsAll: getFoodsAll, getFoodsVisible: getFoodsVisible,
  saveFoods: saveFoods, findFood: findFood, upsertFood: upsertFood,
  removeFood: removeFood, bumpUse: bumpUse, newId: newId, clearFoods: clearFoods,
  countFoodUsage: countFoodUsage, restorePresetFoods: restorePresetFoods,
  resolveEntryPer100: resolveEntryPer100,
  getDays: getDays, saveDays: saveDays, getDay: getDay, saveDay: saveDay,
  getDayStats: getDayStats, getDataVersion: getDataVersion, flushDays: flushDays,
  addEntry: addEntry, updateEntry: updateEntry, removeEntry: removeEntry,
  clearDay: clearDay, allDates: allDates,
  getWeight: getWeight, saveWeight: saveWeight, lastWeight: lastWeight,
  getGoal: getGoal, saveGoal: saveGoal, normalizeGoal: normalizeGoal,
  getMeta: getMeta, saveMeta: saveMeta,
  getProfile: getProfile, saveProfile: saveProfile,
  getUser: getUser, saveUser: saveUser, applyAutoGoal: applyAutoGoal,
  getMeals: getMeals, setMealTime: setMealTime,
  addSnack: addSnack, renameSnack: renameSnack, removeSnack: removeSnack,
  getMealDefaults: getMealDefaults, setMealDefault: setMealDefault,
  getSyncState: getSyncState,
  clearAll: clearAll,
  snapshot: snapshot, restore: restore,
  extractUserFoods: extractUserFoods, hasLocalData: hasLocalData, pushAll: pushAll
}

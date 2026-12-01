// 云层封装：初始化 + 云函数调用
// ============ 云开发环境 ID ============
var ENV = 'cloud1-d0g54bgpf8705f783'
// 环境别名 accumulate01（PostgreSQL 模式）
// 留空时小程序自动降级为「纯本地模式」（不影响离线使用，只是不登录、不同步）。
//
// 说明：本环境的数据库是 PostgreSQL 类型，不能用 wx.cloud.database()（文档型接口）。
// 所以所有读写都走云函数 data，由云函数用服务端密钥访问数据库，
// 身份由云函数从微信上下文取 OPENID —— 前端拿不到、也伪造不了别人的 openid。

var _initOk = false

function configured() { return !!ENV }

function initCloud() {
  if (!ENV || !wx.cloud) return false
  try {
    wx.cloud.init({ env: ENV, traceUser: true })
    _initOk = true
    return true
  } catch (e) {
    _initOk = false
    return false
  }
}

function ready() { return _initOk }

function callFunction(name, data) {
  return wx.cloud.callFunction({ name: name, data: data || {} }).then(function (r) {
    return r && r.result
  })
}

// 数据类调用：统一校验 { ok, error } 信封，失败就走 store.js 的 dirty 重试
function callData(op, extra) {
  if (!_initOk) return Promise.resolve({ ok: true, skipped: true })
  var payload = {}
  if (extra) { for (var k in extra) if (extra.hasOwnProperty(k)) payload[k] = extra[k] }
  payload.op = op
  return callFunction('data', payload).then(function (res) {
    if (!res) throw new Error('EMPTY_RESULT')
    if (res.ok === false) throw new Error(res.error || 'DATA_FAIL')
    return res
  })
}

/* ---------------- 登录 ---------------- */
function callLogin() {
  if (!_initOk) return Promise.reject(new Error('NO_CLOUD'))
  return callFunction('login', {})
}

/* ---------------- 全量快照（首次迁移 / 恢复备份 / 恢复内置库） ---------------- */
function callSync(payload) {
  if (!_initOk) return Promise.resolve({ ok: true, skipped: true })
  return callData('pushAll', { payload: payload })
}

/* ---------------- 图片 OCR ---------------- */
function callOcr(imageBase64) {
  if (!_initOk) return Promise.resolve({ ok: false, error: 'NO_CLOUD' })
  return callFunction('ocrNutri', { imageBase64: imageBase64 })
}


/* ---------------- 增量写入（自动按 openid 隔离） ---------------- */
function upsertFoodsUser(food) {
  if (!_initOk) return Promise.resolve()
  return callData('putFood', { food: food })
}

// 批量写入（恢复默认食材用）：单次 ≤100 条，串行分片。
// 不走 pushAll，因为 pushAll 会先清空整张 diet_foods 再重写。
function upsertFoodsBatch(list) {
  if (!_initOk || !list || !list.length) return Promise.resolve({ ok: true, skipped: true })
  var chunks = []
  for (var i = 0; i < list.length; i += 100) chunks.push(list.slice(i, i + 100))
  var chain = Promise.resolve({ ok: true })
  chunks.forEach(function (part) {
    chain = chain.then(function () {
      return callData('putFoods', { foods: part }).then(function () { return { ok: true } })
    })
  })
  return chain.then(function (r) { return r }, function (e) {
    return { ok: false, error: String((e && e.message) || e) }
  })
}

function removeFoodsUser(id) {
  if (!_initOk) return Promise.resolve()
  return callData('delFood', { id: id })
}

// 清掉云端残留的内置食物（老版本升级用）。幂等，返回删除条数。
function purgeBuiltinFoods() {
  if (!_initOk) return Promise.resolve(0)
  return callData('delBuiltinFoods').then(function (r) {
    return (r && typeof r.data === 'number') ? r.data : 0
  }, function () { return 0 })
}

function upsertDay(date, items, note, weight) {
  if (!_initOk) return Promise.resolve()
  return callData('putDay', { date: date, items: items, note: note, weight: weight })
}

function upsertProfile(patch) {
  if (!_initOk) return Promise.resolve()
  return callData('putProfile', { patch: patch })
}

/* ---------------- 拉取（bootstrap 用） ---------------- */
function pullFoodsUser() {
  if (!_initOk) return Promise.resolve([])
  return callData('pullFoods').then(function (r) { return r.data || [] })
}

function pullDays() {
  if (!_initOk) return Promise.resolve({})
  return callData('pullDays').then(function (r) { return r.data || {} })
}

function pullProfile() {
  if (!_initOk) return Promise.resolve(null)
  return callData('pullProfile').then(function (r) { return r.data || null })
}

module.exports = {
  ENV: ENV, configured: configured, initCloud: initCloud, ready: ready,
  callLogin: callLogin, callSync: callSync, callOcr: callOcr,
  upsertFoodsUser: upsertFoodsUser, upsertFoodsBatch: upsertFoodsBatch,
  removeFoodsUser: removeFoodsUser,
  purgeBuiltinFoods: purgeBuiltinFoods,
  upsertDay: upsertDay, upsertProfile: upsertProfile,
  pullFoodsUser: pullFoodsUser, pullDays: pullDays, pullProfile: pullProfile
}

// 用户数据云函数：小程序 -> 本函数 -> PostgreSQL(HTTP 接口)
// 身份完全由服务端从微信上下文取 OPENID，前端传什么 uid 都不采信。
const cloud = require('wx-server-sdk')
const https = require('https')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

const ENV_ID = process.env.CLOUDBASE_ENV_ID || process.env.TCB_ENV || 'cloud1-d0g54bgpf8705f783'
const API_KEY = process.env.DIET_DB_API_KEY || process.env.PG_API_KEY || ''
const BASE = 'https://' + ENV_ID + '.api.tcloudbasegateway.com/v1/rdb/rest'
const PREF = { 'Prefer': 'resolution=merge-duplicates,return=minimal' }

const agent = new https.Agent({ keepAlive: true, maxSockets: 6 })

function enc(v) { return encodeURIComponent(String(v)) }

function pg(method, path, body, extraHeaders) {
  return new Promise(function (resolve, reject) {
    if (!API_KEY) return reject(new Error('NO_PG_KEY'))
    const data = body === undefined ? '' : JSON.stringify(body)
    const u = new URL(BASE + path)
    const headers = Object.assign({
      'Authorization': 'Bearer ' + API_KEY,
      'Accept': 'application/json'
    }, body === undefined ? {} : { 'Content-Type': 'application/json' }, extraHeaders || {})
    if (data) headers['Content-Length'] = Buffer.byteLength(data)

    const req = https.request({
      hostname: u.hostname,
      port: 443,
      path: u.pathname + u.search,
      method: method,
      headers: headers,
      agent: agent
    }, function (res) {
      const chunks = []
      res.on('data', function (c) { chunks.push(c) })
      res.on('end', function () {
        const text = Buffer.concat(chunks).toString('utf8')
        if (res.statusCode >= 200 && res.statusCode < 300) {
          if (!text) return resolve(null)
          try { resolve(JSON.parse(text)) } catch (e) { resolve(null) }
          return
        }
        reject(new Error('PG ' + res.statusCode + ' ' + (text || '').slice(0, 200)))
      })
    })
    req.on('error', reject)
    req.setTimeout(12000, function () { req.destroy(new Error('PG_TIMEOUT')) })
    if (data) req.write(data)
    req.end()
  })
}

function num(v) {
  const n = Number(v)
  return isNaN(n) ? 0 : n
}

/* ---------------- 软删除列探测 ----------------
   diet_foods.deleted 需要一条 ALTER TABLE 迁移（docs/migrations/001_diet_foods_deleted.sql）。
   没迁移前这里自动退化：删除走物理 DELETE、读取不带该列，老库照常可用，
   不会因为 select 了不存在的列而让整个同步链路 400。 */
var HAS_DELETED = null
var HAS_DELETED_AT = 0

async function hasDeleted() {
  var now = Date.now()
  if (HAS_DELETED !== null && now - HAS_DELETED_AT < 300000) return HAS_DELETED
  try {
    await pg('GET', '/diet_foods?select=fid,deleted&limit=1')
    HAS_DELETED = true
  } catch (e) {
    HAS_DELETED = false
  }
  HAS_DELETED_AT = Date.now()
  return HAS_DELETED
}

/* ---------------- 行 <-> 业务对象 ---------------- */

function foodRow(uid, f, withDeleted) {
  // 表里只有 kj 一列；入参若只带 kcal（种子数据），先折算成千焦再落库，
  // 避免换设备后按 4/4/9 重算导致热量漂移。
  var kj = Number(f.kj)
  if (!(kj > 0)) {
    var kc = Number(f.kcal)
    if (kc > 0) kj = Math.round(kc * 4.184)
  }
  var row = {
    uid: uid,
    fid: String(f.id),
    name: f.name || '',
    cat: f.cat || '其他',
    kj: kj > 0 ? kj : null,
    c: num(f.c),
    p: num(f.p),
    f: num(f.f),
    extra: Array.isArray(f.extra) ? f.extra : [],
    tip: f.tip || '',
    use_count: num(f.use),
    builtin: !!f.builtin
  }
  if (withDeleted) row.deleted = !!f.deleted
  return row
}

function dayRow(uid, date, rec) {
  rec = rec || {}
  var w = rec.weight
  var wn = (w === null || w === undefined || w === '') ? null : Number(w)
  return {
    uid: uid,
    date: String(date),
    items: rec.items || {},
    note: rec.note || '',
    weight: (wn === null || isNaN(wn)) ? null : wn
  }
}

/* ---------------- 读 ---------------- */

async function pullDays(uid) {
  var rows = await pg('GET', '/diet_days?uid=eq.' + enc(uid) + '&select=date,items,note,weight&limit=2000')
  var out = {}
  ;(rows || []).forEach(function (r) {
    var rec = { items: r.items || {}, note: r.note || '' }
    if (r.weight !== null && r.weight !== undefined) rec.weight = num(r.weight)
    out[r.date] = rec
  })
  return out
}

async function pullFoods(uid) {
  var has = await hasDeleted()
  var cols = 'fid,name,cat,kj,c,p,f,extra,tip,use_count,builtin' + (has ? ',deleted' : '')
  var rows = await pg('GET', '/diet_foods?uid=eq.' + enc(uid) + '&select=' + cols + '&limit=2000')
  return (rows || []).map(function (r) {
    var out = {
      id: r.fid, name: r.name, cat: r.cat,
      kj: (r.kj === null || r.kj === undefined) ? '' : num(r.kj),
      c: num(r.c), p: num(r.p), f: num(r.f),
      extra: Array.isArray(r.extra) ? r.extra : [],
      tip: r.tip || '', use: num(r.use_count), builtin: !!r.builtin
    }
    // 已删除的行照样返回：本地靠 deleted 过滤列表，历史记录还要靠它取名字与营养
    if (has) out.deleted = !!r.deleted
    return out
  })
}

async function pullProfile(uid) {
  var rows = await pg('GET', '/diet_profile?uid=eq.' + enc(uid) + '&select=nickname,avatar_url,goal,meta&limit=1')
  if (!rows || !rows.length) return null
  var r = rows[0]
  return {
    nickname: r.nickname || '',
    avatarUrl: r.avatar_url || '',
    goal: r.goal || null,
    meta: r.meta || null
  }
}

/* ---------------- 写 ---------------- */

async function putFood(uid, food) {
  if (!food || !food.id) throw new Error('BAD_FOOD')
  var has = await hasDeleted()
  await pg('POST', '/diet_foods?on_conflict=uid,fid', [foodRow(uid, food, has)], PREF)
  return true
}

// 批量写入：恢复默认食材用，避免逐条 222 次请求
async function putFoods(uid, foods) {
  var list = (foods || []).filter(function (f) { return f && f.id })
  if (!list.length) return 0
  var has = await hasDeleted()
  await pg('POST', '/diet_foods?on_conflict=uid,fid',
    list.map(function (f) { return foodRow(uid, f, has) }), PREF)
  return list.length
}

async function delFood(uid, id) {
  if (!id) throw new Error('BAD_ID')
  if (await hasDeleted()) {
    // 软删除：只置标记，保留行。历史记录里的条目本就有营养快照，不受影响。
    await pg('PATCH', '/diet_foods?uid=eq.' + enc(uid) + '&fid=eq.' + enc(id), { deleted: true })
  } else {
    // 库还没迁移：退回物理删除，功能不中断
    await pg('DELETE', '/diet_foods?uid=eq.' + enc(uid) + '&fid=eq.' + enc(id))
  }
  return true
}

// 清掉该用户名下 builtin=true 的历史行（老版本 129 条内置食物）。幂等，返回删除条数。
async function delBuiltinFoods(uid) {
  var rows = await pg('GET', '/diet_foods?uid=eq.' + enc(uid) + '&builtin=is.true&select=fid&limit=2000')
  var n = (rows || []).length
  if (n > 0) await pg('DELETE', '/diet_foods?uid=eq.' + enc(uid) + '&builtin=is.true')
  return n
}

async function putDay(uid, date, items, note, weight) {
  if (!date) throw new Error('BAD_DATE')
  var row = dayRow(uid, date, { items: items, note: note, weight: weight })
  await pg('POST', '/diet_days?on_conflict=uid,date', [row], PREF)
  return true
}

async function putProfile(uid, patch) {
  patch = patch || {}
  var row = { uid: uid }
  var has = false
  if (patch.goal !== undefined) { row.goal = patch.goal; has = true }
  if (patch.meta !== undefined) { row.meta = patch.meta; has = true }
  if (patch.nickname !== undefined) { row.nickname = String(patch.nickname || ''); has = true }
  if (patch.avatarUrl !== undefined) { row.avatar_url = String(patch.avatarUrl || ''); has = true }
  if (!has) return true
  await pg('POST', '/diet_profile?on_conflict=uid', [row], PREF)
  return true
}

// 全量快照覆盖（首次迁移 / 恢复备份 / 恢复内置食物库）：先清后写，保证"删掉的确实没了"
async function pushAll(uid, p) {
  p = p || {}
  await Promise.all([
    pg('DELETE', '/diet_days?uid=eq.' + enc(uid)),
    pg('DELETE', '/diet_foods?uid=eq.' + enc(uid))
  ])

  var tasks = []

  var prof = { uid: uid }
  if (p.goal) prof.goal = p.goal
  if (p.meta) prof.meta = p.meta
  prof.nickname = String(p.nickname || '')
  prof.avatar_url = String(p.avatarUrl || '')
  tasks.push(pg('POST', '/diet_profile?on_conflict=uid', [prof], PREF))

  var foods = (p.foods || []).filter(function (f) { return f && f.id })
  if (foods.length) {
    var has = await hasDeleted()
    tasks.push(pg('POST', '/diet_foods?on_conflict=uid,fid', foods.map(function (f) { return foodRow(uid, f, has) }), PREF))
  }

  var dates = Object.keys(p.days || {})
  if (dates.length) {
    var rows = dates.map(function (d) { return dayRow(uid, d, p.days[d]) })
    // 单次请求体不要太大，分批写
    for (var i = 0; i < rows.length; i += 200) {
      tasks.push(pg('POST', '/diet_days?on_conflict=uid,date', rows.slice(i, i + 200), PREF))
    }
  }

  await Promise.all(tasks)
  return true
}

/* ---------------- 入口 ---------------- */

exports.main = async function (event) {
  const wxContext = cloud.getWXContext()
  const uid = wxContext.OPENID || ''
  if (!uid) return { ok: false, error: 'NO_OPENID' }

  var op = event && event.op
  try {
    switch (op) {
      case 'pullDays':
        return { ok: true, data: await pullDays(uid) }
      case 'pullFoods':
        return { ok: true, data: await pullFoods(uid) }
      case 'pullProfile':
        return { ok: true, data: await pullProfile(uid) }
      case 'pullAll': {
        var r = await Promise.all([pullProfile(uid), pullDays(uid), pullFoods(uid)])
        return { ok: true, profile: r[0], days: r[1], foods: r[2] }
      }
      case 'putFood':
        return { ok: true, data: await putFood(uid, event.food) }
      case 'putFoods':
        return { ok: true, data: await putFoods(uid, event.foods) }
      case 'delFood':
        return { ok: true, data: await delFood(uid, event.id) }
      case 'delBuiltinFoods':
        return { ok: true, data: await delBuiltinFoods(uid) }
      case 'putDay':
        return { ok: true, data: await putDay(uid, event.date, event.items, event.note, event.weight) }
      case 'putProfile':
        return { ok: true, data: await putProfile(uid, event.patch) }
      case 'pushAll':
        return { ok: true, data: await pushAll(uid, event.payload) }
      default:
        return { ok: false, error: 'UNKNOWN_OP:' + op }
    }
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e).slice(0, 200) }
  }
}

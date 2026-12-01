// 登录云函数：拿 openid，并判断该用户云端是否已有数据（PostgreSQL 版）
const cloud = require('wx-server-sdk')
const https = require('https')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

const ENV_ID = process.env.CLOUDBASE_ENV_ID || process.env.TCB_ENV || 'cloud1-d0g54bgpf8705f783'
const API_KEY = process.env.DIET_DB_API_KEY || process.env.PG_API_KEY || ''
const BASE = 'https://' + ENV_ID + '.api.tcloudbasegateway.com/v1/rdb/rest'

function pgGet(path) {
  return new Promise(function (resolve, reject) {
    if (!API_KEY) return reject(new Error('NO_PG_KEY'))
    var u = new URL(BASE + path)
    var req = https.request({
      hostname: u.hostname,
      port: 443,
      path: u.pathname + u.search,
      method: 'GET',
      headers: {
        'Authorization': 'Bearer ' + API_KEY,
        'Accept': 'application/json'
      }
    }, function (res) {
      var chunks = []
      res.on('data', function (c) { chunks.push(c) })
      res.on('end', function () {
        var text = Buffer.concat(chunks).toString('utf8')
        if (res.statusCode >= 200 && res.statusCode < 300) {
          try { resolve(JSON.parse(text || '[]')) } catch (e) { resolve([]) }
          return
        }
        reject(new Error('PG ' + res.statusCode))
      })
    })
    req.on('error', reject)
    req.setTimeout(10000, function () { req.destroy(new Error('PG_TIMEOUT')) })
    req.end()
  })
}

exports.main = async function () {
  const wxContext = cloud.getWXContext()
  const openid = wxContext.OPENID || ''
  if (!openid) return { openid: '', hasCloudData: false }

  const uid = encodeURIComponent(openid)
  let hasCloudData = false
  let dbOk = true
  try {
    const days = await pgGet('/diet_days?uid=eq.' + uid + '&select=date&limit=1')
    const prof = await pgGet('/diet_profile?uid=eq.' + uid + '&select=uid&limit=1')
    hasCloudData = (days && days.length > 0) || (prof && prof.length > 0)
  } catch (e) {
    // 没配密钥或表还没建：按"无云端数据"处理，前端走本地优先
    hasCloudData = false
    dbOk = false
  }

  // dbOk=false 表示云端数据库这次没通（缺 API_KEY 或表不存在），
  // 前端据此区分「云端没数据」与「云端连不上」，后者提示本地受限模式。
  return { openid: openid, hasCloudData: hasCloudData, dbOk: dbOk }
}

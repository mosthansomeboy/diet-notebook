var S = require('../../../../utils/store.js')
var N = require('../../../../utils/nutri.js')
var D = require('../../../../utils/date.js')
var share = require('../../../../utils/share.js')

Page({
  data: {
    type: 'xlsx',
    busy: true,
    filePath: '',
    fileName: '',
    fileSize: '',
    summary: '',
    canPreview: false,
    fallback: false,
    errMsg: ''
  },

  /* ============ 分享（不配置则右上角「转发」置灰不可点） ============ */
  onShareAppMessage: function () {
    // 导出页属于中途流程，分享回首页
    return share.app()
  },
  onShareTimeline: function () {
    return share.timeline()
  },

  onLoad: function (q) {
    var type = (q && q.type === 'json') ? 'json' : 'xlsx'
    this.setData({ type: type })
    var self = this
    setTimeout(function () { self.run() }, 100)
  },

  run: function () {
    try {
      if (this.data.type === 'json') this.buildJson()
      else this.buildXlsx()
    } catch (e) {
      this.fail(e)
    }
  },

  /* ---------- JSON 备份 ---------- */
  buildJson: function () {
    var snap = S.snapshot()
    var text = JSON.stringify(snap)
    var days = Object.keys(snap.days || {}).length
    var foods = (snap.foods || []).length
    var name = 'diet_backup_' + D.today().replace(/-/g, '') + '.json'
    this.write(name, text, 'utf-8', false, days + ' 天记录 · ' + foods + ' 个自建食物')
  },

  /* ---------- Excel ---------- */
  buildXlsx: function () {
    var sheets = buildSheets()
    var name = 'diet_' + D.today().replace(/-/g, '') + '.xlsx'
    var summary = (sheets[0].aoa.length - 1) + ' 条明细'

    var XLSX = null
    try { XLSX = require('../../libs/xlsx.mini.min.js') } catch (e) { XLSX = null }

    if (XLSX && XLSX.utils) {
      try {
        var wb = XLSX.utils.book_new()
        sheets.forEach(function (s) {
          XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(s.aoa), s.name)
        })
        var b64 = XLSX.write(wb, { bookType: 'xlsx', type: 'base64' })
        this.write(name, b64, 'base64', true, summary)
        return
      } catch (e) {
        // 落到 CSV 兜底
      }
    }
    this.buildCsv(sheets)
  },

  buildCsv: function (sheets) {
    var lines = []
    sheets.forEach(function (s) {
      lines.push('# ' + s.name)
      s.aoa.forEach(function (row) {
        lines.push(row.map(csvCell).join(','))
      })
      lines.push('')
    })
    var name = 'diet_' + D.today().replace(/-/g, '') + '.csv'
    this.setData({ fallback: true })
    this.write(name, '\uFEFF' + lines.join('\r\n'), 'utf-8', false, '已降级为 CSV')
  },

  /* ---------- 写文件 ---------- */
  write: function (name, data, encoding, canPreview, summary) {
    var self = this
    var filePath = wx.env.USER_DATA_PATH + '/' + name
    wx.getFileSystemManager().writeFile({
      filePath: filePath,
      data: data,
      encoding: encoding,
      success: function () {
        var size = ''
        try {
          size = (wx.getFileSystemManager().statSync(filePath).size / 1024).toFixed(1) + ' KB'
        } catch (e) { size = '' }
        self.setData({
          busy: false,
          filePath: filePath,
          fileName: name,
          fileSize: size,
          summary: summary || '',
          canPreview: !!canPreview
        })
      },
      fail: function (e) { self.fail(e) }
    })
  },

  fail: function (e) {
    this.setData({
      busy: false,
      errMsg: String((e && (e.errMsg || e.message)) || e || '')
    })
  },

  preview: function () {
    var fp = this.data.filePath
    if (!fp) return
    wx.openDocument({
      filePath: fp,
      fileType: fp.split('.').pop(),
      showMenu: true,
      fail: function () {
        wx.showToast({ title: '预览失败，可分享后再打开', icon: 'none' })
      }
    })
  },

  share: function () {
    var fp = this.data.filePath
    if (!fp) return
    wx.shareFileMessage({
      filePath: fp,
      fileName: this.data.fileName,
      fail: function () {
        wx.showToast({ title: '已取消分享', icon: 'none' })
      }
    })
  },

  back: function () { wx.navigateBack() }
})

/* ---------- 组装表格数据 ---------- */
function buildSheets() {
  var detail = [['日期', '星期', '餐次', '食物', '克重(g)', '碳水(g)', '蛋白(g)', '脂肪(g)', '热量(kcal)']]
  var daily = [['日期', '星期', '记录条数', '碳水(g)', '蛋白(g)', '脂肪(g)', '热量(kcal)', '体重(kg)', '较前次(kg)']]
  var weight = [['日期', '星期', '体重(kg)', '较前次(kg)']]

  var prevW = null
  S.allDates().forEach(function (date) {
    var rec = S.getDay(date)
    // items 的 key 是餐次 id（bf/lu/di/sn…），导出的表格要写用户看得懂的餐名
    var mealName = {}
    S.getMeals(date).forEach(function (m) { mealName[m.id] = m.type })
    var tc = 0, tp = 0, tf = 0, cnt = 0
    Object.keys(rec.items || {}).forEach(function (meal) {
      ;(rec.items[meal] || []).forEach(function (e) {
        var nut = N.calcFoodIntake(e)
        tc += nut.c; tp += nut.p; tf += nut.f; cnt++
        detail.push([date, D.dowName(date), mealName[meal] || meal, e.name, e.g, nut.c, nut.p, nut.f, nut.kcal])
      })
    })

    var w = S.getWeight(date)
    var wChg = ''
    if (w !== null) {
      if (prevW !== null) wChg = Math.round((w - prevW) * 10) / 10
      weight.push([date, D.dowName(date), w, wChg])
      prevW = w
    }

    if (cnt > 0 || w !== null) {
      daily.push([
        date, D.dowName(date), cnt,
        N.r1(tc), N.r1(tp), N.r1(tf), Math.round(N.kcal(tc, tp, tf)),
        w === null ? '' : w,
        (w === null || wChg === '') ? '' : wChg
      ])
    }
  })

  var foods = [['名称', '分类', '碳水(g/100g)', '蛋白(g/100g)', '脂肪(g/100g)', '每100g能量(kJ)', '每100g热量(kcal)', '常见份量']]
  S.getFoods().forEach(function (f) {
    var kj = Number(f.kj) > 0 ? Math.round(Number(f.kj)) : N.kjFromMacros(f.c, f.p, f.f)
    foods.push([f.name, f.cat, f.c, f.p, f.f, kj, N.kcalOf(f), f.tip || ''])
  })

  return [
    { name: '明细', aoa: detail },
    { name: '每日汇总', aoa: daily },
    { name: '体重', aoa: weight },
    { name: '食物库', aoa: foods }
  ]
}

function csvCell(v) {
  var s = (v === null || v === undefined) ? '' : String(v)
  if (/[",\n\r]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"'
  return s
}

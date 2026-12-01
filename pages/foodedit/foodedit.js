var S = require('../../utils/store.js')
var C = require('../../utils/cloud.js')
var N = require('../../utils/nutri.js')
var DB = require('../../utils/footdb.js')
var share = require('../../utils/share.js')
Page({
  data: {
    isNew: true,
    ro: false,              // true = 预置食材，只读
    deleted: false,         // true = 该食物已被软删除，保存后恢复
    cats: DB.CATS,
    catIdx: 0,
    raw: '',
    taPlaceholder: '把包装背面的营养成分表粘进来，例如：\n每100g 能量 268kJ 碳水化合物 4.8g 蛋白质 3.0g 脂肪 3.2g 钠 120mg',
    perKcal: 0,
    energySrc: '推算',      // 推算 = 由三大营养素算；标签 = 用包装上的能量
    extraOpen: false,
    extra: [],          // [{n,v,u}]
    // ========== 修改1：新建默认空字符串，不默认0 ==========
    f: { id: '', name: '', cat: '其他', kj: '', c: '', p: '', f: '', tip: '' }
  },
  /* ============ 分享（不配置则右上角「转发」置灰不可点） ============ */
  onShareAppMessage: function () {
    // 编辑页属于中途流程，分享回首页
    return share.app()
  },
  onShareTimeline: function () {
    return share.timeline()
  },

  onLoad: function (q) {
    var cats = DB.CATS
    // 输入中的临时值：只存在实例上，不进 data，避免 setData 触发 value 重新下发
    this._draft = {}
    this._exDraft = {}
    if (q.id) {
      var food = S.findFood(q.id)
      if (!food) {
        wx.showToast({ title: '该食物已从食物库删除', icon: 'none' })
        setTimeout(function () { wx.navigateBack() }, 800)
        return
      }
      var kj = (food.kj === undefined || food.kj === null) ? '' : food.kj
      var f = {
        id: food.id, name: food.name, cat: food.cat,
        kj: kj, kcal: food.kcal || 0,
        c: food.c, p: food.p, f: food.f, tip: food.tip || ''
      }
      var ex = (food.extra || []).map(function (x) {
        return { n: x.n || '', v: String(x.v === undefined ? '' : x.v), u: x.u || 'mg' }
      })
      // 所有食物现在都可编辑：原预置食材（builtin）只读模式已废弃，ro 恒为 false
      var ro = false
      this.setData({
        isNew: false,
        ro: ro,
        deleted: !!food.deleted,
        f: f,
        extra: ex,
        extraOpen: false,
        catIdx: Math.max(0, cats.indexOf(food.cat)),
        perKcal: N.kcalOf(f),
        energySrc: ro ? 'USDA' : (Number(f.kj) > 0 ? '标签' : '推算')
      })
      wx.setNavigationBarTitle({ title: ro ? food.name + '（预置）' : food.name })
    } else {
      this.setData({
        isNew: true,
        catIdx: cats.indexOf('其他') >= 0 ? cats.indexOf('其他') : 0,
        perKcal: 0,
        energySrc: '推算'
      })
    }
  },
  onName: function (e) {
    this.setData({ 'f.name': e.detail.value })
  },
  onTip: function (e) {
    this.setData({ 'f.tip': e.detail.value })
  },
  onCat: function (e) {
    var idx = Number(e.detail.value)
    this.setData({ catIdx: idx, 'f.cat': this.data.cats[idx] })
  },
  // 四个主卡共用（能量/碳水/脂肪/蛋白质）
  // 输入过程中这里 **一次 setData 都不做**：
  // 部分基础库在 input 聚焦时只要有 setData（哪怕改的是别的字段），就会把 value 重新下发一次，
  // 输入框里的内容随即被打回 data 里的旧值。所以派生显示（每100g热量）也挪到失焦时再算。
  onNum: function (e) {
    var k = e.currentTarget.dataset.k
    if (!k) return
    this._draft = this._draft || {}
    this._draft[k] = e.detail.value
  },
  // 输入结束（失焦 / 点键盘「完成」）才一次性写回：值 + 派生热量
  onNumBlur: function (e) {
    var k = e.currentTarget.dataset.k
    if (!k) return
    var v = e.detail.value
    delete this._draft[k]
    var f = Object.assign({}, this.data.f)
    f[k] = v
    var kcal = N.kcalOf(f)
    var src = Number(f.kj) > 0 ? '标签' : '推算'
    if (String(this.data.f[k]) === String(v) &&
        kcal === this.data.perKcal && src === this.data.energySrc) return
    var patch = {}
    patch['f.' + k] = v
    patch.perKcal = kcal
    patch.energySrc = src
    this.setData(patch)
  },
  /* ---------------- 微量元素 ---------------- */
  toggleExtra: function () {
    this.setData({ extraOpen: !this.data.extraOpen })
  },
  addExtra: function () {
    var ex = this.data.extra.concat([{ n: '', v: '', u: 'mg' }])
    this.setData({ extra: ex, extraOpen: true })
  },
  // 微量元素同理：输入中只记草稿，blur 再按 extra[i].k 路径写回
  onExtra: function (e) {
    var i = Number(e.currentTarget.dataset.i)
    var k = e.currentTarget.dataset.k
    this._exDraft = this._exDraft || {}
    this._exDraft[i + '_' + k] = e.detail.value
  },
  onExtraBlur: function (e) {
    var i = Number(e.currentTarget.dataset.i)
    var k = e.currentTarget.dataset.k
    if (!k) return
    var v = e.detail.value
    delete this._exDraft[i + '_' + k]
    var patch = {}
    patch['extra[' + i + '].' + k] = v
    this.setData(patch)
  },
  delExtra: function (e) {
    var i = Number(e.currentTarget.dataset.i)
    var ex = this.data.extra.slice()
    ex.splice(i, 1)
    this._exDraft = {}   // 索引整体前移，旧草稿作废
    this.setData({ extra: ex })
  },
  // 把「data 已确认值」和「输入中的草稿」合成一份最新快照
  collectF: function () {
    var f = Object.assign({}, this.data.f)
    var d = this._draft || {}
    Object.keys(d).forEach(function (k) { f[k] = d[k] })
    return f
  },
  onRaw: function (e) {
    this.setData({ raw: e.detail.value })
  },
  // 拍照 / 选图 → 压缩转 base64 → 云函数 OCR → 复用文本解析回填
  // 说明：这个云环境是 PostgreSQL 模式，传统云存储不可用，所以图片直接随请求传给云函数
  chooseAndOcr: function () {
    var self = this
    if (!C.configured()) {
      wx.showToast({ 
        title: '暂未开通拍照识别', 
        icon: 'none',
        duration: 2000
      })
      return
    }
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sizeType: ['compressed'],
      sourceType: ['album', 'camera'],
      success: function (res) {
        var fp = res.tempFiles[0].tempFilePath
        wx.showLoading({ title: '识别中…', mask: true })
        // 先压到质量 45 再传：不压的话 base64 经常超过 700KB，会被 readAndOcr 直接拦掉
        wx.compressImage({
          src: fp,
          quality: 45,
          success: function (c) { self.readAndOcr(c.tempFilePath) },
          fail: function () { self.readAndOcr(fp) }
        })
      }
    })
  },
  
  readAndOcr: function (fp) {
    var self = this
    wx.getFileSystemManager().readFile({
      filePath: fp,
      encoding: 'base64',
      success: function (r) {
        var b64 = r.data || ''
        if (b64.length > 700 * 1024) {
          wx.hideLoading()
          wx.showToast({ title: '图片太大，请靠近一点重拍', icon: 'none' })
          return
        }
        C.callOcr(b64).then(function (res) {
          wx.hideLoading()
          if (!res || !res.ok) {
            // 把真实原因带出来，别再一句"识别失败"糊弄
            var msg = '识别失败'
            if (res && res.error === 'NO_CREDENTIAL') msg = '云端未配置 OCR 密钥'
            else if (res && res.error === 'NO_CLOUD') msg = '未连接云端'
            else if (res && res.error === 'NO_IMAGE') msg = '没取到图片数据，请重试'
            else if (res && res.error === 'IMAGE_TOO_SMALL') msg = '图片太小，请重拍'
            // 云函数带回来的中文排查提示优先显示，比赤裸的 AuthFailure 好懂
            else if (res && res.hint) msg = res.hint
            else if (res && res.message) msg = '识别失败：' + res.message
            else if (res && res.error) msg = '识别失败：' + res.error
            console.log('[ocr]', res)
            wx.showModal({ title: '识别没成功', content: msg, showCancel: false })
            return
          }
          self.setData({ raw: res.text || '' })
          self.doParse()
        }).catch(function (err) {
          wx.hideLoading()
          var m = (err && (err.errMsg || err.message)) || '未知错误'
          console.log('[ocr] reject', err)
          wx.showModal({ title: '识别没成功', content: '调用云函数失败：' + m, showCancel: false })
        })
      },
      fail: function () {
        wx.hideLoading()
        wx.showToast({ title: '读取图片失败', icon: 'none' })
      }
    })
  },
  // 粘贴的成分表文本 → 自动提取每100g的营养素
  doParse: function () {
    var res = N.parseTable(this.data.raw)
    if (!res) {
      wx.showToast({ title: '没识别到，请手填', icon: 'none' })
      return
    }
    var f = this.collectF()
    this._draft = {}
    if (res.c !== null) f.c = res.c
    if (res.p !== null) f.p = res.p
    if (res.f !== null) f.f = res.f
    if (res.kj !== null && res.kj > 0) f.kj = res.kj
    var ex = this.mergedExtra()
    this._exDraft = {}
    ;(res.extra || []).forEach(function (it) {
      for (var i = 0; i < ex.length; i++) {
        if (ex[i].n === it.n) return
      }
      ex.push(it)
    })
    this.setData({
      f: f,
      extra: ex,
      extraOpen: ex.length > 0,
      perKcal: N.kcalOf(f),
      energySrc: Number(f.kj) > 0 ? '标签' : '推算'
    })
    wx.showToast({ title: '已识别并填入', icon: 'none' })
  },
  // 预置食材只读，想改成自己的版本就复制一份（热量按 4.184 换成 kJ 存下去，不丢精度）
  copyAsMine: function () {
    var f = this.collectF()
    var kcal = Number(f.kcal) || N.kcalOf(f)
    var nf = {
      id: S.newId(),
      name: f.name + '（我的）',
      cat: f.cat || '其他',
      kj: Number(f.kj) > 0 ? f.kj : (kcal > 0 ? Math.round(kcal * 4.184) : ''),
      c: f.c, p: f.p, f: f.f,
      extra: [], tip: f.tip || '', use: 0, builtin: false
    }
    S.upsertFood(nf)
    wx.showToast({ title: '已复制到我的食物', icon: 'success' })
    setTimeout(function () { wx.navigateBack() }, 800)
  },

  save: function () {
    var f = this.collectF()
    var name = String(f.name || '').trim()
    if (!name) {
      wx.showToast({ title: '请填食物名称', icon: 'none' })
      return
    }

    // 非空非负校验：空值按 0，非数字与负数直接拒绝，不再静默归零
    var kjv = toNum(f.kj), cv = toNum(f.c), pv = toNum(f.p), fv = toNum(f.f)
    var nums = [[kjv, '能量'], [cv, '碳水'], [pv, '蛋白质'], [fv, '脂肪']]
    for (var i = 0; i < nums.length; i++) {
      if (isNaN(nums[i][0])) {
        wx.showToast({ title: nums[i][1] + '要填数字', icon: 'none' })
        return
      }
      if (nums[i][0] < 0) {
        wx.showToast({ title: nums[i][1] + '不能为负数', icon: 'none' })
        return
      }
    }
    // 能量取整（kJ）；三大营养素保留 1 位小数
    kjv = Math.round(kjv)
    cv = N.r1(cv)
    pv = N.r1(pv)
    fv = N.r1(fv)

    var extra = this.cleanExtra()
    var tip = String(f.tip || '').trim()
    var self = this

    var commit = function () {
      var saved
      if (self.data.isNew) {
        saved = S.upsertFood({
          id: S.newId(), name: name, cat: f.cat,
          kj: kjv > 0 ? kjv : '',
          c: cv, p: pv, f: fv,
          extra: extra,
          tip: tip,
          use: 1, builtin: false
        })
      } else {
        var old = S.findFood(f.id) || {}
        saved = S.upsertFood({
          id: f.id, name: name, cat: f.cat,
          kj: kjv > 0 ? kjv : '',
          c: cv, p: pv, f: fv,
          extra: extra,
          tip: tip,
          use: old.use || 0,
          deleted: false,          // 编辑已删除的食物等于恢复它
          builtin: false
        })
      }
      wx.showToast({ title: '已保存', icon: 'success' })
      var pages = getCurrentPages()
      var prev = pages[pages.length - 2]
      wx.navigateBack()
      if (prev && prev.onFoodSaved) prev.onFoodSaved(saved)
    }

    // 能量与三大营养素对不上时只警告、不阻断（纤维、糖醇会造成合理偏差）
    var chk = N.validateFoodData({ kj: kjv, c: cv, p: pv, f: fv, extra: extra })
    if (chk.level === 'warn') {
      wx.showModal({
        title: '成分表对不上',
        content: chk.msg + '。热量按碳水×4＋蛋白×4＋脂肪×9 反算，与填写的能量差得比较多。仍要保存吗？',
        confirmText: '仍要保存',
        cancelText: '再检查',
        confirmColor: '#B0602F',
        success: function (r) { if (r.confirm) commit() }
      })
      return
    }
    commit()
  },
  mergedExtra: function () {
    var ex = (this.data.extra || []).map(function (x) { return Object.assign({}, x) })
    var d = this._exDraft || {}
    Object.keys(d).forEach(function (key) {
      var p = key.split('_')
      var i = Number(p[0])
      var k = p[1]
      if (ex[i]) ex[i][k] = d[key]
    })
    return ex
  },
  cleanExtra: function () {
    var out = []
    this.mergedExtra().forEach(function (x) {
      var n = String(x.n || '').trim()
      if (!n) return
      out.push({ n: n, v: String(x.v === undefined ? '' : x.v).trim(), u: String(x.u || '').trim() })
    })
    return out
  },
  del: function () {
    var f = this.data.f
    wx.showModal({
      title: '删除「' + f.name + '」',
      content: '食物库里会移除；已记录的餐食保留当前数值，不再跟随更新',
      confirmColor: '#B0602F',
      success: function (r) {
        if (!r.confirm) return
        S.removeFood(f.id)
        var pages = getCurrentPages()
        var prev = pages[pages.length - 2]
        wx.navigateBack()
        if (prev && prev.onFoodSaved) prev.onFoodSaved(null)
      }
    })
  }
})
// 空值按 0，非数字返回 NaN 交给上层拒绝；不再把负数静默归零
function toNum(v) {
  var s = String(v === undefined || v === null ? '' : v).trim()
  if (s === '') return 0
  return Number(s)
}

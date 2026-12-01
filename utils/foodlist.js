// 食物库与添加食物共用的「过滤 + 排序」。
// 返回全量有序数组，分页由调用方自己切片，picker 可以直接取全量。
var FZ = require('./fuzzy.js')
var N = require('./nutri.js')

function toView(f) {
  return {
    id: f.id, name: f.name, cat: f.cat,
    c: f.c, p: f.p, f: f.f,
    tip: f.tip,
    use: f.use || 0,
    builtin: !!f.builtin,
    src: f.src || '',
    kj: f.kj || 0
  }
}

/**
 * all: 已过滤软删除的食物列表
 * opt: { kw, cur, sort, asc }
 *   cur: '常用' | '全部' | 分类名
 *   sort: 'name' | 'kcal' | 'use'（只在非「常用」时生效）
 *   asc: 布尔
 */
function build(all, opt) {
  opt = opt || {}
  var kw = (opt.kw || '').trim().toLowerCase()
  var cur = opt.cur || '全部'
  var view = (all || []).map(toView)
  var list

  if (kw) {
    // 有搜索词：跳过分类，直接在全部食物里搜（中文 + 全拼 + 首字母）
    list = view.filter(function (f) { return FZ.match(f, kw) })
  } else if (cur === '常用') {
    var used = view.filter(function (f) { return f.use > 0 })
    if (used.length) {
      list = used.sort(function (a, b) { return b.use - a.use }).slice(0, 40)
    } else {
      // 新用户还没有使用记录时，「常用」不能是空的，先给前 12 条
      list = view.slice(0, 12)
    }
  } else if (cur !== '全部') {
    list = view.filter(function (f) { return f.cat === cur })
  } else {
    list = view.slice()
  }

  // 「常用」本身就是按使用次数排的，不再二次排序
  if (cur !== '常用' && opt.sort) {
    var key = opt.sort
    var asc = opt.asc !== false
    if (key === 'name') {
      list.sort(function (a, b) {
        return asc ? a.name.localeCompare(b.name, 'zh') : b.name.localeCompare(a.name, 'zh')
      })
    } else {
      var getVal = key === 'kcal' ? N.kcalOf : function (f) { return f.use || 0 }
      list.sort(function (a, b) {
        var va = getVal(a), vb = getVal(b)
        return asc ? va - vb : vb - va
      })
    }
  }
  return list
}

module.exports = { build: build }

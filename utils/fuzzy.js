// 拼音搜索：中文名 / 全拼 / 首字母 三重匹配
// 依赖 pinyin-pro（项目根 node_modules，需在微信开发者工具「工具→构建 npm」）
const { pinyin } = require('pinyin-pro')

// 拼音结果缓存：同一食物名只算一次，避免滚动/重复搜索卡顿
const cache = {}
function getPy(name) {
  if (cache[name]) return cache[name]
  let py = '', ab = ''
  try {
    py = pinyin(name, { toneType: 'none', type: 'array' }).join('').toLowerCase()
    ab = pinyin(name, { pattern: 'first', toneType: 'none', type: 'array' }).join('').toLowerCase()
  } catch (e) {}
  cache[name] = { py: py, ab: ab }
  return cache[name]
}

// item: { name }  kw: 搜索框输入。返回 true 表示命中
function match(item, kw) {
  var k = String(kw || '').trim().toLowerCase()
  if (!k) return true
  var name = String(item && item.name || '').toLowerCase()
  if (name.indexOf(k) >= 0) return true            // 中文模糊匹配
  // 输入为纯字母/数字时才走拼音，避免中文输入被拼音误判
  if (/^[a-z0-9]+$/i.test(k)) {
    var r = getPy(item && item.name || '')
    if (r.py.indexOf(k) >= 0) return true          // 全拼：jirou / jixiong
    if (r.ab.indexOf(k) >= 0) return true          // 首字母：jr / jxr
  }
  return false
}

module.exports = { match: match, getPy: getPy }

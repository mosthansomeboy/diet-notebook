// 体重单位换算：只影响显示与输入，底层永远存 kg
var S = require('./store.js')

function isJin() {
  return S.getUser().weightUnit === 'jin'
}

function label() {
  return isJin() ? '斤' : 'kg'
}

// kg → 界面上显示的值
function toDisp(kg) {
  var n = Number(kg) || 0
  return Math.round((isJin() ? n * 2 : n) * 10) / 10
}

// 界面输入的值 → kg（落库前必须调用它）
function fromDisp(v) {
  var n = Number(v) || 0
  return Math.round((isJin() ? n / 2 : n) * 10) / 10
}

// 显示用字符串
function fmt(kg) {
  return String(toDisp(kg))
}

// 体重差值：传入 kg 差，返回取绝对值后的显示字符串
function diff(kgDelta) {
  return String(toDisp(Math.abs(Number(kgDelta) || 0)))
}

module.exports = {
  isJin: isJin,
  label: label,
  toDisp: toDisp,
  fromDisp: fromDisp,
  fmt: fmt,
  diff: diff
}

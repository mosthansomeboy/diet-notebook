// 键盘高度订阅：全局只挂一个监听，允许多个页面/组件同时订阅
// 用法：
//   var kb = require('./kb.js')
//   this._unKb = kb.watch(function (h) { self.setData({ kb: h }) })
//   // 页面 onUnload / 组件 detached 里： this._unKb && this._unKb()
var height = 0
var subs = []
var listening = false
var last = -1

function onChange(res) {
  var h = (res && res.height) || 0
  if (h === last) return
  last = h
  height = h
  for (var i = 0; i < subs.length; i++) {
    try { subs[i](h) } catch (e) { }
  }
}

function onOff() {
  if (subs.length === 0 && listening) {
    listening = false
    last = -1
    try { wx.offKeyboardHeightChange && wx.offKeyboardHeightChange(onChange) } catch (e) { }
  }
}

function watch(cb) {
  if (typeof cb !== 'function') return function () { }
  subs.push(cb)
  if (!listening) {
    listening = true
    try { wx.onKeyboardHeightChange(onChange) } catch (e) { }
  }
  // 立即回放当前高度，避免弹层打开时状态不一致
  try { cb(height) } catch (e) { }

  var off = false
  return function () {
    if (off) return
    off = true
    var i = subs.indexOf(cb)
    if (i >= 0) subs.splice(i, 1)
    onOff()
  }
}

module.exports = {
  watch: watch,
  height: function () { return height }
}

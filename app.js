var S = require('./utils/store.js')
var C = require('./utils/cloud.js')

App({
  globalData: {
    jumpDate: '',   // 日历页跳转过来的日期
    ready: false,   // 云数据是否就绪（登录/拉取完成）
    authP: null     // bootstrap 的 Promise，登录页用它等 openid
  },
  onLaunch: function () {
    S.init()          // 同步加载本地缓存，首屏快、离线可用
    // 云 SDK 初始化必须与登录解耦：wx.cloud.init 只是本地初始化（不发起登录、不写数据），
    // 但 callFunction 之前必须调它，否则控制台/调试器里直接调用会报
    //「Cloud API isn't enabled, please call wx.cloud.init」。
    // 原来只有已登录时 bootstrap() 里才 init，guest 状态（含刚进调试器）永远是未初始化。
    C.initCloud()
    var app = this
    // 只有已登录才自动启动云同步（登录 + 拉取/迁移）。
    // 未登录（guest）不做任何静默登录：等登录页用户手动点「进入」再走登录流程。
    if (S.isAuthed()) {
      app.globalData.authP = S.bootstrap()   // 异步：登录拿 openid → 迁移/拉取 → 就绪
      S.onReady(function () {
        app.globalData.ready = true
      })
    }
  }
})

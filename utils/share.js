/**
 * 统一分享配置（转发给朋友 / 分享到朋友圈）
 *
 * 背景：微信小程序默认关闭页面转发能力。页面 JS 中没有 onShareAppMessage 时，
 * 右上角菜单里的「转发给朋友」是置灰不可点的；「分享到朋友圈」同理需要 onShareTimeline。
 * 所以转发能力必须逐页声明，这里集中维护文案与落地页，页面只做一层浅封装，
 * 避免文案散落在 7 个文件里各写一份。
 */

// 默认落地页：tabBar 首页。分享路径必须以 / 开头，且不能带 tabBar 页专属跳转参数
var HOME = '/pages/index/index'
var DEFAULT_TITLE = '食卡日记 · 3 秒记下今天吃了什么'

/**
 * 生成「转发给朋友」的 onShareAppMessage 返回值
 * @param {{title?: string, path?: string, imageUrl?: string}} [opt]
 *   标题、落地页路径、自定义封面（可选，不传则微信自动截取页面首屏）
 * @returns {{title: string, path: string, imageUrl?: string}}
 */
function app(opt) {
  opt = opt || {}
  var ret = {
    title: opt.title || DEFAULT_TITLE,
    // 不指定 path 时一律回首页：从中途页面（添加食物、编辑食物）分享回首页，体验更好
    path: opt.path || HOME
  }
  // 只有显式给了封面才带上 imageUrl，避免返回 undefined 字段
  if (opt.imageUrl) ret.imageUrl = opt.imageUrl
  return ret
}

/**
 * 生成「分享到朋友圈」的 onShareTimeline 返回值
 * 注意：onShareTimeline 不支持 path，只能通过 query 拼在当前页面路径之后
 * @param {{title?: string, query?: string, imageUrl?: string}} [opt]
 * @returns {{title: string, query?: string, imageUrl?: string}}
 */
function timeline(opt) {
  opt = opt || {}
  var ret = { title: opt.title || DEFAULT_TITLE }
  if (opt.query) ret.query = opt.query
  if (opt.imageUrl) ret.imageUrl = opt.imageUrl
  return ret
}

module.exports = {
  app: app,
  timeline: timeline,
  HOME: HOME,
  DEFAULT_TITLE: DEFAULT_TITLE
}

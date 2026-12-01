/**
 * 应用外壳静态校验：自定义 TabBar（居中 AI 入口）+ 层级 + 键盘避让 + 旧入口清理
 *
 * 覆盖：
 *  1. app.json 启用自定义 tabBar，4 个原生项仍在
 *  2. custom-tab-bar 四件套齐全，5 个槽位顺序正确，中间槽绑定 onAi
 *  3. 四个 Tab 页恢复原生导航、无 ai-bar 残留、已加底部留白、onShow 同步选中态
 *  4. 旧入口（我的页卡片）三处代码彻底移除
 *  5. 层级：sheet(600) > tabBar(500) > 页面内容；ai-bar / utils/nav 引用为 0
 *  6. 键盘避让：ai-chat 自带 keyboardAware，textarea 关闭 adjust-position
 *
 * 用法：node tools/check-shell.js
 */
var fs = require('fs')
var path = require('path')

var ROOT = path.join(__dirname, '..')
var failures = []

function assert(cond, msg) {
  if (cond) {
    console.log('  PASS ' + msg)
  } else {
    failures.push(msg)
    console.log('  FAIL ' + msg)
  }
}

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8')
}

function exists(rel) {
  return fs.existsSync(path.join(ROOT, rel))
}

function json(rel) {
  return JSON.parse(read(rel))
}

function walk(dir, out) {
  out = out || []
  fs.readdirSync(dir).forEach(function (f) {
    if (f === 'node_modules' || f === 'miniprogram_npm' || f === '.git') return
    var p = path.join(dir, f)
    var st = fs.statSync(p)
    if (st.isDirectory()) walk(p, out)
    else out.push(p)
  })
  return out
}

/* ---------- 1. tabBar 配置 ---------- */
console.log('tabBar 配置')
var app = json('app.json')
assert(app.tabBar && app.tabBar.custom === true, 'app.json 启用 tabBar.custom')
assert(app.tabBar.list.length === 4, '原生 list 仍保留 4 项（自定义栏需要它做路由映射）')
assert(app.pages.indexOf('pages/ai/ai') >= 0, 'pages/ai 仍注册（全屏形态保留）')

/* ---------- 2. custom-tab-bar 四件套 ---------- */
console.log('自定义 TabBar')
;['index.js', 'index.json', 'index.wxml', 'index.wxss'].forEach(function (f) {
  assert(exists('custom-tab-bar/' + f), 'custom-tab-bar/' + f + ' 存在')
})
var tbJson = json('custom-tab-bar/index.json')
assert(tbJson.component === true, 'custom-tab-bar 声明 component: true')
assert(tbJson.usingComponents && tbJson.usingComponents.sheet && tbJson.usingComponents['ai-chat'], '抽屉组件已注册')

var tbWxml = read('custom-tab-bar/index.wxml')
var labels = ['今日', '食物库', '食小卡', '记录', '我的']
var pos = labels.map(function (t) { return tbWxml.indexOf(t) })
assert(pos.every(function (p) { return p >= 0 }), '5 个槽位文案齐全')
assert(pos[0] < pos[1] && pos[1] < pos[2] && pos[2] < pos[3] && pos[3] < pos[4], '槽位顺序：今日 / 食物库 / 食小卡 / 记录 / 我的')
assert(tbWxml.indexOf('bindtap="onAi"') >= 0, '中间槽位绑定 onAi')
assert(tbWxml.indexOf('keyboardAware="{{false}}"') >= 0, '抽屉不重复做键盘避让（由 sheet 上抬）')

var tbJs = read('custom-tab-bar/index.js')
assert(tbJs.indexOf('wx.switchTab') >= 0, '普通槽位用 wx.switchTab 切页')
assert(tbJs.indexOf('kb.watch') >= 0, '抽屉监听键盘高度')
assert(/lift:\s*kbH/.test(tbJs), '抽屉按键盘高度整体上抬')

/* ---------- 3. 四个 Tab 页 ---------- */
console.log('Tab 页')
var TABS = { index: 0, foods: 1, calendar: 2, mine: 3 }
Object.keys(TABS).forEach(function (p) {
  var cfg = json('pages/' + p + '/' + p + '.json')
  assert(!cfg.navigationStyle, p + ' 已恢复原生导航（无 navigationStyle）')
  assert(!(cfg.usingComponents && cfg.usingComponents['ai-bar']), p + ' 无 ai-bar 注册')

  var wxml = read('pages/' + p + '/' + p + '.wxml')
  assert(wxml.trim().indexOf('<view class="page">') === 0, p + ' 首节点回到 .page')
  assert(wxml.indexOf('ai-bar') < 0, p + ' wxml 无 ai-bar 节点')

  var wxss = read('pages/' + p + '/' + p + '.wxss')
  assert(wxss.indexOf('自定义 tabBar') >= 0 && /padding-bottom:\s*calc\(120rpx/.test(wxss), p + ' 已留出底部导航空间')

  var js = read('pages/' + p + '/' + p + '.js')
  assert(new RegExp('syncTabBar\\(' + TABS[p] + '\\)').test(js), p + ' onShow 同步选中态为 ' + TABS[p])
})

/* ---------- 4. 旧入口清理 ---------- */
console.log('旧入口清理')
var mw = read('pages/mine/mine.wxml')
var mj = read('pages/mine/mine.js')
var ms = read('pages/mine/mine.wxss')
assert(mw.indexOf('食小卡') < 0 && mw.indexOf('aientry') < 0, '我的页已移除 AI 入口卡片')
assert(mj.indexOf('openAi') < 0, '我的页已移除 openAi 方法')
assert(!/\.aientry|\.aiinfo|\.aititle|\.aisub|\.aigo/.test(ms), '我的页已移除入口样式')

/* ---------- 5. 层级与残留 ---------- */
console.log('层级与残留')
var sheetCss = read('components/sheet/sheet.wxss')
var tbCss = read('custom-tab-bar/index.wxss')
var zSheet = Number((sheetCss.match(/\.sm-mask\s*\{[^}]*z-index:\s*(\d+)/) || [])[1])
var zTb = Number((tbCss.match(/\.tb\s*\{[^}]*z-index:\s*(\d+)/) || [])[1])
assert(zSheet > zTb && zTb > 0, '抽屉 z-index(' + zSheet + ') > tabBar(' + zTb + ')')
assert(!exists('components/ai-bar'), 'components/ai-bar 已删除')
assert(!exists('utils/nav.js'), 'utils/nav.js 已删除')

var hits = []
walk(ROOT).forEach(function (f) {
  if (/\.(js|json|wxml|wxss)$/.test(f) && f.indexOf(path.join(ROOT, 'tools')) !== 0) {
    var s = fs.readFileSync(f, 'utf8')
    if (s.indexOf('ai-bar') >= 0 || s.indexOf('utils/nav.js') >= 0) hits.push(path.relative(ROOT, f))
  }
})
assert(hits.length === 0, '全项目无 ai-bar / utils/nav.js 残留引用' + (hits.length ? '：' + hits.join(', ') : ''))

/* ---------- 6. 键盘避让 ---------- */
console.log('键盘避让')
var chatJs = read('components/ai-chat/ai-chat.js')
var chatWxml = read('components/ai-chat/ai-chat.wxml')
assert(/keyboardAware:\s*\{\s*type:\s*Boolean/.test(chatJs), 'ai-chat 暴露 keyboardAware 开关')
assert(chatJs.indexOf('kb.watch') >= 0, 'ai-chat 订阅键盘高度')
assert(chatJs.indexOf("'padding-bottom:' + h + 'px;'") >= 0, '按键盘高度写底部内边距')
assert(/adjust-position="\{\{false\}\}"/.test(chatWxml), 'textarea 关闭系统 adjust-position（避免双重位移）')
assert(chatWxml.indexOf('style="{{padB}}"') >= 0, '容器绑定动态内边距')

/* ---------- 7. 工程配置 ---------- */
console.log('工程配置')
var pc = json('project.config.json')
var lib = String(pc.libVersion || '').split('.')
assert(Number(lib[0]) > 3 || (Number(lib[0]) === 3 && Number(lib[1]) >= 15), 'libVersion ≥ 3.15.1（当前 ' + pc.libVersion + '）')
assert(app.pages.indexOf('pages/settings/settings') >= 0, 'pages/settings 已注册')

console.log('')
if (failures.length) {
  console.log('FAILED: ' + failures.length + ' 项')
  process.exit(1)
} else {
  console.log('ALL PASS')
}

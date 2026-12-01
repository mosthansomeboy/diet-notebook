// 我的页与设置页共用的资料派生值：四格徽章、副标题。
// 抽出来是为了两处不会各算一遍 BMI。
var N = require('./nutri.js')
var U = require('./unit.js')

function weightText(latestW, userWeight) {
  var kg = (latestW === null || latestW === undefined) ? userWeight : latestW
  if (!kg) return '—'
  return U.toDisp(kg) + ' ' + U.label()
}

// 四格徽章：身高 / 体重 / BMI / 体脂
function badges(u, latestW) {
  var kg = (latestW === null || latestW === undefined) ? u.weight : latestW
  var bmi = N.calcBMI(kg, u.height)
  return [
    { k: '身高', v: u.height ? u.height + ' cm' : '—' },
    { k: '体重', v: weightText(latestW, u.weight) },
    { k: 'BMI', v: bmi === null ? '—' : String(bmi) },
    { k: '体脂', v: u.bodyFat ? u.bodyFat + '%' : '—' }
  ]
}

// 副标题：有学校时「学校 · 记录 N 天」，否则只「记录 N 天」
function subtitle(u, fitDays) {
  var days = '记录 ' + (fitDays > 0 ? fitDays : 0) + ' 天'
  return u.school ? (u.school + ' · ' + days) : days
}

module.exports = { badges: badges, subtitle: subtitle, weightText: weightText }

function pad(n) { return n < 10 ? '0' + n : '' + n }

function ymd(d) {
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
}

function parse(s) {
  var a = String(s).split('-')
  return new Date(+a[0], +a[1] - 1, +a[2])
}

function today() { return ymd(new Date()) }

function addDays(s, n) {
  var d = parse(s)
  d.setDate(d.getDate() + n)
  return ymd(d)
}

var DOW = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六']
function dowName(s) { return DOW[parse(s).getDay()] }
function dowIndex(s) { return parse(s).getDay() }

// 2026-10-16 -> 10-16
function md(s) { return String(s).slice(5) }

// b - a，单位天
function diffDays(a, b) {
  return Math.round((parse(b) - parse(a)) / 86400000)
}

function monthFirstDow(y, m) {
  return new Date(y, m - 1, 1).getDay()
}

function daysInMonth(y, m) {
  return new Date(y, m, 0).getDate()
}

module.exports = {
  pad: pad, ymd: ymd, parse: parse, today: today, addDays: addDays,
  dowName: dowName, dowIndex: dowIndex, md: md, diffDays: diffDays,
  monthFirstDow: monthFirstDow, daysInMonth: daysInMonth
}

var C = require('./cloud.js')
var S = require('./store.js')

// 头像选择后的上传：登录页与「我的」页共用。
// 云端不可用或上传失败时退回临时路径，保证本机立刻能看到，不阻断流程。
function uploadAvatar(tmp) {
  return new Promise(function (resolve) {
    if (!tmp) return resolve('')
    if (!C.ready() || !wx.cloud) return resolve(tmp)
    var ext = (String(tmp).split('.').pop() || 'png').split('?')[0]
    var path = 'avatar/' + (S.getOpenid() || 'anon') + '-' + Date.now() + '.' + ext
    wx.cloud.uploadFile({
      cloudPath: path,
      filePath: tmp,
      success: function (res) { resolve(res.fileID || tmp) },
      fail: function () { resolve(tmp) }
    })
  })
}

module.exports = { uploadAvatar: uploadAvatar }

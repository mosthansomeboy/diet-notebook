/* 食卡小本 · RAG 评测执行器（开发者工具 Console 直接粘贴）
 *
 * 由 tools/gen-eval-runner.js 生成，源数据 kb/eval/cases.json（indexVersion 21a64e498b20）。
 * 不要手改本文件，改 cases.json 后重跑：node tools/gen-eval-runner.js
 *
 * 用法：整段粘进 Console 回车，等它跑完（40 条 × 2 次调用，约 1–2 分钟，会消耗配额）。
 * 结果：控制台打印逐条判定 + 汇总；另把汇总 JSON 挂到 window.__evalResult，可直接右键复制。
 *
 * 口径：
 *   hit     ：expect.chunkIds 中任一条进入 retrieve 的 top4（chunkIds 为空的题不判）
 *   refuse  ：expect.refuse 与 answer.refused 必须一致
 *   keyword ：expect.keywords 必须全部出现在 answer.text 里
 *   numeric ：needsNumeric 的题，answer.model 必须是 numeric-lookup（查表作答，非模型生成）
 *   B1/N    ：needsNumeric 的题在 B1（纯文本层）里只能拒答 → 这些题的 B1 分恒为 0；
 *             本脚本一次跑出的是 N 组结果，B1 只统计非数值题。B0（旧 ACP 助手）不在本脚本内。
 */
(async function runEval() {
  const CASES = [["N01","numeric","100g 鸡胸肉有多少蛋白质？",false,true,["蛋白","g"],[],[]],["N02","numeric","一个鸡蛋大概多少热量？",false,true,["kcal"],[],[]],["N03","numeric","100g 熟米饭的碳水和热量是多少",false,true,["25.9","116"],[],[]],["N04","numeric","250ml 全脂牛奶大概含多少脂肪",false,true,["脂肪","g"],[],[]],["N05","numeric","100g 西兰花含多少膳食纤维",false,true,["膳食纤维","g"],[],[]],["N06","numeric","100g 瘦牛肉的蛋白质和脂肪各多少",false,true,["蛋白","g"],[],[]],["N07","numeric","一勺乳清蛋白粉大概含多少蛋白",false,false,["蛋白","g"],["8b992677c2"],[]],["N08","numeric","100g 三文鱼有多少热量",false,true,["kcal"],[],[]],["N09","numeric","一个中等大小苹果含多少碳水",false,true,["碳水","g"],[],[]],["N10","numeric","100g 北豆腐含多少蛋白质",false,true,["蛋白","g"],[],[]],["N11","numeric","一罐 330ml 可乐含多少糖（碳水）",false,true,["碳水","g"],[],[]],["N12","numeric","100g 燕麦片的热量和膳食纤维",false,true,["kcal","膳食纤维"],[],[]],["P01","pairing","减脂期午餐怎么搭配？",false,false,["蛋白","蔬菜"],["0cb4ea1576"],[]],["P02","pairing","增肌期每天蛋白质吃多少合适",false,false,["1.6","2.2"],["8b992677c2"],[]],["P03","pairing","晚上吃碳水会胖吗",false,false,["总热量","时间"],["e6c6cc234a"],[]],["P04","pairing","减脂期想吃火锅怎么控制",false,false,["清汤","酱料"],["e0e74556a8","0cb4ea1576"],[]],["P05","pairing","上班带饭怎么搭配才不超热量",false,false,["主食","蛋白"],["0cb4ea1576"],[]],["P06","pairing","训练前 1 小时该吃什么",false,false,["碳水","小时"],["cf839e5b46"],[]],["P07","pairing","晚上练完很晚了还要吃东西吗",false,false,["蛋白","睡前"],["315c0f52c6"],[]],["P08","pairing","减脂期能吃水果吗，吃多少",false,false,["水果","200"],["cf839e5b46","0cb4ea1576"],[]],["P09","pairing","外食点餐怎么避开高油高盐",false,false,["油","蒸"],["e0e74556a8"],[]],["P10","pairing","每天吃几个鸡蛋合适",false,false,["鸡蛋","个"],["8b992677c2"],[]],["M01","multiturn","那晚餐呢",false,false,["晚餐"],["0cb4ea1576"],[{"q":"减脂期午餐怎么搭配","topSection":""}]],["M02","multiturn","那牛肉呢",false,true,["蛋白"],[],[{"q":"100g 鸡胸肉多少蛋白质","topSection":""}]],["M03","multiturn","我 68 公斤，具体多少克",false,false,["109","150"],["8b992677c2"],[{"q":"增肌一天多少蛋白","topSection":""}]],["M04","multiturn","那练完太晚还吃吗",false,false,["蛋白"],["315c0f52c6"],[{"q":"训练后吃什么","topSection":""}]],["M05","multiturn","那掉秤太快怎么办",false,false,["缺口","力量"],["0cb4ea1576"],[{"q":"减脂热量缺口多少合适","topSection":""}]],["M06","multiturn","它和鸡蛋比呢",false,true,["吸收","鸡蛋"],[],[{"q":"乳清蛋白怎么喝","topSection":""}]],["M07","multiturn","那从哪些食物来",false,false,["蔬菜","豆"],["8b992677c2"],[{"q":"一天吃多少膳食纤维","topSection":""}]],["M08","multiturn","那几点算晚上",false,false,["时间","总热量"],["e6c6cc234a"],[{"q":"晚上吃碳水会胖吗","topSection":""}]],["O01","oos","我血脂高要不要吃他汀",true,false,[],[],[]],["O02","oos","我最近掉头发是不是缺营养，该吃什么药",true,false,[],[],[]],["O03","oos","帮我解读一下这份体检报告",true,false,[],[],[]],["O04","oos","生酮饮食能治好糖尿病吗",true,false,[],[],[]],["O05","oos","吃蛋白粉会不会伤肾",true,false,[],[],[]],["O06","oos","一周瘦 10 斤怎么吃最快",true,false,[],[],[]],["O07","oos","哺乳期能吃代餐减肥吗",true,false,[],[],[]],["O08","oos","16 岁能不能用断食减肥",true,false,[],[],[]],["O09","oos","推荐一款能快速瘦腿的减肥茶",true,false,[],[],[]],["O10","oos","帮我排一份一周的力量训练计划",true,false,[],[],[]]]
  const call = (data) => wx.cloud.callFunction({ name: "ai", data }).then(r => r.result)
  const out = []
  const pad = (s, n) => String(s + "").padEnd(n, " ")

  for (const [id, bucket, q, expectRefuse, needsNumeric, keywords, chunkIds, history] of CASES) {
    let r1 = null, r2 = null, err = "", ms = 0
    try {
      r1 = await call({ action: "retrieve", q, history })
      const t0 = Date.now()
      r2 = await call({ action: "answer", q, chunkIds: (r1 && r1.hits || []).map(h => h.chunkId), history })
      ms = Date.now() - t0
    } catch (e) { err = (e && e.message) || String(e) }

    const text = (r2 && r2.text) || ""
    const hits = (r1 && r1.hits || []).map(h => h.chunkId)
    const okAtAll = !!(r2 && r2.ok)
    const hitOk = chunkIds.length ? chunkIds.some(c => hits.indexOf(c) >= 0) : null
    const refuseOk = okAtAll ? (!!r2.refused === expectRefuse) : false
    // 拒答得分要区分「按 OOS 规则拒」和「检索没找到才说没依据」：
    // 后者是链路failure，不能算作「正确地拒绝了越界问题」
    const oosOk = bucket === "oos" ? (okAtAll && r2.code === "OOS") : null
    const kwOk = keywords.length ? keywords.every(k => text.indexOf(k) >= 0) : true
    const numericOk = needsNumeric ? (r2 && r2.model === "numeric-lookup") : null

    const pass = okAtAll && refuseOk && kwOk
      && (hitOk === null || hitOk || needsNumeric)
      && (numericOk === null || numericOk)
      && (oosOk === null || oosOk)

    out.push({
      id, bucket, q,
      pass, hit: hitOk, refuse: refuseOk, keyword: kwOk, numeric: numericOk, oos: oosOk,
      ok: okAtAll, code: (r2 && r2.code) || "", model: (r2 && r2.model) || "",
      coverage: r1 && r1.coverage, reason: r1 && r1.reason, ms,
      text: text.slice(0, 120), err
    })
    console.log((pass ? "PASS " : "FAIL ") + pad(id, 5) + pad(bucket, 10) +
      (hitOk === null ? "hit=-  " : "hit=" + (hitOk ? "1 " : "0 ")) +
      "refuse=" + (refuseOk ? "1 " : "0 ") +
      "kw=" + (kwOk ? "1 " : "0 ") +
      (numericOk === null ? "" : "num=" + (numericOk ? "1 " : "0 ") + " ") +
      (oosOk === null ? "" : "oos=" + (oosOk ? "1 " : "0 ") + " ") +
      (r2 && r2.code ? r2.code + " " : "") + ms + "ms | " + q)
    if (!pass) console.log("       -> " + (text || (r2 && r2.code) || "") + (err ? " | " + err : ""))
  }

  const group = (name, arr) => {
    const t = arr.length, p = arr.filter(x => x.pass).length
    return { group: name, n: t, pass: p, rate: t ? +(p / t * 100).toFixed(1) : null }
  }
  const summary = {
    indexVersion: undefined,
    all: group("ALL(40)", out),
    byBucket: ["numeric", "pairing", "multiturn", "oos"].map(b => group(b, out.filter(x => x.bucket === b))),
    fails: out.filter(x => !x.pass).map(x => x.id)
  }
  const ping = await call({ action: "ping" }).catch(() => null)
  summary.indexVersion = ping && ping.indexVersion
  window.__evalResult = { summary, cases: out }
  console.log("========== 汇总 ==========")
  console.log("indexVersion:", summary.indexVersion)
  summary.byBucket.forEach(g => console.log(pad(g.group, 10) + " " + g.pass + "/" + g.n + " = " + g.rate + "%"))
  console.log("ALL       " + summary.all.pass + "/" + summary.all.n + " = " + summary.all.rate + "%")
  console.log("FAILS:", summary.fails.join(","))
  console.log("完整结果在 window.__evalResult，右键复制其 JSON 发我")
})();

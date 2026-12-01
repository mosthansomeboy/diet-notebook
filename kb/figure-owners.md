# 数字归属表（figure owners）

规则：**一个数值只允许一处定义**（`figure` 出现在哪张卡，就只出现在那张卡）。别的卡要提，写「见某卡」并用 `seeAlso` 指过去，由检索层把目标卡的 `title + figures` 随指针一起送达。

| 数值 | 归属卡 | 定义位置 | 被谁引用（指针） |
|---|---|---|---|
| 4 / 4 / 9 kcal·g⁻¹（蛋白/碳水/脂肪） | `kb-units-001` | C1 | 蛋白 C？、碳水正文、外食正文 |
| 4.184 kJ·kcal⁻¹ | `kb-units-001` | C2 | 各处 kcal↔kJ 换算 |
| 7 kcal·g⁻¹（酒精） | `kb-units-001` | C3 | 外食 C7（seeAlso） |
| 8 kJ·g⁻¹（≈1.9 kcal·g⁻¹，纤维） | `kb-units-001` | C3 | 碳水正文 |
| 生熟比 1 : 2.3–2.5 | `kb-units-001` | C5 | 碳水 caveat（seeAlso） |
| 2250 / 1800 kcal·d⁻¹（参考摄入量） | `kb-units-001` | C7 | 热量 C5（seeAlso） |
| 65 / 55 g·d⁻¹（蛋白质 RNI） | `kb-protein-001` | C1 | — |
| 1.6–2.2 g·kg⁻¹·d⁻¹（增肌蛋白） | `kb-protein-001` | C2 | 减脂 C4（seeAlso） |
| 20–40 g·餐⁻¹（单餐蛋白） | `kb-protein-001` | C3 | 训练后 C2（seeAlso） |
| 20–25 g·份⁻¹（乳清一份） | `kb-protein-001` | C5 | — |
| 25–30 g·d⁻¹（膳食纤维） | `kb-carb-001` | C1 | — |
| 50 / 25 g·d⁻¹（添加糖） | `kb-carb-001` | C2 | — |
| 50–150 g·d⁻¹（全谷物） | `kb-carb-001` | C3a | — |
| 1/6–3/4（全谷物占谷类，推算值，B 档） | `kb-carb-001` | C3b | — |
| 3–5 g·kg⁻¹·d⁻¹（糖原恢复） | `kb-carb-001` | C5 | — |
| 300–500 kcal·d⁻¹（减脂缺口） | `kb-fatloss-001` | C1 | — |
| TDEE×0.80~0.85（目标热量算法） | `kb-fatloss-001` | C2 | 热量 C6（seeAlso） |
| 0.5%–1% 体重·周⁻¹（降速） | `kb-fatloss-001` | C3 | — |
| 100–200 kcal（平台期下调） | `kb-fatloss-001` | C5 | — |
| 10–15 / 20–30 / 50–65 %E（供能比） | `kb-energy-001` | C1 | — |
| ≈7700 kcal·kg⁻¹（脂肪能量密度） | `kb-energy-001` | C2 | — |
| 60%–70%（基础代谢占比） | `kb-energy-001` | C3 | — |
| 20–30 / 5–10 / 0–3 %（食物热效应） | `kb-energy-001` | C4 | — |
| 1.0–1.2 g·kg⁻¹·h⁻¹（训练后碳水，前 4 h） | `kb-postworkout-001` | C1 | — |
| 1 : 1–1.5（汗 : 补液） | `kb-postworkout-001` | C3 | — |
| 3–5 g·d⁻¹（肌酸） | `kb-postworkout-001` | C4 | — |
| 7–9 h·d⁻¹（睡眠） | `kb-postworkout-001` | C6 | — |
| 600–900 kcal·份⁻¹（盖饭） | `kb-outside-001` | C1 | — |
| ≈100 kcal·勺⁻¹（芝麻酱） | `kb-outside-001` | C3 | — |
| 300–500 kcal·杯⁻¹（全糖奶茶） | `kb-outside-001` | C4 | — |
| 2000 mg·餐⁻¹ / 5 g·d⁻¹（钠盐） | `kb-outside-001` | C5 | — |
| 无（辟谣卡只给结论，不给数值） | `kb-myth-001` | — | — |

写新卡时先查本表：命中已有数值 → 改写为指针 + `seeAlso`，不许重复定义。

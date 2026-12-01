-- 数值层：结构化食物数值表（v1 只装自有 839 条，不接 USDA）
--
-- 设计要点：
--   1. 数值只存每 100 g 可食部口径（basis 固定 per100g），换算交给前端/提示层，
--      避免表里出现多套基准互相污染。
--   2. aliases 承担口语差异（"鸡胸" vs "鸡胸肉"），PostgREST 用 cs.{x} 过滤。
--   3. id 用源数据稳定键，不用自增，便于与 cloudfunctions/ai/data/foods.json 对账。

CREATE TABLE IF NOT EXISTS food_item (
  id      text PRIMARY KEY,
  name    text NOT NULL,
  aliases text[] NOT NULL DEFAULT '{}',
  kcal    numeric(7,1),
  protein numeric(5,1),
  carb    numeric(5,1),
  fat     numeric(5,1),
  fiber   numeric(5,1),
  basis   text NOT NULL DEFAULT 'per100g' CHECK (basis = 'per100g'),
  source  text NOT NULL DEFAULT 'self-built',
  updated date
);

-- 精确名查询
CREATE INDEX IF NOT EXISTS food_item_name_idx ON food_item (name);
-- 别名命中（GIN 支持数组包含）
CREATE INDEX IF NOT EXISTS food_item_alias_idx ON food_item USING gin (aliases);

-- 示例行（导入脚本会覆盖，仅用于迁移后连通性自检）
INSERT INTO food_item (id, name, aliases, kcal, protein, carb, fat, fiber, source, updated)
VALUES ('demo-chicken-breast', '鸡胸肉', ARRAY['鸡胸', '鸡胸脯'], 133, 19.4, 2.5, 5.0, 0, 'self-built', CURRENT_DATE)
ON CONFLICT (id) DO NOTHING;

-- 查询示例（PostgREST）：
--   精确/别名：GET /food_item?or=(name.eq.鸡胸肉,aliases.cs.{鸡胸})
--   模糊：    GET /food_item?name=like.*鸡胸*&limit=3
--   注意：中文参数需 URL 编码；若 cs.{} 在网关侧被拒（V8），退化为
--         aliases 单独表 food_item_alias(item_id, alias)，用 eq 查询。

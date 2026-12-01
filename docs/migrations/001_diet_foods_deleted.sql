-- P0 软删除：给 diet_foods 增加删除标记
-- 在云开发控制台 → 数据库 → SQL 编辑器 执行（该环境是 PostgreSQL 模式）
--
-- 不改这条也行：云函数会先探测这一列，缺列时自动退回「物理删除」，
-- 小程序照常能用，只是删除标记无法跨设备同步。

ALTER TABLE diet_foods ADD COLUMN IF NOT EXISTS deleted boolean NOT NULL DEFAULT false;

-- 校验：应返回 1 行，data_type 为 boolean，default 为 false
SELECT column_name, data_type, column_default
FROM information_schema.columns
WHERE table_name = 'diet_foods' AND column_name = 'deleted';

-- 002_ai_quota.sql
-- AI 日配额（食小卡 RAG 层）
-- 2026-11-14
--
-- 设计要点：
--   1. 「判定 + 自增」压在同一条语句里：超限时 RETURNING 不返回行，不污染计数。
--   2. **日期是入参，不是环境属性**：函数签名显式收 p_day date，不使用 CURRENT_DATE。
--      这样 DB 时区、云函数运行时 TZ（通常 UTC）、夏令时都无关，日界由调用方按东八区算好后传入。
--   3. 现有云函数走 PostgREST 风格 HTTP（/v1/rdb/rest），**不能执行任意 SQL**，
--      所以这条语句必须包成函数，由云函数 POST /rpc/ai_quota_take 调用（AI_QUOTA_MODE=rpc）。
--      默认模式 twoRound 走表级 CRUD（GET + PATCH），不依赖 /rpc 是否透传。
--   4. 只有 answer 计配额；retrieve / chunk 只读，不计。

CREATE TABLE IF NOT EXISTS ai_quota (
  uid  text    NOT NULL,
  d    date    NOT NULL,
  n    integer NOT NULL DEFAULT 0,
  PRIMARY KEY (uid, d)
);

CREATE INDEX IF NOT EXISTS ai_quota_d_idx ON ai_quota (d);

-- 取一次配额。返回本次累计次数；返回 NULL 表示已达上限（本次未计数）。
CREATE OR REPLACE FUNCTION ai_quota_take(p_uid text, p_day date, p_limit integer DEFAULT 50)
RETURNS integer
LANGUAGE plpgsql
AS $$
DECLARE
  got integer;
BEGIN
  IF p_uid IS NULL OR length(p_uid) = 0 THEN
    RAISE EXCEPTION 'uid required';
  END IF;
  IF p_day IS NULL THEN
    RAISE EXCEPTION 'day required';
  END IF;
  IF p_limit IS NULL OR p_limit <= 0 THEN
    RAISE EXCEPTION 'limit must be positive';
  END IF;

  INSERT INTO ai_quota (uid, d, n)
  VALUES (p_uid, p_day, 1)
  ON CONFLICT (uid, d) DO UPDATE
    SET n = ai_quota.n + 1
    WHERE ai_quota.n < p_limit
  RETURNING n INTO got;

  RETURN got; -- 超限时为 NULL
END;
$$;

-- 只读查询：当日剩余次数（前端「今日还剩 N 次」用，可不接）
CREATE OR REPLACE FUNCTION ai_quota_left(p_uid text, p_day date, p_limit integer DEFAULT 50)
RETURNS integer
LANGUAGE sql
AS $$
  SELECT GREATEST(0, p_limit - COALESCE((SELECT n FROM ai_quota WHERE uid = p_uid AND d = p_day), 0));
$$;

-- 授权：按实际 PostgREST 暴露角色调整（常见为 anon / authenticated / service_role）
-- GRANT SELECT, INSERT, UPDATE ON ai_quota TO <role>;
-- GRANT EXECUTE ON FUNCTION ai_quota_take(text, date, integer) TO <role>;
-- GRANT EXECUTE ON FUNCTION ai_quota_left(text, date, integer) TO <role>;

-- 清理：保留 90 天，避免表无限增长（按需挂定时任务或手动执行）
-- DELETE FROM ai_quota WHERE d < CURRENT_DATE - 90;   -- 清理任务用当前日期即可，不涉及业务日界

-- 调用示例（AI_QUOTA_MODE=rpc，一次往返）：
--   POST https://{envId}.api.tcloudbasegateway.com/v1/rdb/rest/rpc/ai_quota_take
--   Authorization: Bearer <DIET_DB_API_KEY>
--   body: {"p_uid":"<openid>","p_day":"2026-11-14","p_limit":50}
--   返回 200 + 整数 → 放行；返回 200 + null（或 204 空）→ 额度耗尽
--
-- 调用示例（AI_QUOTA_MODE=twoRound，默认，表级 CRUD）：
--   GET   /ai_quota?uid=eq.<openid>&d=eq.2026-11-14&select=n&limit=1
--   PATCH /ai_quota?uid=eq.<openid>&d=eq.2026-11-14&n=eq.<读到的n>   body {"n": n+1}
--   首次插入：POST /ai_quota   body [{"uid":"<openid>","d":"2026-11-14","n":1}]

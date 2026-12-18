-- External snapshots are separate from customer-authored 1–5 star ratings.
-- 旧版独立参考评分表，供历史数据迁移识别。当前统一评分计算见 cinema/ratings.py。
CREATE TABLE IF NOT EXISTS film_reference_ratings (
 -- 旧版参考分以影片编号作主键，每部影片最多保留一份，不能当作某个用户的打分。
 film_id BIGINT NOT NULL PRIMARY KEY,
 source VARCHAR(40) NOT NULL,
 score DECIMAL(3,1) NOT NULL,
 scale TINYINT NOT NULL DEFAULT 10,
 vote_count INT NOT NULL,
 -- 记录采集日期和出处，便于核对这一份历史数值对应的时间。
 captured_on DATE NOT NULL,
 provenance VARCHAR(200) NOT NULL,
 -- 检查分制、分数区间和人数，删除影片时下方的级联外键会同时移除对应记录。
 CHECK (scale=10), CHECK (score BETWEEN 0 AND 10), CHECK (vote_count>=0),
 FOREIGN KEY (film_id) REFERENCES films(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

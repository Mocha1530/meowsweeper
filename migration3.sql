CREATE TABLE IF NOT EXISTS scores (
  level TEXT NOT NULL,
  user_id TEXT NOT NULL,
  best_ms INTEGER NOT NULL,
  wins INTEGER NOT NULL,
  PRIMARY KEY (level, user_id)
);
CREATE TRIGGER IF NOT EXISTS scores_add AFTER INSERT ON games WHEN NEW.status = 'won'
BEGIN
  INSERT INTO scores (level, user_id, best_ms, wins) VALUES (NEW.level, NEW.user_id, NEW.time_ms, 1)
  ON CONFLICT (level, user_id) DO UPDATE SET best_ms = MIN(best_ms, excluded.best_ms), wins = wins + 1;
END;
CREATE TRIGGER IF NOT EXISTS scores_remove AFTER DELETE ON games WHEN OLD.status = 'won'
BEGIN
  DELETE FROM scores WHERE level = OLD.level AND user_id = OLD.user_id;
  INSERT INTO scores (level, user_id, best_ms, wins)
  SELECT level, user_id, MIN(time_ms), COUNT(*) FROM games
  WHERE status = 'won' AND level = OLD.level AND user_id = OLD.user_id GROUP BY level, user_id;
END;
INSERT OR REPLACE INTO scores (level, user_id, best_ms, wins)
SELECT level, user_id, MIN(time_ms), COUNT(*) FROM games WHERE status = 'won' GROUP BY level, user_id;

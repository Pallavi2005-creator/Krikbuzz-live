-- Phase 2: indexes for scoring overs and for finding predictions that still need a score.
CREATE INDEX balls_over_idx ON balls (match_id, game_no, innings, over_no);
CREATE INDEX predictions_unscored_idx ON predictions (match_id, game_no, innings, over_no) WHERE scored_at IS NULL;

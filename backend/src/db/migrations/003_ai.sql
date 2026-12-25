-- Phase 3: where a commentary line came from, and stored innings summaries.
ALTER TABLE balls ADD COLUMN commentary_source text CHECK (commentary_source IN ('template', 'ai'));

CREATE TABLE innings_summaries (
  match_id   text NOT NULL REFERENCES matches (id) ON DELETE CASCADE,
  game_no    integer NOT NULL,
  innings    smallint NOT NULL CHECK (innings IN (1, 2)),
  summary    text NOT NULL,
  highlights jsonb NOT NULL CHECK (jsonb_array_length(highlights) = 3),
  source     text NOT NULL CHECK (source IN ('template', 'ai')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, game_no, innings)
);

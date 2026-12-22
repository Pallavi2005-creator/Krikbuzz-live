-- Krikbuzz Live: initial schema.

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL UNIQUE CHECK (email = lower(email)),
  password_hash text NOT NULL,
  name          text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  role          text NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- One row per match. The demo match loops forever: game_no counts the games played
-- in it, while last_seq is the ball sequence for the whole match and never resets.
CREATE TABLE matches (
  id                text PRIMARY KEY,
  title             text NOT NULL,
  team_a            text NOT NULL,
  team_b            text NOT NULL,
  status            text NOT NULL DEFAULT 'live'
                    CHECK (status IN ('scheduled', 'live', 'innings_break', 'completed')),
  game_no           integer NOT NULL DEFAULT 0,
  current_innings   smallint NOT NULL DEFAULT 1 CHECK (current_innings IN (1, 2)),
  batting_first     text,
  target            integer,
  result            text,
  overs_per_innings smallint NOT NULL DEFAULT 20 CHECK (overs_per_innings BETWEEN 1 AND 50),
  last_seq          integer NOT NULL DEFAULT 0,
  sim_state         text NOT NULL DEFAULT 'running' CHECK (sim_state IN ('running', 'paused')),
  ms_per_ball       integer NOT NULL DEFAULT 2500 CHECK (ms_per_ball BETWEEN 10 AND 60000),
  reset_token       integer NOT NULL DEFAULT 0,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

-- Every delivery, legal or not. over_no is 1-based; ball_in_over is the number of legal
-- balls bowled in that over after this delivery (a wide keeps the previous count).
-- total_runs / total_wickets / legal_balls are the innings totals after this delivery.
CREATE TABLE balls (
  match_id      text NOT NULL REFERENCES matches (id) ON DELETE CASCADE,
  seq           integer NOT NULL CHECK (seq > 0),
  game_no       integer NOT NULL,
  innings       smallint NOT NULL CHECK (innings IN (1, 2)),
  batting_team  text NOT NULL,
  bowling_team  text NOT NULL,
  over_no       smallint NOT NULL CHECK (over_no >= 1),
  ball_in_over  smallint NOT NULL CHECK (ball_in_over BETWEEN 0 AND 6),
  legal         boolean NOT NULL,
  batter        text NOT NULL,
  non_striker   text NOT NULL,
  bowler        text NOT NULL,
  runs_bat      smallint NOT NULL DEFAULT 0 CHECK (runs_bat BETWEEN 0 AND 7),
  extras        smallint NOT NULL DEFAULT 0 CHECK (extras BETWEEN 0 AND 7),
  extra_type    text CHECK (extra_type IN ('wide', 'noball', 'bye', 'legbye')),
  is_wicket     boolean NOT NULL DEFAULT false,
  wicket_kind   text CHECK (wicket_kind IN ('bowled', 'caught', 'lbw', 'runout')),
  dismissed     text,
  free_hit      boolean NOT NULL DEFAULT false,
  total_runs    integer NOT NULL,
  total_wickets smallint NOT NULL CHECK (total_wickets BETWEEN 0 AND 10),
  legal_balls   smallint NOT NULL,
  commentary    text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, seq),
  CHECK (legal = (extra_type IS NULL OR extra_type IN ('bye', 'legbye'))),
  CHECK (is_wicket = (wicket_kind IS NOT NULL))
);
CREATE INDEX balls_match_game_idx ON balls (match_id, game_no, seq);

-- Phase 2: one prediction per fan per over, scored after the over.
CREATE TABLE predictions (
  id          bigserial PRIMARY KEY,
  match_id    text NOT NULL REFERENCES matches (id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  game_no     integer NOT NULL,
  innings     smallint NOT NULL CHECK (innings IN (1, 2)),
  over_no     smallint NOT NULL CHECK (over_no >= 1),
  bucket      text NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
  actual_runs smallint,
  points      smallint,
  scored_at   timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (match_id, user_id, game_no, innings, over_no)
);
CREATE INDEX predictions_over_idx ON predictions (match_id, game_no, innings, over_no);

-- Phase 2: fan chat per match.
CREATE TABLE chat_messages (
  id         bigserial PRIMARY KEY,
  match_id   text NOT NULL REFERENCES matches (id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  text       text NOT NULL CHECK (char_length(text) BETWEEN 1 AND 280),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX chat_messages_match_idx ON chat_messages (match_id, id DESC);

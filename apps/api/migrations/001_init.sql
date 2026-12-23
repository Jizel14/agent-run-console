CREATE TABLE runs (
  id             uuid PRIMARY KEY,
  agent_name     text NOT NULL,
  status         text NOT NULL CHECK (status IN ('running', 'succeeded', 'failed', 'cancelled')),
  started_at     timestamptz(3) NOT NULL,
  ended_at       timestamptz(3),
  error          text,
  metadata       jsonb NOT NULL DEFAULT '{}',
  step_count     integer NOT NULL DEFAULT 0,
  error_count    integer NOT NULL DEFAULT 0,
  tokens_in      bigint NOT NULL DEFAULT 0,
  tokens_out     bigint NOT NULL DEFAULT 0,
  -- Sum of the steps that have a price. unpriced_steps > 0 means the real cost is higher and not known.
  cost_micros    bigint NOT NULL DEFAULT 0,
  priced_steps   integer NOT NULL DEFAULT 0,
  unpriced_steps integer NOT NULL DEFAULT 0
);
CREATE INDEX runs_page ON runs (started_at DESC, id DESC);

CREATE TABLE steps (
  run_id       uuid NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
  seq          integer NOT NULL,
  id           text NOT NULL,
  parent_id    text,
  type         text NOT NULL CHECK (type IN ('model_call', 'tool_call', 'approval', 'note')),
  name         text NOT NULL,
  input        jsonb,
  output       jsonb,
  model        text,
  tokens_in    integer,
  tokens_out   integer,
  duration_ms  integer,
  error        text,
  price_status text NOT NULL CHECK (price_status IN ('priced', 'unknown', 'not_applicable')),
  cost_micros  bigint,
  started_at   timestamptz(3) NOT NULL,
  PRIMARY KEY (run_id, seq),
  UNIQUE (run_id, id),
  FOREIGN KEY (run_id, parent_id) REFERENCES steps (run_id, id) DEFERRABLE INITIALLY DEFERRED,
  CHECK ((price_status = 'priced') = (cost_micros IS NOT NULL))
);

-- One row per accepted write, so that a retried request returns the first answer.
CREATE TABLE idempotency (
  scope      text NOT NULL,
  key        text NOT NULL,
  body_hash  text NOT NULL,
  response   jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (scope, key)
);

CREATE TABLE sessions (
  id_hash    text PRIMARY KEY,
  token_hash text NOT NULL,
  csrf       text NOT NULL,
  expires_at timestamptz NOT NULL
);

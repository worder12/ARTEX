-- C2 module (ported from CyberStrikeAI's SQLite schema, PostgreSQL dialect).
-- Four tables: listeners (operator-created reverse handlers), sessions (implants
-- that checked in), tasks (commands queued for a session) and events (audit +
-- SSE feed). Phase 1 ships the tcp_reverse listener only; the type CHECK keeps
-- every row honest about what this build can actually start.
CREATE TABLE IF NOT EXISTS c2_listeners (
    id             TEXT PRIMARY KEY,
    name           TEXT NOT NULL,
    type           TEXT NOT NULL CHECK (type IN ('tcp_reverse')),
    bind_host      TEXT NOT NULL DEFAULT '0.0.0.0',
    bind_port      INTEGER NOT NULL CHECK (bind_port BETWEEN 1 AND 65535),
    encryption_key TEXT NOT NULL DEFAULT '',   -- base64 AES-256; reserved for the CSB1 beacon (phase 2)
    implant_token  TEXT NOT NULL DEFAULT '',   -- base64 auth token; reserved for HTTP listeners (phase 2)
    status         TEXT NOT NULL DEFAULT 'stopped' CHECK (status IN ('stopped','running','error')),
    config_json    TEXT NOT NULL DEFAULT '{}',
    remark         TEXT NOT NULL DEFAULT '',
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    started_at     TIMESTAMPTZ,
    last_error     TEXT NOT NULL DEFAULT '',
    UNIQUE (bind_port)
);
CREATE INDEX IF NOT EXISTS idx_c2_listeners_status ON c2_listeners(status);

-- One row per implant. implant_uuid is globally unique (an implant re-checking-in
-- through a different listener is an auth failure upstream, never a second row);
-- sessions cascade away with their listener.
CREATE TABLE IF NOT EXISTS c2_sessions (
    id              TEXT PRIMARY KEY,
    listener_id     TEXT NOT NULL REFERENCES c2_listeners(id) ON DELETE CASCADE,
    implant_uuid    TEXT NOT NULL UNIQUE,
    hostname        TEXT NOT NULL DEFAULT '',
    username        TEXT NOT NULL DEFAULT '',
    os              TEXT NOT NULL DEFAULT '',
    arch            TEXT NOT NULL DEFAULT '',
    pid             INTEGER NOT NULL DEFAULT 0,
    process_name    TEXT NOT NULL DEFAULT '',
    is_admin        BOOLEAN NOT NULL DEFAULT false,
    internal_ip     TEXT NOT NULL DEFAULT '',
    external_ip     TEXT NOT NULL DEFAULT '',
    user_agent      TEXT NOT NULL DEFAULT '',
    sleep_seconds   INTEGER NOT NULL DEFAULT 0,
    jitter_percent  INTEGER NOT NULL DEFAULT 0,
    status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','sleeping','dead','killed')),
    first_seen_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_check_in   TIMESTAMPTZ NOT NULL DEFAULT now(),
    metadata_json   TEXT NOT NULL DEFAULT '{}',
    note            TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_c2_sessions_listener ON c2_sessions(listener_id);
CREATE INDEX IF NOT EXISTS idx_c2_sessions_status ON c2_sessions(status);

CREATE TABLE IF NOT EXISTS c2_tasks (
    id               TEXT PRIMARY KEY,
    session_id       TEXT NOT NULL REFERENCES c2_sessions(id) ON DELETE CASCADE,
    task_type        TEXT NOT NULL,
    payload_json     TEXT NOT NULL DEFAULT '{}',
    status           TEXT NOT NULL DEFAULT 'queued'
                     CHECK (status IN ('queued','sent','running','success','failed','cancelled')),
    result_text      TEXT NOT NULL DEFAULT '',
    result_blob_path TEXT NOT NULL DEFAULT '',
    error            TEXT NOT NULL DEFAULT '',
    source           TEXT NOT NULL DEFAULT 'manual',
    approval_status  TEXT NOT NULL DEFAULT '',
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    sent_at          TIMESTAMPTZ,
    started_at       TIMESTAMPTZ,
    completed_at     TIMESTAMPTZ,
    duration_ms      BIGINT NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_c2_tasks_session_status ON c2_tasks(session_id, status);
CREATE INDEX IF NOT EXISTS idx_c2_tasks_created ON c2_tasks(created_at DESC);

CREATE TABLE IF NOT EXISTS c2_events (
    id         TEXT PRIMARY KEY,
    level      TEXT NOT NULL DEFAULT 'info' CHECK (level IN ('info','warn','critical')),
    category   TEXT NOT NULL DEFAULT '',
    session_id TEXT NOT NULL DEFAULT '',
    task_id    TEXT NOT NULL DEFAULT '',
    message    TEXT NOT NULL DEFAULT '',
    data_json  TEXT NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_c2_events_created ON c2_events(created_at DESC);

-- http_beacon / https_beacon listeners (phase 2): widen the type CHECK that
-- migration 0009 created with tcp_reverse only.
ALTER TABLE c2_listeners DROP CONSTRAINT IF EXISTS c2_listeners_type_check;
ALTER TABLE c2_listeners
    ADD CONSTRAINT c2_listeners_type_check
    CHECK (type IN ('tcp_reverse', 'http_beacon', 'https_beacon'));

-- HTTP beacon identity binding: at check_in an implant presents its random
-- X-Session-Token; every later tasks/result/upload call must present the same
-- (implant_uuid, token) pair. Prevents one compromised beacon feeding results
-- into another session's tasks on the same listener.
CREATE TABLE IF NOT EXISTS c2_http_identities (
    listener_id   TEXT NOT NULL,
    implant_uuid  TEXT NOT NULL,
    session_token TEXT NOT NULL,
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (listener_id, implant_uuid)
);
CREATE INDEX IF NOT EXISTS idx_c2_http_identities_token ON c2_http_identities(listener_id, session_token);

-- C2 tunnel polish: stable short display ids for sessions (the random s_xxx
-- keys stay as primary keys; display_id is a human-friendly sequence that
-- survives reconnects and never changes once assigned).
ALTER TABLE c2_sessions ADD COLUMN IF NOT EXISTS display_id BIGINT;
CREATE SEQUENCE IF NOT EXISTS c2_session_display_seq;
ALTER TABLE c2_sessions ALTER COLUMN display_id SET DEFAULT nextval('c2_session_display_seq');
UPDATE c2_sessions SET display_id = nextval('c2_session_display_seq') WHERE display_id IS NULL;

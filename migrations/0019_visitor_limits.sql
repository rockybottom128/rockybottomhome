-- Questions before booking, blocked visitors and agents' clients.
-- Additive: no existing record is changed.
-- Set while an owner has blocked this person. Their conversations stay saved but leave the inbox.
ALTER TABLE visitors ADD COLUMN blocked_at INTEGER;
-- The client an agent requested the viewing for. Empty for buyers and older requests.
ALTER TABLE bookings ADD COLUMN client_name TEXT NOT NULL DEFAULT '';
-- Whom an email about a website message goes to. A visitor may have no booking to file it under.
ALTER TABLE email_outbox ADD COLUMN visitor_id TEXT REFERENCES visitors(id);
-- The message limits count a visitor's recent messages and the site's recent conversations.
CREATE INDEX conversation_entries_recent ON conversation_entries(actor_role,actor_id,created_at);
CREATE INDEX conversation_threads_recent ON conversation_threads(creator_role,created_at);

-- ntf-id: when a member was invited (or an uninvited "none" row was raised), so an unused invite can be undone.
ALTER TABLE members ADD COLUMN invited_at INTEGER;
CREATE INDEX members_invited_by ON members(invited_by) WHERE removed IS NULL;
CREATE INDEX audit_target ON audit(target, at);

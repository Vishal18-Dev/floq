-- When each login last used floq, for the owner's People screen. Empty until
-- the person next opens the app.
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_active_at text;

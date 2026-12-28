-- Add token_version column so role changes, password resets, and deactivations
-- immediately invalidate previously issued access tokens.
ALTER TABLE users
  ADD COLUMN token_version INT NOT NULL DEFAULT 0;

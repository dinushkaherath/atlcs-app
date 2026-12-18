ALTER TABLE account_content ADD COLUMN shared_id TEXT;

CREATE UNIQUE INDEX account_content_shared_id ON account_content(shared_id) WHERE shared_id IS NOT NULL;

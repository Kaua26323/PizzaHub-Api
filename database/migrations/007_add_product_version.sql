ALTER TABLE products
  ADD COLUMN version INTEGER NOT NULL DEFAULT 1,
  ADD CONSTRAINT products_version_positive CHECK (version > 0);

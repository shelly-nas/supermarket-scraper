-- Search by name for the public API (/search, /compare).
--
-- Both filter on `name ILIKE '%word%'`, which no b-tree index serves: every
-- search scanned all ~100,000 products (about 0.13 s, also without a match).
-- A trigram index (pg_trgm) serves ILIKE with wildcards on both sides.
--
-- Wrapped so a database without the pg_trgm extension still starts: search
-- then works as before, without the index.

DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_trgm;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'pg_trgm unavailable (%), name search stays without an index', SQLERRM;
END
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
    CREATE INDEX IF NOT EXISTS idx_products_name_trgm ON products USING gin (name gin_trgm_ops);
  END IF;
END
$$;

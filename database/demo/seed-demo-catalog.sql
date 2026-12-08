-- Demo catalog for local testing and Baskit's E2E scenarios: products at their
-- regular price, next to the demo offers in seed-demo.sql. NEVER loaded in
-- production.
--
-- Load it after seed-demo.sql AND after the API has started once: the catalog
-- columns (in_catalog, regular_price, ...) come from the API's migrations
-- (scraper/migrations/001_catalog.sql and later), which do not exist when the
-- database is first created.
--   docker compose exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < database/demo/seed-demo-catalog.sql
--
-- Guarded: a no-op when any product is in the catalog already.
DO $demo$
BEGIN

IF EXISTS (SELECT 1 FROM products WHERE in_catalog) THEN
  RAISE NOTICE 'seed-demo-catalog.sql: catalog already present, skipping demo catalog.';
  RETURN;
END IF;

-- The demo offers are catalog products too, at their price before the offer.
UPDATE products p
SET in_catalog = true, regular_price = d.original_price, price_source = 'supermarket',
    catalog_updated_at = now() - interval '1 day'
FROM discounts d
WHERE d.product_id = p.id AND d.active AND d.original_price IS NOT NULL;

-- Products that are not on offer, at their regular price.
INSERT INTO products (name, category, supermarket, brand, unit_size, regular_price, price_source,
                      in_catalog, catalog_updated_at, created_at, updated_at)
VALUES
  ('AH Volle melk 1L',               'Zuivel, eieren',            'Albert Heijn', 'AH',        '1 l',    1.29, 'supermarket', true, now() - interval '1 day', now() - interval '20 days', now() - interval '1 day'),
  ('AH Scharreleieren 10 stuks',     'Zuivel, eieren',            'Albert Heijn', 'AH',        '10 stuks', 3.49, 'supermarket', true, now() - interval '1 day', now() - interval '20 days', now() - interval '1 day'),
  ('AH Pindakaas 350g',              'Ontbijtgranen, beleg',      'Albert Heijn', 'AH',        '350 g',  2.19, 'supermarket', true, now() - interval '1 day', now() - interval '20 days', now() - interval '1 day'),
  ('Jumbo Halfvolle melk 1L',        'Zuivel',                    'Jumbo',        'Jumbo',     '1 l',    1.15, 'supermarket', true, now() - interval '1 day', now() - interval '20 days', now() - interval '1 day'),
  ('Jumbo Witte bollen 6 stuks',     'Brood en gebak',            'Jumbo',        'Jumbo',     '6 stuks', 1.59, 'supermarket', true, now() - interval '1 day', now() - interval '20 days', now() - interval '1 day'),
  ('Calvé Pindakaas 350g',           'Beleg',                     'Jumbo',        'Calvé',     '350 g',  3.29, 'supermarket', true, now() - interval '1 day', now() - interval '20 days', now() - interval '1 day'),
  ('Appels Elstar 1kg',              'Aardappelen groente fruit', 'Dirk',         NULL,        '1 kg',   2.49, 'supermarket', true, now() - interval '1 day', now() - interval '20 days', now() - interval '1 day'),
  ('Volkoren pasta 500g',            'Pasta rijst wereldkeuken',  'Dirk',         NULL,        '500 g',  0.99, 'supermarket', true, now() - interval '1 day', now() - interval '20 days', now() - interval '1 day'),
  ('Milbona Griekse yoghurt 1kg',    'Zuivel',                    'Lidl',         'Milbona',   '1 kg',   2.29, 'supermarket', true, now() - interval '1 day', now() - interval '20 days', now() - interval '1 day'),
  ('PLUS Roomboter 250g',            'Zuivel',                    'PLUS',         'PLUS',      '250 g',  2.79, 'supermarket', true, now() - interval '1 day', now() - interval '20 days', now() - interval '1 day'),
  ('Witte rijst 1kg',                'Rijst en pasta',            'Aldi',         NULL,        '1 kg',   1.49, 'supermarket', true, now() - interval '1 day', now() - interval '20 days', now() - interval '1 day'),
  ('Hoogvliet Tomaten 500g',         'Groente en fruit',          'Hoogvliet',    'Hoogvliet', '500 g',  1.39, 'supermarket', true, now() - interval '1 day', now() - interval '20 days', now() - interval '1 day')
ON CONFLICT (name, supermarket) DO NOTHING;

RAISE NOTICE 'seed-demo-catalog.sql: demo catalog loaded.';
END
$demo$;

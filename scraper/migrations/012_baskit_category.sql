-- Baskit's own product category (utils/BaskitCategory.ts), one set for every
-- supermarket next to the supermarket's own `category`. Filled by
-- PostgresProductController.updateBaskitCategories on startup and after every
-- run; null until then.

ALTER TABLE products ADD COLUMN IF NOT EXISTS baskit_category VARCHAR(20);

CREATE INDEX IF NOT EXISTS idx_products_baskit_category ON products(baskit_category);

COMMENT ON COLUMN products.baskit_category IS 'Baskit category key (produce, bakery, ...), derived from category and name';

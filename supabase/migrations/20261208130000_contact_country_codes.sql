-- Contacts store country as an ISO 3166-1 alpha-2 code (what orders write).
-- Convert the few hand-typed names to their codes so each country has one value.
UPDATE public.contacts SET country = 'AU' WHERE country ILIKE 'australia';
UPDATE public.contacts SET country = 'GB' WHERE country ILIKE ANY (ARRAY['united kingdom', 'uk', 'great britain', 'england', 'scotland', 'wales']);
UPDATE public.contacts SET country = 'NZ' WHERE country ILIKE 'new zealand';

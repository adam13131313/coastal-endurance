-- Postal address on contacts. Used to prefill the shipping address on a
-- gift-link checkout. `region` (state / county) and `country` already exist.
alter table public.contacts
  add column if not exists address_line1 text,
  add column if not exists address_line2 text,
  add column if not exists city text,
  add column if not exists postal_code text;

-- Gift offers: postage per parcel.
--
-- A bundle (e.g. the 12-month supply) ships as several parcels over the year,
-- so one postage charge isn't enough. The offer now records how many parcels
-- it ships as; shipping_cents stays the TOTAL postage charged (what
-- create-checkout puts on the Stripe session), and the gift page shows the
-- breakdown: parcels × per-parcel postage.

ALTER TABLE public.gift_offers
  ADD COLUMN IF NOT EXISTS parcels integer NOT NULL DEFAULT 1 CHECK (parcels BETWEEN 1 AND 24);

-- The return type changes, so the function has to be dropped first.
DROP FUNCTION IF EXISTS public.get_gift_offer(text);

CREATE FUNCTION public.get_gift_offer(p_token text)
RETURNS TABLE (
  recipient_name text,
  product_name text,
  variant_label text,
  quantity integer,
  currency text,
  unit_price_cents integer,
  shipping_cents integer,
  parcels integer,
  interval_months integer,
  allowed_countries text[],
  message text,
  status text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    g.recipient_name,
    p.name,
    v.label,
    g.quantity,
    g.currency,
    g.unit_price_cents,
    g.shipping_cents,
    g.parcels,
    v.default_interval_months,
    g.allowed_countries,
    g.message,
    CASE
      WHEN g.redeemed_at IS NOT NULL THEN 'redeemed'
      WHEN g.cancelled_at IS NOT NULL THEN 'cancelled'
      WHEN g.expires_at IS NOT NULL AND g.expires_at < now() THEN 'expired'
      ELSE 'active'
    END
  FROM public.gift_offers g
  JOIN public.product_variants v ON v.id = g.variant_id
  JOIN public.products p ON p.id = v.product_id
  WHERE g.token = p_token AND length(p_token) >= 32;
$$;

REVOKE ALL ON FUNCTION public.get_gift_offer(text) FROM public;
GRANT EXECUTE ON FUNCTION public.get_gift_offer(text) TO anon, authenticated;

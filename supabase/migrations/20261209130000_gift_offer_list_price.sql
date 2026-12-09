-- Gift offers: show the discount, not a cut-price item.
--
-- A gift link for 10 bottles at £40 should read "10 × £42.00 = £420.00, gift
-- discount -£380.00", not "10 × £4.00". get_gift_offer now also returns the
-- product's normal price (per item, in the offer's currency; null if the
-- product has no price in that currency) so the gift page can show the
-- discount. create-checkout charges the same way, via a one-off Stripe coupon.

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
  list_price_cents integer,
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
    CASE WHEN g.currency = 'AUD' THEN v.price_cents
         ELSE (SELECT vp.price_cents FROM public.variant_prices vp
               WHERE vp.variant_id = v.id AND vp.currency = g.currency) END,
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

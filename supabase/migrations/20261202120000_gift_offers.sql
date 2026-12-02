-- Gift offers: a pre-configured, single-use checkout link for one person.
-- e.g. "a free bottle for Conor, he pays A$20 postage to the UK".
--
-- A Stripe promotion code can't do this: coupons never touch shipping, and
-- normal checkout ties shipping to the order currency (AUD ships to AU only,
-- GBP ships to the UK free). A gift offer fixes the product price, the
-- currency, the postage and the destination countries up front, and
-- create-checkout honours them when it is given the offer's token.
--
-- Admins create and manage offers. The public /gift/:token page reads one
-- through get_gift_offer(), which returns display fields only.

CREATE TABLE IF NOT EXISTS public.gift_offers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- The link secret. 128 bits of randomness, hex — unguessable.
  token text NOT NULL UNIQUE DEFAULT replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''),
  contact_id uuid REFERENCES public.contacts(id) ON DELETE SET NULL,
  email text NOT NULL,
  recipient_name text,
  variant_id uuid NOT NULL REFERENCES public.product_variants(id),
  quantity integer NOT NULL DEFAULT 1 CHECK (quantity BETWEEN 1 AND 10),
  currency text NOT NULL DEFAULT 'AUD' CHECK (currency IN ('AUD', 'GBP', 'USD', 'EUR', 'NZD')),
  unit_price_cents integer NOT NULL DEFAULT 0 CHECK (unit_price_cents >= 0),
  shipping_cents integer NOT NULL DEFAULT 0 CHECK (shipping_cents >= 0),
  shipping_label text NOT NULL DEFAULT 'International standard (tracked)',
  allowed_countries text[] NOT NULL CHECK (cardinality(allowed_countries) > 0),
  message text,
  expires_at timestamptz,
  cancelled_at timestamptz,
  redeemed_at timestamptz,
  order_id uuid REFERENCES public.orders(id) ON DELETE SET NULL,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- Stripe Checkout needs something to charge: a free product with free
  -- postage has nothing to pay. (Use a field-team code for a fully free bottle.)
  CONSTRAINT gift_offer_not_zero CHECK (unit_price_cents * quantity + shipping_cents > 0)
);

CREATE INDEX IF NOT EXISTS gift_offers_contact_idx ON public.gift_offers (contact_id);

ALTER TABLE public.gift_offers ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admins manage gift_offers" ON public.gift_offers;
CREATE POLICY "Admins manage gift_offers" ON public.gift_offers
  FOR ALL TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());

-- Which gift offer (if any) an order came from. The webhook uses it to mark
-- the offer redeemed once payment succeeds.
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS gift_offer_id uuid REFERENCES public.gift_offers(id) ON DELETE SET NULL;

-- Public read for the gift page: display fields only, by token. No email, no
-- contact id. Status is computed so the page can say "already used" etc.
CREATE OR REPLACE FUNCTION public.get_gift_offer(p_token text)
RETURNS TABLE (
  recipient_name text,
  product_name text,
  variant_label text,
  quantity integer,
  currency text,
  unit_price_cents integer,
  shipping_cents integer,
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

import Stripe from "npm:stripe@17";
import { createClient } from "npm:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const STRIPE_SECRET_KEY = Deno.env.get("STRIPE_SECRET_KEY")!;

const SITE_FALLBACK = "https://coastal-endurance.vercel.app";

const ALLOWED_ORIGINS = [
  "https://coastalendurance.com",
  "https://www.coastalendurance.com",
];

function originAllowed(origin: string | null): boolean {
  return (
    origin != null &&
    (ALLOWED_ORIGINS.includes(origin) ||
      /^https:\/\/coastal-endurance[a-z0-9-]*\.vercel\.app$/.test(origin) ||
      /^http:\/\/localhost(:\d+)?$/.test(origin))
  );
}

function corsHeadersFor(origin: string | null): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": originAllowed(origin) ? origin! : ALLOWED_ORIGINS[0],
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Vary": "Origin",
  };
}

// Best-effort: pull the user id from the caller's Supabase JWT (if signed in).
function userIdFromAuth(header: string | null): string | null {
  if (!header?.startsWith("Bearer ")) return null;
  const token = header.slice(7).trim();
  const parts = token.split(".");
  if (parts.length < 2) return null;
  try {
    const payload = parts[1].replaceAll("-", "+").replaceAll("_", "/");
    const claims = JSON.parse(atob(payload.padEnd(Math.ceil(payload.length / 4) * 4, "=")));
    return claims?.role === "authenticated" && typeof claims.sub === "string" ? claims.sub : null;
  } catch {
    return null;
  }
}

const stripe = new Stripe(STRIPE_SECRET_KEY, {
  httpClient: Stripe.createFetchHttpClient(),
});

// Per-IP rate limit via the hit_rate_limit RPC. IP is hashed (no raw IP stored).
// Fails OPEN (returns false) on any error so a hiccup never blocks real customers.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function rateLimited(admin: any, prefix: string, req: Request, max: number, windowSeconds: number): Promise<boolean> {
  try {
    const ip = (req.headers.get("x-forwarded-for") ?? req.headers.get("x-real-ip") ?? "").split(",")[0].trim() || "0.0.0.0";
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("ce-rl-v1:" + ip));
    const hex = [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 24);
    const { data } = await admin.rpc("hit_rate_limit", { p_key: `${prefix}:${hex}`, p_max: max, p_window_seconds: windowSeconds });
    return data === false;
  } catch {
    return false;
  }
}

interface IncomingItem {
  variantId: string;
  quantity: number;
  deliveryDates?: string[];
}

const isIsoDate = (s: unknown): s is string =>
  typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);

// The 27 EU member states (ISO 3166-1 alpha-2) — the EUR shipping region.
const EU_COUNTRIES = [
  "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU",
  "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE",
] as const;

// Shipping is tied to the order currency (customers choose currency on-site and
// each maps to a region). AUD/GBP/NZD ship with FREE standard shipping plus an
// express upgrade — NZ is treated as near-home and we absorb the ~A$16–20 of AU
// Post. USD/EUR ship internationally with a single flat, cost-recovery rate —
// AU Post is ~AU$25–33 to the US/EU for a ~200 g parcel, so 20.00 in the order
// currency roughly covers postage. Amounts are minor units.
function shippingParamsFor(orderCurrency: string): {
  shipping_address_collection: Stripe.Checkout.SessionCreateParams.ShippingAddressCollection;
  shipping_options: Stripe.Checkout.SessionCreateParams.ShippingOption[];
} {
  const currency = orderCurrency.toLowerCase();
  const rate = (
    amount: number, display_name: string, min: number, max: number,
  ): Stripe.Checkout.SessionCreateParams.ShippingOption => ({
    shipping_rate_data: {
      type: "fixed_amount",
      fixed_amount: { amount, currency },
      display_name,
      delivery_estimate: {
        minimum: { unit: "business_day", value: min },
        maximum: { unit: "business_day", value: max },
      },
    },
  });
  const domestic = [rate(0, "Standard (free)", 3, 7), rate(995, "Express", 1, 3)];
  switch (orderCurrency) {
    case "GBP":
      return { shipping_address_collection: { allowed_countries: ["GB"] }, shipping_options: domestic };
    case "NZD":
      // Express costs more to NZ than domestically, so it doesn't reuse `domestic`.
      return {
        shipping_address_collection: { allowed_countries: ["NZ"] },
        shipping_options: [rate(0, "Standard (free)", 3, 7), rate(1295, "Express", 1, 3)],
      };
    case "USD":
      return {
        shipping_address_collection: { allowed_countries: ["US"] },
        shipping_options: [rate(2000, "International standard (tracked)", 6, 12)],
      };
    case "EUR":
      return {
        shipping_address_collection: { allowed_countries: [...EU_COUNTRIES] },
        shipping_options: [rate(2000, "International standard (tracked)", 6, 12)],
      };
    default: // AUD
      return { shipping_address_collection: { allowed_countries: ["AU"] }, shipping_options: domestic };
  }
}

interface GiftOffer {
  id: string;
  contact_id: string | null;
  email: string;
  recipient_name: string | null;
  variant_id: string;
  quantity: number;
  currency: string;
  unit_price_cents: number;
  shipping_cents: number;
  shipping_label: string;
  allowed_countries: string[];
  expires_at: string | null;
  cancelled_at: string | null;
  redeemed_at: string | null;
}

// Prefill a gift-link checkout with the recipient's saved postal address.
// Checkout only prefills an address from a Stripe Customer, so find or create
// one for the gift email and set its shipping address. Only done when the
// contact's address is complete and in a country the gift ships to. Fails
// open: any error returns null and checkout just asks for the address.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function giftCustomerId(admin: any, g: GiftOffer): Promise<string | null> {
  try {
    if (!g.contact_id) return null;
    const { data } = await admin
      .from("contacts")
      .select("name, address_line1, address_line2, city, region, postal_code, country")
      .eq("id", g.contact_id)
      .maybeSingle();
    const c = data as {
      name: string | null; address_line1: string | null; address_line2: string | null;
      city: string | null; region: string | null; postal_code: string | null; country: string | null;
    } | null;
    if (!c?.address_line1 || !c.city || !c.postal_code || !c.country) return null;
    if (!g.allowed_countries.includes(c.country)) return null;
    const name = g.recipient_name || c.name || undefined;
    const address = {
      line1: c.address_line1,
      line2: c.address_line2 || undefined,
      city: c.city,
      state: c.region || undefined,
      postal_code: c.postal_code,
      country: c.country,
    };
    const details = { email: g.email, name, address, shipping: { name: name ?? g.email, address } };
    const existing = await stripe.customers.list({ email: g.email, limit: 1 });
    const customer = existing.data[0]
      ? await stripe.customers.update(existing.data[0].id, details)
      : await stripe.customers.create(details);
    return customer.id;
  } catch (e) {
    console.error("gift customer prefill failed", e);
    return null;
  }
}

// Delivery estimate (business days after dispatch) for gift-link shipping, by
// destination. GB is Australia Post's quoted 4–7 days; anywhere else falls
// back to a conservative international estimate.
const GIFT_DELIVERY_DAYS: Record<string, [number, number]> = { GB: [4, 7] };
const GIFT_DELIVERY_DEFAULT: [number, number] = [6, 12];

// A gift offer carries its own postage and destination list, regardless of
// currency (e.g. GBP pricing, shipping to the UK at £19.50 a parcel).
function giftShippingParams(g: GiftOffer): ReturnType<typeof shippingParamsFor> {
  // With several allowed countries, quote the widest window among them.
  const windows = g.allowed_countries.map((c) => GIFT_DELIVERY_DAYS[c] ?? GIFT_DELIVERY_DEFAULT);
  const min = Math.min(...windows.map((w) => w[0]));
  const max = Math.max(...windows.map((w) => w[1]));
  return {
    shipping_address_collection: {
      allowed_countries: g.allowed_countries as Stripe.Checkout.SessionCreateParams.ShippingAddressCollection.AllowedCountry[],
    },
    shipping_options: [{
      shipping_rate_data: {
        type: "fixed_amount",
        fixed_amount: { amount: g.shipping_cents, currency: g.currency.toLowerCase() },
        display_name: g.shipping_label,
        delivery_estimate: {
          minimum: { unit: "business_day", value: min },
          maximum: { unit: "business_day", value: max },
        },
      },
    }],
  };
}

Deno.serve(async (req) => {
  const origin = req.headers.get("Origin");
  const cors = corsHeadersFor(origin);
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...cors, "Content-Type": "application/json" },
    });

  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  try {
    const body = await req.json().catch(() => ({}));
    let rawItems: IncomingItem[] = Array.isArray(body?.items) ? body.items : [];
    let email: string | undefined =
      typeof body?.email === "string" && body.email.includes("@") ? body.email : undefined;
    // Collect in person instead of shipping. Pickup orders skip address
    // collection and the dispatch/delivery schedule; the customer arranges
    // collection with us afterwards.
    let pickup = body?.fulfillment === "pickup";
    // Gift offer: a pre-configured single-use link (see the gift_offers
    // migration). Its token replaces the cart: product, price, currency,
    // postage and destination all come from the offer row, never the client.
    const giftToken = typeof body?.giftToken === "string" && /^[a-f0-9]{32,128}$/.test(body.giftToken) ? body.giftToken : null;
    const attr = body?.attribution && typeof body.attribution === "object" ? (body.attribution as Record<string, unknown>) : null;
    const str = (v: unknown) => (typeof v === "string" && v.length > 0 ? v.slice(0, 300) : null);

    if (rawItems.length === 0 && !giftToken) return json({ error: "Your cart is empty." }, 400);

    const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
      auth: { persistSession: false },
    });

    // Abuse guard: cap checkout-session creation per IP (carding / order spam).
    if (await rateLimited(admin, "checkout", req, 10, 60)) {
      return json({ error: "Too many requests. Please wait a moment and try again." }, 429);
    }

    let gift: GiftOffer | null = null;
    if (giftToken) {
      const { data: g } = await admin
        .from("gift_offers")
        .select("id, contact_id, email, recipient_name, variant_id, quantity, currency, unit_price_cents, shipping_cents, shipping_label, allowed_countries, expires_at, cancelled_at, redeemed_at")
        .eq("token", giftToken)
        .maybeSingle();
      if (!g) return json({ error: "This gift link isn't valid." }, 404);
      if (g.redeemed_at) return json({ error: "This gift has already been claimed." }, 410);
      if (g.cancelled_at || (g.expires_at && new Date(g.expires_at) < new Date())) {
        return json({ error: "This gift link has expired." }, 410);
      }
      gift = g as GiftOffer;
      rawItems = [{ variantId: gift.variant_id, quantity: gift.quantity }];
      email = gift.email || undefined;
      pickup = false;
    }

    // Load authoritative variant + product data (never trust client prices).
    const variantIds = [...new Set(rawItems.map((i) => i.variantId))];
    const { data: variants, error: vErr } = await admin
      .from("product_variants")
      .select("id, label, price_cents, bottles, deliveries_count, default_interval_months, is_bundle, product_id, products(name, currency, stock_quantity, active)")
      .in("id", variantIds)
      .eq("active", true);

    if (vErr) {
      console.error("variant lookup failed", vErr);
      return json({ error: "Could not load products." }, 500);
    }

    const byId = new Map((variants ?? []).map((v) => [v.id, v]));

    // Resolve pricing currency (authoritative, server-side). AUD is the base on
    // product_variants; other currencies come from variant_prices. Only switch
    // currency if EVERY variant has a price in it, else fall back to AUD.
    const reqCurrency = ["GBP", "USD", "EUR", "NZD"].includes(body?.currency) ? body.currency : "AUD";
    let priceByVariant = new Map<string, number>();
    let orderCurrency = "AUD";
    // Gift below the normal price: charge the normal price with a one-off
    // Stripe coupon for the difference, so checkout and the receipt read
    // "10 × £42.00, gift discount -£380.00" rather than "10 × £4.00".
    let giftCoupon: string | null = null;
    let giftDiscountCents = 0;
    if (gift) {
      // The offer fixes both currency and price.
      orderCurrency = gift.currency;
      priceByVariant = new Map([[gift.variant_id, gift.unit_price_cents]]);
      const gv = byId.get(gift.variant_id);
      let listUnit: number | null = gift.currency === "AUD" ? gv?.price_cents ?? null : null;
      if (gift.currency !== "AUD") {
        const { data: lp } = await admin.from("variant_prices").select("price_cents")
          .eq("variant_id", gift.variant_id).eq("currency", gift.currency).maybeSingle();
        listUnit = lp?.price_cents ?? null;
      }
      const qty = Math.max(1, Math.floor(Number(gift.quantity) || 1));
      if (listUnit && listUnit > gift.unit_price_cents) {
        const discount = (listUnit - gift.unit_price_cents) * qty;
        const pct = Math.round((discount / (listUnit * qty)) * 100);
        try {
          const coupon = await stripe.coupons.create({
            amount_off: discount,
            currency: gift.currency.toLowerCase(),
            duration: "once",
            max_redemptions: 1,
            name: pct >= 100 ? "Gift: on us" : `Gift discount: ${pct}% off`,
            metadata: { gift_offer_id: gift.id },
          });
          giftCoupon = coupon.id;
          giftDiscountCents = discount;
          priceByVariant = new Map([[gift.variant_id, listUnit]]);
        } catch (e) {
          // Fall back to charging the gift price directly.
          console.error("gift coupon create failed", e);
        }
      }
    } else if (reqCurrency !== "AUD") {
      const { data: vp } = await admin.from("variant_prices").select("variant_id, price_cents").eq("currency", reqCurrency).in("variant_id", variantIds);
      const m = new Map((vp ?? []).map((p) => [p.variant_id, p.price_cents]));
      if (variantIds.every((id) => m.has(id))) { priceByVariant = m; orderCurrency = reqCurrency; }
    }
    const priceFor = (v: { id: string; price_cents: number }) => priceByVariant.get(v.id) ?? v.price_cents;

    // Build line items + tally bottles per product (the webhook decrements stock;
    // low or zero stock never blocks a sale — we can always make more).
    const lineItems: Stripe.Checkout.SessionCreateParams.LineItem[] = [];
    const bottlesPerProduct = new Map<string, number>();
    type ResolvedItem = { incoming: IncomingItem; variant: NonNullable<ReturnType<typeof byId.get>> };
    const resolved: ResolvedItem[] = [];
    let subtotalCents = 0;

    for (const item of rawItems) {
      const variant = byId.get(item.variantId);
      const product = variant?.products;
      if (!variant || !product || !product.active) {
        return json({ error: "An item in your cart is no longer available." }, 400);
      }
      const quantity = Math.max(1, Math.floor(Number(item.quantity) || 1));
      const unit = priceFor(variant);
      subtotalCents += unit * quantity;
      bottlesPerProduct.set(
        variant.product_id,
        (bottlesPerProduct.get(variant.product_id) ?? 0) + variant.bottles * quantity,
      );
      resolved.push({ incoming: { ...item, quantity }, variant });
      lineItems.push({
        quantity,
        price_data: {
          currency: orderCurrency.toLowerCase(),
          unit_amount: unit,
          product_data: { name: `${product.name}, ${variant.label}` },
        },
      });
    }

    const currency = orderCurrency;
    const userId = userIdFromAuth(req.headers.get("Authorization"));

    // Create a pending order; the webhook flips it to paid on payment success.
    const { data: order, error: oErr } = await admin
      .from("orders")
      .insert({
        user_id: userId,
        email: email ?? "",
        status: "pending",
        currency,
        subtotal_cents: subtotalCents,
        total_cents: subtotalCents - giftDiscountCents,
        fulfillment_method: pickup ? "pickup" : "ship",
        ...(gift ? { gift_offer_id: gift.id } : {}),
      })
      .select("id")
      .single();

    if (oErr || !order) {
      console.error("order insert failed", oErr);
      return json({ error: "Could not start checkout." }, 500);
    }

    // Best-effort attribution (columns exist after the order_attribution migration).
    if (attr) {
      const { error: attrErr } = await admin
        .from("orders")
        .update({
          utm_source: str(attr.utm_source),
          utm_medium: str(attr.utm_medium),
          utm_campaign: str(attr.utm_campaign),
          referrer: str(attr.referrer),
        })
        .eq("id", order.id);
      if (attrErr) console.warn("attribution not stored (apply order_attribution migration?)", attrErr.message);
    }

    // Order items.
    const { data: insertedItems, error: iErr } = await admin
      .from("order_items")
      .insert(
        resolved.map((r) => ({
          order_id: order.id,
          variant_id: r.variant.id,
          product_name: r.variant.products?.name ?? "Field Oil 001",
          variant_label: r.variant.label,
          quantity: r.incoming.quantity,
          // The price actually charged, in the order's currency — not the AUD
          // base on product_variants, which would leave a GBP order carrying AUD
          // line items.
          unit_price_cents: priceFor(r.variant),
          bottles_each: r.variant.bottles,
        })),
      )
      .select("id, variant_id");

    if (iErr || !insertedItems) {
      console.error("order_items insert failed", iErr);
      return json({ error: "Could not start checkout." }, 500);
    }

    // Delivery schedule rows: bundles use the chosen/validated dates; singles ship once.
    const deliveries: Array<{
      order_id: string;
      order_item_id: string;
      sequence: number;
      scheduled_for: string;
    }> = [];
    const today = new Date().toISOString().slice(0, 10);
    // Orders open now; nothing ships before this date. Keep in sync with
    // FIRST_SHIP_DATE in src/lib/catalog.ts.
    const FIRST_SHIP_DATE = "2026-08-10";
    const firstShip = today > FIRST_SHIP_DATE ? today : FIRST_SHIP_DATE;
    const floor = (d: string) => (d < firstShip ? firstShip : d);

    for (const r of resolved) {
      if (pickup) break; // pickup orders have no shipment schedule — collected in person
      const itemRow = insertedItems.find((x) => x.variant_id === r.variant.id);
      if (!itemRow) continue;
      if (r.variant.is_bundle) {
        const provided = (r.incoming.deliveryDates ?? []).filter(isIsoDate);
        const dates =
          provided.length === r.variant.deliveries_count
            ? provided.map(floor)
            : defaultDates(r.variant.deliveries_count, r.variant.default_interval_months, firstShip);
        dates.forEach((d, idx) =>
          deliveries.push({ order_id: order.id, order_item_id: itemRow.id, sequence: idx + 1, scheduled_for: d }),
        );
      } else {
        deliveries.push({ order_id: order.id, order_item_id: itemRow.id, sequence: 1, scheduled_for: firstShip });
      }
    }
    if (deliveries.length > 0) {
      const { error: dErr } = await admin.from("order_deliveries").insert(deliveries);
      if (dErr) console.error("order_deliveries insert failed", dErr);
    }

    const siteBase = originAllowed(origin) ? origin! : SITE_FALLBACK;

    const giftCustomer = gift ? await giftCustomerId(admin, gift) : null;

    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      // Pin to card (covers Apple Pay / Google Pay wallets) and exclude Link,
      // so no customer is funnelled into Link's phone-verification step.
      payment_method_types: ["card"],
      // Let customers enter a field-team / promo code at checkout.
      // (Not on a gift link: the price is already set, and a 100%-off coupon on
      // top would only zero the product, which is already free.)
      // (Stripe takes either promo codes or a fixed discount, not both.)
      ...(giftCoupon ? { discounts: [{ coupon: giftCoupon }] } : { allow_promotion_codes: !gift }),
      line_items: lineItems,
      // A gift with a saved address goes through a Stripe Customer so the
      // shipping form is prefilled; the recipient can still change it.
      ...(giftCustomer
        ? { customer: giftCustomer, customer_update: { shipping: "auto" as const, name: "auto" as const } }
        : { customer_email: email }),
      success_url: `${siteBase}/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${siteBase}/checkout/cancel`,
      // Shipping by currency/region: AUD→AU, GBP→UK and NZD→NZ ship free (standard)
      // with an express upgrade; USD→US and EUR→EU-27 pay a flat international rate.
      // (Pickup path is retained but no longer offered in the UI.)
      ...(pickup ? {} : gift ? giftShippingParams(gift) : shippingParamsFor(orderCurrency)),
      phone_number_collection: { enabled: true },
      metadata: { order_id: order.id, ...(gift ? { gift_offer_id: gift.id } : {}) },
      payment_intent_data: { metadata: { order_id: order.id } },
    });

    await admin
      .from("orders")
      .update({ stripe_checkout_session_id: session.id })
      .eq("id", order.id);

    return json({ url: session.url });
  } catch (e) {
    console.error("create-checkout error", e);
    return json({ error: "Unexpected error starting checkout." }, 500);
  }
});

function defaultDates(count: number, intervalMonths: number, baseIso: string): string[] {
  const out: string[] = [];
  const from = new Date(baseIso + "T00:00:00");
  for (let i = 0; i < count; i++) {
    const d = new Date(from);
    d.setMonth(d.getMonth() + i * intervalMonths);
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

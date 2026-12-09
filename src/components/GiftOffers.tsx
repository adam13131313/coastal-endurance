import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { sb, fmtDate, type Contact } from "@/lib/crm";
import { toCountryCode } from "@/lib/countries";
import {
  formatMoney, COUNTRY_NAMES, CURRENCIES, DEFAULT_POSTAGE_AUD, fromAud, parcelsPhrase, giftUrl,
} from "@/lib/gift";

// Gift links for one contact (Admin → Customers → contact page). A gift link is
// a single-use checkout with the product price, currency, postage and
// destination fixed up front — e.g. a free bottle, £19.50 postage to the UK.
// Opening it takes the recipient straight to a Stripe checkout built from the
// offer; the order lands in Orders/Fulfilment like any other and the link
// marks itself claimed.
//
// Postage is entered PER PARCEL and multiplied by the number of parcels the
// product ships as: the 12-month supply is 4 bottles sent one every 3 months,
// so it's 4 × postage. The total is what Stripe charges; the gift page and
// the Stripe checkout both show the breakdown.
//
// Quantity sends several of the product at once (e.g. 10 single bottles).
// They travel together, so a quantity never adds parcels: 10 single bottles
// are one parcel, at whatever postage is entered for that parcel.

interface Variant {
  id: string; label: string; price_cents: number; bottles: number; deliveries_count: number; default_interval_months: number;
  products: { name: string } | null;
  variant_prices: { currency: string; price_cents: number }[];
}
interface Offer {
  id: string; token: string; variant_id: string; quantity: number; currency: string;
  unit_price_cents: number; shipping_cents: number; parcels: number; allowed_countries: string[];
  expires_at: string | null; cancelled_at: string | null; redeemed_at: string | null;
  order_id: string | null; created_at: string;
}

const inputCls = "w-full px-2 py-1.5 border border-border bg-background text-sm rounded-none focus:outline-none focus:ring-1 focus:ring-foreground";
const label = "font-typewriter text-[10px] uppercase tracking-widest text-muted-foreground";

const statusOf = (o: Offer) =>
  o.redeemed_at ? `claimed ${fmtDate(o.redeemed_at)}`
  : o.cancelled_at ? "cancelled"
  : o.expires_at && new Date(o.expires_at) < new Date() ? "expired"
  : "open";

// A variant's normal price in a currency (AUD is the base on product_variants).
const priceIn = (v: Variant | undefined, currency: string): number | null => {
  if (!v) return null;
  if (currency === "AUD") return v.price_cents;
  return v.variant_prices.find((p) => p.currency === currency)?.price_cents ?? null;
};

// The shop's own AUD → currency rate, taken from a variant's two prices.
const rateFor = (variants: Variant[], currency: string): number => {
  if (currency === "AUD") return 1;
  for (const v of variants) {
    const local = priceIn(v, currency);
    if (local && v.price_cents) return local / v.price_cents;
  }
  return 1;
};

const toCents = (s: string) => Math.round((Number(s) || 0) * 100);

// Discount (as a percentage of the normal price) and price each are two views
// of the same number: typing one fills in the other.
const validPct = (s: string) => s.trim() !== "" && Number.isFinite(Number(s)) && Number(s) >= 0 && Number(s) <= 100;
const priceForDiscount = (normal: number | null, pct: string): string | null =>
  normal == null || !validPct(pct) ? null : (Math.round((normal * (100 - Number(pct))) / 100) / 100).toFixed(2);
const discountForPrice = (normal: number | null, price: string): string => {
  if (!normal || price.trim() === "" || !Number.isFinite(Number(price))) return "";
  const pct = Math.round((1 - toCents(price) / normal) * 1000) / 10;
  return pct >= 0 && pct <= 100 ? String(pct) : "";
};

const GiftOffers = ({ contact }: { contact: Contact }) => {
  const [variants, setVariants] = useState<Variant[]>([]);
  const [offers, setOffers] = useState<Offer[]>([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  // Default destination: the contact's own country (unless that's home, AU),
  // provided gift links can ship there; otherwise the UK.
  const contactCountry = toCountryCode(contact.country);
  const startCountry = contactCountry && contactCountry !== "AU" && COUNTRY_NAMES[contactCountry] ? contactCountry : "GB";
  const startCurrency = (CURRENCIES as readonly string[]).includes(contact.preferred_currency) ? contact.preferred_currency : "AUD";
  const [form, setForm] = useState({
    variantId: "", quantity: "1", currency: startCurrency, price: "0", discount: "100", country: startCountry,
    postage: "", expiresDays: "30", message: "",
  });

  const load = useCallback(async () => {
    const [v, o] = await Promise.all([
      sb.from("product_variants")
        .select("id, label, price_cents, bottles, deliveries_count, default_interval_months, products(name), variant_prices(currency, price_cents)")
        .eq("active", true).order("price_cents"),
      sb.from("gift_offers").select("*").eq("contact_id", contact.id).order("created_at", { ascending: false }),
    ]);
    setVariants((v.data as Variant[]) ?? []);
    setOffers((o.data as Offer[]) ?? []);
  }, [contact.id]);

  useEffect(() => { load(); }, [load]);

  // Default postage per parcel for a destination, in the chosen currency.
  const defaultPostage = useCallback((country: string, currency: string) => {
    const aud = DEFAULT_POSTAGE_AUD[country] ?? 2000;
    return (fromAud(aud, rateFor(variants, currency)) / 100).toFixed(2);
  }, [variants]);

  // Once variants load: pick the first product and fill the postage default.
  useEffect(() => {
    if (variants.length === 0) return;
    setForm((f) => ({
      ...f,
      variantId: f.variantId || variants[0].id,
      postage: f.postage || defaultPostage(f.country, f.currency),
    }));
  }, [variants, defaultPostage]);

  const variant = variants.find((v) => v.id === form.variantId);
  const parcels = Math.max(1, variant?.deliveries_count ?? 1);
  const qtyValid = /^\d+$/.test(form.quantity.trim()) && Number(form.quantity) >= 1 && Number(form.quantity) <= 50;
  const quantity = qtyValid ? Number(form.quantity) : 1;
  const priceCents = toCents(form.price); // per item
  const productTotal = priceCents * quantity;
  const perParcel = toCents(form.postage);
  const postageTotal = perParcel * parcels;
  const total = productTotal + postageTotal;
  // Bottles in each parcel: a bundle's bottles are spread over its parcels.
  const bottlesPerParcel = Math.max(1, Math.round(((variant?.bottles ?? 1) * quantity) / parcels));
  const normal = priceIn(variant, form.currency);
  const pctOff = discountForPrice(normal, form.price);
  const offText = pctOff && Number(pctOff) > 0 && Number(pctOff) < 100 ? ` (${pctOff}% off)` : "";
  // Below the normal price, the recipient sees the normal price less a gift
  // discount (gift page, Stripe checkout and receipt), so preview it that way.
  const listTotal = normal != null && normal > priceCents ? normal * quantity : null;
  const pctWhole = listTotal ? Math.round(((listTotal - productTotal) / listTotal) * 100) : 0;
  const countryName = COUNTRY_NAMES[form.country] ?? form.country;

  // Shown as the shipping line on the Stripe checkout, so the parcel count is
  // spelled out there too.
  const shippingLabel = useMemo(() => {
    const base = form.country === "AU" ? "Postage" : "Tracked postage";
    const each = bottlesPerParcel > 1 ? `, ${bottlesPerParcel} bottles in each` : "";
    if (parcels > 1) {
      return `${base}: ${parcels} parcels × ${formatMoney(perParcel, form.currency)} (one every ${variant?.default_interval_months ?? 3} months${each})`;
    }
    if (bottlesPerParcel > 1) return `${base}: 1 parcel (all ${bottlesPerParcel} bottles together)`;
    return form.country === "AU" ? "Standard" : "International standard (tracked)";
  }, [form.country, form.currency, parcels, perParcel, bottlesPerParcel, variant?.default_interval_months]);

  const setCountry = (country: string) => setForm((f) => ({ ...f, country, postage: defaultPostage(country, f.currency) }));
  // Changing product or currency keeps the discount and reprices from it.
  const setCurrency = (currency: string) => setForm((f) => ({
    ...f, currency, postage: defaultPostage(f.country, currency),
    price: priceForDiscount(priceIn(variants.find((v) => v.id === f.variantId), currency), f.discount) ?? f.price,
  }));
  const setVariant = (variantId: string) => setForm((f) => ({
    ...f, variantId,
    price: priceForDiscount(priceIn(variants.find((v) => v.id === variantId), f.currency), f.discount) ?? f.price,
  }));
  const setDiscount = (discount: string) => setForm((f) => ({ ...f, discount, price: priceForDiscount(normal, discount) ?? f.price }));
  const setPrice = (price: string) => setForm((f) => ({ ...f, price, discount: discountForPrice(normal, price) }));

  const copy = async (token: string) => {
    await navigator.clipboard.writeText(giftUrl(token)).catch(() => {});
    toast.success("Gift link copied");
  };

  const create = async () => {
    const country = form.country.trim().toUpperCase();
    if (!variant) return toast.error("Pick a product");
    if (form.discount.trim() !== "" && !validPct(form.discount)) return toast.error("Discount must be between 0 and 100%");
    if (!qtyValid) return toast.error("Quantity must be a whole number from 1 to 50");
    if (!Number.isFinite(Number(form.price)) || Number(form.price) < 0 || !Number.isFinite(Number(form.postage)) || Number(form.postage) < 0) {
      return toast.error("Price and postage must be numbers");
    }
    if (!/^[A-Z]{2}$/.test(country)) return toast.error("Country must be a 2-letter code, e.g. GB");
    if (total === 0) return toast.error("Nothing to pay. For a completely free bottle use a field-team code instead.");
    setBusy(true);
    const { data: u } = await supabase.auth.getUser();
    const days = Number(form.expiresDays);
    const { data, error } = await sb.from("gift_offers").insert({
      contact_id: contact.id,
      email: contact.email,
      recipient_name: contact.name,
      variant_id: variant.id,
      quantity,
      currency: form.currency,
      unit_price_cents: priceCents,
      shipping_cents: postageTotal,
      parcels,
      shipping_label: shippingLabel,
      allowed_countries: [country],
      message: form.message.trim() || null,
      expires_at: days > 0 ? new Date(Date.now() + days * 86400000).toISOString() : null,
      created_by: u?.user?.email ?? null,
    }).select("token").single();
    if (!error && data) {
      await sb.from("contact_events").insert({
        contact_id: contact.id, type: "gift_link_created", actor: u?.user?.email ?? "admin",
        note: `Gift link created: ${quantity > 1 ? `${quantity} × ` : ""}${variant.label} at ${formatMoney(productTotal, form.currency)}${offText} + ${parcels > 1 ? `${parcels} × ${formatMoney(perParcel, form.currency)}` : formatMoney(perParcel, form.currency)} postage to ${country}`,
        meta: {},
      });
    }
    setBusy(false);
    if (error || !data) return toast.error(error?.message ?? "Could not create the gift link");
    await copy(data.token);
    setOpen(false);
    load();
  };

  const cancel = async (id: string) => {
    if (!confirm("Cancel this gift link? It will stop working.")) return;
    const { error } = await sb.from("gift_offers").update({ cancelled_at: new Date().toISOString() }).eq("id", id);
    if (error) return toast.error(error.message);
    load();
  };

  const variantName = (id: string) => {
    const v = variants.find((x) => x.id === id);
    return v ? `${v.products?.name ?? ""}, ${v.label}` : "Product";
  };

  return (
    <div>
      <div className="flex items-center justify-between mb-1">
        <p className="font-typewriter text-[11px] uppercase tracking-widest text-muted-foreground">Gift links</p>
        {!open && <button onClick={() => setOpen(true)} className="btn-outline text-xs px-3 py-1.5">New gift link</button>}
      </div>

      {open && (
        <div className="border border-border p-3 space-y-3 mb-2">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 sm:col-span-2 block">
              <span className={label}>Product</span>
              <select value={form.variantId} onChange={(e) => setVariant(e.target.value)} className={inputCls}>
                {variants.map((v) => <option key={v.id} value={v.id}>{v.products?.name}, {v.label}</option>)}
              </select>
            </label>
            <label className="space-y-1 block">
              <span className={label}>Quantity</span>
              <input inputMode="numeric" value={form.quantity} onChange={(e) => setForm({ ...form, quantity: e.target.value })} className={inputCls} />
              {!qtyValid && <span className="block text-[10px] font-body text-destructive">A whole number from 1 to 50.</span>}
            </label>
            <label className="space-y-1 block">
              <span className={label}>Charge in</span>
              <select value={form.currency} onChange={(e) => setCurrency(e.target.value)} className={inputCls}>
                {CURRENCIES.map((c) => <option key={c} value={c}>{c}{c === contact.preferred_currency ? " (their currency)" : ""}</option>)}
              </select>
            </label>
            <label className="space-y-1 block">
              <span className={label}>Ship to</span>
              <select value={form.country} onChange={(e) => setCountry(e.target.value)} className={inputCls}>
                {Object.entries(COUNTRY_NAMES).map(([code, name]) => <option key={code} value={code}>{name.replace(/^the /, "")} ({code})</option>)}
              </select>
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1 block">
                <span className={label}>Discount %</span>
                <input inputMode="decimal" value={form.discount} onChange={(e) => setDiscount(e.target.value)} disabled={normal == null} placeholder={normal == null ? "n/a" : "e.g. 20"} className={inputCls} />
              </label>
              <label className="space-y-1 block">
                <span className={label}>Price {quantity > 1 ? "each " : ""}({form.currency})</span>
                <input inputMode="decimal" value={form.price} onChange={(e) => setPrice(e.target.value)} className={inputCls} />
              </label>
              <span className="col-span-2 text-[10px] font-body text-muted-foreground">
                {normal != null ? `Normally ${formatMoney(normal, form.currency)}${quantity > 1 ? " each" : ""}. Type a discount or a price; the other fills in.` : `No ${form.currency} list price for this product, so enter the price.`}
              </span>
            </div>
            <label className="space-y-1 block">
              <span className={label}>Postage per parcel ({form.currency})</span>
              <input inputMode="decimal" value={form.postage} onChange={(e) => setForm({ ...form, postage: e.target.value })} className={inputCls} />
            </label>
            <label className="space-y-1 block">
              <span className={label}>Expires after (days, 0 = never)</span>
              <input inputMode="numeric" value={form.expiresDays} onChange={(e) => setForm({ ...form, expiresDays: e.target.value })} className={inputCls} />
            </label>
            <label className="space-y-1 sm:col-span-2 block">
              <span className={label}>Note shown on the gift page (optional)</span>
              <textarea rows={2} value={form.message} onChange={(e) => setForm({ ...form, message: e.target.value })} className={inputCls} />
            </label>
          </div>

          <div className="border border-border divide-y divide-border text-sm font-body">
            <p className="px-3 py-1.5 flex justify-between gap-3">
              <span>{variant?.label ?? "Product"}{quantity > 1 ? ` × ${quantity}` : ""}</span>
              <span className="tabular-nums whitespace-nowrap">{listTotal ? formatMoney(listTotal, form.currency) : productTotal === 0 ? "Free" : formatMoney(productTotal, form.currency)}</span>
            </p>
            {listTotal && (
              <p className="px-3 py-1.5 flex justify-between gap-3">
                <span>{productTotal === 0 ? "Gift: on us" : `Gift discount, ${pctWhole}% off`}</span>
                <span className="tabular-nums whitespace-nowrap">-{formatMoney(listTotal - productTotal, form.currency)}</span>
              </p>
            )}
            <p className="px-3 py-1.5 flex justify-between gap-3">
              <span>Postage to {countryName}{parcels > 1 ? ` · ${parcelsPhrase(parcels, variant?.default_interval_months)}` : ""}{bottlesPerParcel > 1 ? ` · ${bottlesPerParcel} bottles per parcel` : ""}</span>
              <span className="tabular-nums whitespace-nowrap">{parcels > 1 ? `${parcels} × ${formatMoney(perParcel, form.currency)} = ` : ""}{formatMoney(postageTotal, form.currency)}</span>
            </p>
            <p className="px-3 py-1.5 flex justify-between font-medium"><span>{contact.name ?? contact.email} pays</span><span className="tabular-nums">{formatMoney(total, form.currency)}</span></p>
          </div>
          <p className="text-xs font-body text-muted-foreground">
            {form.currency !== "AUD" && "Postage default is A$ converted at the shop's own price ratio; adjust if needed. "}
            Checkout only accepts an address in {countryName}, and the link works once.
          </p>
          <div className="flex gap-2">
            <button onClick={create} disabled={busy} className="btn-primary text-xs px-3 py-1.5 disabled:opacity-50">Create & copy link</button>
            <button onClick={() => setOpen(false)} className="btn-outline text-xs px-3 py-1.5">Cancel</button>
          </div>
        </div>
      )}

      {offers.length > 0 && (
        <div className="border border-border divide-y divide-border">
          {offers.map((o) => {
            const st = statusOf(o);
            const per = Math.round(o.shipping_cents / Math.max(1, o.parcels ?? 1));
            return (
              <div key={o.id} className="px-3 py-2 text-sm font-body flex flex-wrap items-center justify-between gap-2">
                <span>
                  {variantName(o.variant_id)}{o.quantity > 1 ? ` × ${o.quantity}` : ""} · {o.unit_price_cents === 0 ? "free" : formatMoney(o.unit_price_cents * o.quantity, o.currency)}
                  {" + "}{(o.parcels ?? 1) > 1 ? `${o.parcels} × ${formatMoney(per, o.currency)}` : formatMoney(o.shipping_cents, o.currency)} postage to {o.allowed_countries.join(", ")}
                  <span className="text-muted-foreground"> · {st}</span>
                </span>
                {st === "open" && (
                  <span className="flex gap-2">
                    <button onClick={() => copy(o.token)} className="btn-outline text-xs px-2 py-1">Copy link</button>
                    <button onClick={() => cancel(o.id)} className="text-xs underline text-muted-foreground">Cancel</button>
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default GiftOffers;

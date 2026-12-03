import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { sb, fmtDate, type Contact } from "@/lib/crm";
import { formatMoney, COUNTRY_NAMES, DEFAULT_POSTAGE_AUD, giftUrl } from "@/lib/gift";

// Gift links for one contact (Admin → Customers → contact page). A gift link is
// a single-use checkout with the product price, postage and destination fixed
// up front — e.g. a free bottle, A$20 postage to the UK. Opening it takes the
// recipient straight to a Stripe checkout built from the offer; the order lands
// in Orders/Fulfilment like any other and the link marks itself claimed.

interface Variant { id: string; label: string; price_cents: number; products: { name: string } | null }
interface Offer {
  id: string; token: string; variant_id: string; quantity: number; currency: string;
  unit_price_cents: number; shipping_cents: number; allowed_countries: string[];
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

const GiftOffers = ({ contact }: { contact: Contact }) => {
  const [variants, setVariants] = useState<Variant[]>([]);
  const [offers, setOffers] = useState<Offer[]>([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    variantId: "", price: "0", country: contact.country?.toUpperCase() === "AU" ? "GB" : (contact.country?.toUpperCase() || "GB"),
    postage: "20", expiresDays: "30", message: "",
  });

  const load = useCallback(async () => {
    const [v, o] = await Promise.all([
      sb.from("product_variants").select("id, label, price_cents, products(name)").eq("active", true).order("price_cents"),
      sb.from("gift_offers").select("*").eq("contact_id", contact.id).order("created_at", { ascending: false }),
    ]);
    const vs = (v.data as Variant[]) ?? [];
    setVariants(vs);
    setForm((f) => (f.variantId ? f : { ...f, variantId: vs[0]?.id ?? "" }));
    setOffers((o.data as Offer[]) ?? []);
  }, [contact.id]);

  useEffect(() => { load(); }, [load]);

  const setCountry = (country: string) => {
    const def = DEFAULT_POSTAGE_AUD[country];
    setForm((f) => ({ ...f, country, postage: def != null ? String(def / 100) : f.postage }));
  };

  const copy = async (token: string) => {
    await navigator.clipboard.writeText(giftUrl(token)).catch(() => {});
    toast.success("Gift link copied");
  };

  const create = async () => {
    const price = Math.round(Number(form.price) * 100);
    const postage = Math.round(Number(form.postage) * 100);
    const country = form.country.trim().toUpperCase();
    if (!form.variantId) return toast.error("Pick a product");
    if (!Number.isFinite(price) || price < 0 || !Number.isFinite(postage) || postage < 0) return toast.error("Price and postage must be numbers");
    if (!/^[A-Z]{2}$/.test(country)) return toast.error("Country must be a 2-letter code, e.g. GB");
    if (price + postage === 0) return toast.error("Nothing to pay. For a completely free bottle use a field-team code instead.");
    setBusy(true);
    const { data: u } = await supabase.auth.getUser();
    const days = Number(form.expiresDays);
    const { data, error } = await sb.from("gift_offers").insert({
      contact_id: contact.id,
      email: contact.email,
      recipient_name: contact.name,
      variant_id: form.variantId,
      quantity: 1,
      currency: "AUD",
      unit_price_cents: price,
      shipping_cents: postage,
      shipping_label: country === "AU" ? "Standard" : "International standard (tracked)",
      allowed_countries: [country],
      message: form.message.trim() || null,
      expires_at: days > 0 ? new Date(Date.now() + days * 86400000).toISOString() : null,
      created_by: u?.user?.email ?? null,
    }).select("token").single();
    if (!error && data) {
      await sb.from("contact_events").insert({
        contact_id: contact.id, type: "gift_link_created", actor: u?.user?.email ?? "admin",
        note: `Gift link created: ${formatMoney(price, "AUD")} product + ${formatMoney(postage, "AUD")} postage to ${country}`,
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
    return v ? `${v.products?.name ?? ""} — ${v.label}` : "Product";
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
              <select value={form.variantId} onChange={(e) => setForm({ ...form, variantId: e.target.value })} className={inputCls}>
                {variants.map((v) => <option key={v.id} value={v.id}>{v.products?.name} — {v.label} (normally {formatMoney(v.price_cents, "AUD")})</option>)}
              </select>
            </label>
            <label className="space-y-1 block">
              <span className={label}>Product price (A$)</span>
              <input inputMode="decimal" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} className={inputCls} />
            </label>
            <label className="space-y-1 block">
              <span className={label}>Ship to</span>
              <select value={form.country} onChange={(e) => setCountry(e.target.value)} className={inputCls}>
                {Object.entries(COUNTRY_NAMES).map(([code, name]) => <option key={code} value={code}>{name.replace(/^the /, "")} ({code})</option>)}
              </select>
            </label>
            <label className="space-y-1 block">
              <span className={label}>Postage they pay (A$)</span>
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
          <p className="text-xs font-body text-muted-foreground">
            {contact.name ?? contact.email} pays {formatMoney(Math.round((Number(form.price) || 0) * 100) + Math.round((Number(form.postage) || 0) * 100), "AUD")} in total. Checkout only accepts an address in {COUNTRY_NAMES[form.country] ?? form.country}, and the link works once.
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
            return (
              <div key={o.id} className="px-3 py-2 text-sm font-body flex flex-wrap items-center justify-between gap-2">
                <span>
                  {variantName(o.variant_id)} · {o.unit_price_cents === 0 ? "free" : formatMoney(o.unit_price_cents, o.currency)} + {formatMoney(o.shipping_cents, o.currency)} postage to {o.allowed_countries.join(", ")}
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

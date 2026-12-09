import { useEffect, useState } from "react";
import { useParams, Link } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { getAttribution } from "@/lib/attribution";
import { formatMoney as money, COUNTRY_NAMES, parcelsPhrase } from "@/lib/gift";

// /gift/:token — a single-use, pre-configured checkout link made in
// Admin → Customers (see the gift_offers migration). The page shows what's
// on offer; the button hands the token to create-checkout, which builds the
// Stripe session entirely from the offer row.

interface GiftView {
  recipient_name: string | null;
  product_name: string;
  variant_label: string;
  quantity: number;
  currency: string;
  unit_price_cents: number;
  list_price_cents: number | null; // normal price per item, in the same currency
  shipping_cents: number;   // total postage charged
  parcels: number;          // how many parcels it ships as (4 for the 12-month supply)
  interval_months: number | null;
  allowed_countries: string[];
  message: string | null;
  status: "active" | "redeemed" | "cancelled" | "expired";
}

const destination = (codes: string[]) =>
  codes.length === 1 ? COUNTRY_NAMES[codes[0]] ?? codes[0] : codes.map((c) => COUNTRY_NAMES[c] ?? c).join(", ");

const Gift = () => {
  const { token = "" } = useParams();
  const [gift, setGift] = useState<GiftView | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    (async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data } = await (supabase as any).rpc("get_gift_offer", { p_token: token });
      setGift((data as GiftView[] | null)?.[0] ?? null);
      setLoading(false);
    })();
  }, [token]);

  const claim = async () => {
    setBusy(true);
    setError("");
    try {
      const { data, error: fnErr } = await supabase.functions.invoke("create-checkout", {
        body: { giftToken: token, attribution: getAttribution() },
      });
      if (data?.url) {
        window.location.href = data.url;
        return;
      }
      let msg = data?.error as string | undefined;
      const ctx = (fnErr as { context?: Response } | null)?.context;
      if (!msg && ctx && typeof ctx.json === "function") msg = (await ctx.json().catch(() => null))?.error;
      setError(msg ?? "Something went wrong. Please try again.");
    } catch {
      setError("Something went wrong. Please try again.");
    }
    setBusy(false);
  };

  const free = gift && gift.unit_price_cents === 0;
  // Shown as the normal price less a gift discount (matching the Stripe
  // checkout and the receipt), not as a cut-price item.
  const listTotal = gift && gift.list_price_cents && gift.list_price_cents > gift.unit_price_cents
    ? gift.list_price_cents * gift.quantity : null;
  const productTotal = gift ? gift.unit_price_cents * gift.quantity : 0;
  const pctOff = listTotal ? Math.round(((listTotal - productTotal) / listTotal) * 100) : 0;

  return (
    <main className="pt-20">
      <Helmet>
        <title>A gift for you | Coastal Endurance</title>
        <meta name="robots" content="noindex" />
      </Helmet>
      <section className="section-padding">
        <div className="container-narrow max-w-xl">
          {loading ? (
            <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin" /></div>
          ) : !gift ? (
            <div className="text-center">
              <h1 className="text-3xl md:text-4xl font-typewriter uppercase">Link not found</h1>
              <p className="mt-6 font-body text-muted-foreground text-[17px]">This gift link isn't valid. Check you copied all of it.</p>
              <Link to="/product" className="btn-outline mt-8 inline-flex">SEE THE PRODUCT</Link>
            </div>
          ) : gift.status !== "active" ? (
            <div className="text-center">
              <h1 className="text-3xl md:text-4xl font-typewriter uppercase">
                {gift.status === "redeemed" ? "Already claimed" : "Link expired"}
              </h1>
              <p className="mt-6 font-body text-muted-foreground text-[17px]">
                {gift.status === "redeemed"
                  ? "This gift has been claimed. If that wasn't you, reply to the email it came in."
                  : "This gift link is no longer active. Get in touch and we'll sort it out."}
              </p>
            </div>
          ) : (
            <>
              <p className="font-typewriter text-xs uppercase tracking-widest text-muted-foreground">
                {gift.recipient_name ? `For ${gift.recipient_name.split(" ")[0]}` : "A gift for you"}
              </p>
              <h1 className="mt-3 text-3xl md:text-5xl font-typewriter uppercase">
                {free ? `${gift.product_name}, on us` : gift.product_name}
              </h1>
              {gift.message && (
                <p className="mt-6 font-body text-[17px] leading-relaxed whitespace-pre-line">{gift.message}</p>
              )}

              <div className="mt-8 border border-border divide-y divide-border font-body text-[15px]">
                <div className="flex justify-between px-4 py-3">
                  <span>{gift.product_name}, {gift.variant_label}{gift.quantity > 1 ? ` × ${gift.quantity}` : ""}</span>
                  <span className="tabular-nums">{listTotal ? money(listTotal, gift.currency) : free ? "Free" : money(productTotal, gift.currency)}</span>
                </div>
                {listTotal && (
                  <div className="flex justify-between px-4 py-3">
                    <span>{free ? "Gift: on us" : `Gift discount, ${pctOff}% off`}</span>
                    <span className="tabular-nums whitespace-nowrap">-{money(listTotal - productTotal, gift.currency)}</span>
                  </div>
                )}
                <div className="flex justify-between px-4 py-3">
                  <span>
                    Postage to {destination(gift.allowed_countries)}
                    {gift.parcels > 1 && (
                      <span className="block text-sm text-muted-foreground">
                        {parcelsPhrase(gift.parcels, gift.interval_months)} · {money(Math.round(gift.shipping_cents / gift.parcels), gift.currency)} each
                      </span>
                    )}
                  </span>
                  <span className="tabular-nums whitespace-nowrap">{gift.shipping_cents === 0 ? "Free" : money(gift.shipping_cents, gift.currency)}</span>
                </div>
                <div className="flex justify-between px-4 py-3 font-medium">
                  <span>You pay</span>
                  <span className="tabular-nums">{money(gift.unit_price_cents * gift.quantity + gift.shipping_cents, gift.currency)}</span>
                </div>
              </div>

              <button onClick={claim} disabled={busy} className="btn-primary mt-8 w-full inline-flex justify-center disabled:opacity-60">
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "CLAIM AND ENTER ADDRESS"}
              </button>
              {error && <p className="mt-3 text-sm font-body text-destructive">{error}</p>}
              <p className="mt-4 text-sm font-body text-muted-foreground">
                Next you'll enter your delivery address{gift.shipping_cents > 0 ? " and pay the postage" : ""} on our secure Stripe checkout. This link works once.
              </p>
            </>
          )}
        </div>
      </section>
    </main>
  );
};

export default Gift;

import { useState, useEffect, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { formatPrice } from "@/lib/catalog";
import { Helmet } from "react-helmet-async";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import AdminGuide from "@/components/AdminGuide";
import AdminCockpit from "@/components/AdminCockpit";
import AdminDashboard from "@/components/AdminDashboard";
import FinancialModel from "@/components/FinancialModel";
import PlanTracker from "@/components/PlanTracker";
import PipelineTracker from "@/components/PipelineTracker";
import ContentGenerator from "@/components/ContentGenerator";
import FieldTeamCRM from "@/components/FieldTeamCRM";
import CommsLibrary from "@/components/CommsLibrary";
import FieldNotesAdmin from "@/components/FieldNotesAdmin";
import SocialGuide from "@/components/SocialGuide";
import StaffBoard from "@/components/StaffBoard";
import StaffAssistant from "@/components/StaffAssistant";
import BrandGuide from "@/components/BrandGuide";
import ProductionAdmin from "@/components/ProductionAdmin";
import SupplyAdmin from "@/components/SupplyAdmin";
import ProductIdeas from "@/components/ProductIdeas";
import DecisionLog from "@/components/DecisionLog";
import StockControl from "@/components/StockControl";
import CustomersAdmin from "@/components/CustomersAdmin";
import FulfilmentAdmin from "@/components/FulfilmentAdmin";
import CommsInbox from "@/components/CommsInbox";
import SubscribersAdmin from "@/components/SubscribersAdmin";
import WaitlistAdmin from "@/components/WaitlistAdmin";
import CompetitorsAdmin from "@/components/CompetitorsAdmin";
import BrandStudy from "@/components/BrandStudy";
import IPAdmin from "@/components/IPAdmin";
import { buildOrdersPrintHtml, orderRef } from "@/lib/orderPrint";

interface OrderItem {
  id: string;
  product_name: string;
  variant_label: string;
  quantity: number;
  unit_price_cents: number;
  bottles_each: number;
}
interface Delivery {
  id: string;
  sequence: number;
  scheduled_for: string;
  status: string;
  tracking_number: string | null;
}
interface Order {
  id: string;
  created_at: string;
  email: string;
  phone: string | null;
  status: string;
  total_cents: number;
  currency: string;
  fulfillment_method: string | null;
  shipping_name: string | null;
  shipping_address: Record<string, unknown> | null;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  referrer: string | null;
  heard_about: string | null;
  order_items: OrderItem[];
  order_deliveries: Delivery[];
}

// `*` (rather than naming columns) keeps `phone` working before the generated
// types include it; we cast the result to our own Order shape below.
const ORDER_SELECT =
  "*, order_items ( id, product_name, variant_label, quantity, unit_price_cents, bottles_each ), " +
  "order_deliveries ( id, sequence, scheduled_for, status, tracking_number )";

const fmtDate = (s: string) =>
  new Date(s).toLocaleString("en-AU", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

const todayISO = () => new Date().toISOString().slice(0, 10);

function formatAddress(a: Record<string, unknown> | null): string {
  if (!a) return "No address on file";
  const parts = ["line1", "line2", "city", "state", "postal_code", "country"]
    .map((k) => a[k])
    .filter((v) => typeof v === "string" && v.length > 0);
  return parts.join(", ");
}

// Grouped admin navigation: Today (the cockpit) first, then verbs — Sell, Grow,
// Make — and Reference for everything static.
const NAV_GROUPS = [
  { group: "Today", keys: ["today"] },
  { group: "Sell", keys: ["orders", "dispatch", "fulfilment", "stock", "customers", "inbox"] },
  { group: "Grow", keys: ["campaign", "content", "field", "comms", "subscribers", "waitlist", "notes"] },
  { group: "Make", keys: ["supply", "production"] },
  { group: "Business", keys: ["ideas", "decisions"] },
  { group: "Reference", keys: ["overview", "board", "assistant", "guide", "brand", "positioning", "brandstudy", "ip", "social"] },
] as const;

const TAB_LABEL: Record<string, string> = {
  today: "Today", overview: "Charts", campaign: "Campaign", content: "Content",
  social: "Social guide", dispatch: "To ship", fulfilment: "Fulfilment", orders: "Orders", stock: "Stock",
  customers: "Customers", inbox: "Inbox", field: "Field team", comms: "Comms", subscribers: "Subscribers", waitlist: "Waitlist", notes: "Field Notes", supply: "Supply", production: "Production",
  ideas: "Product ideas", decisions: "Decisions", board: "Staff board", assistant: "Assistant",
  guide: "Staff guide", brand: "Brand", positioning: "Positioning", brandstudy: "Brand system", ip: "IP & TM",
};

// Today's date in the staff member's own timezone (YYYY-MM-DD), for the
// "shipped on" default and the date picker's upper bound.
const localToday = () => new Date().toLocaleDateString("en-CA");

// Dispatch row controls. Defined at MODULE scope (not inside Admin) so their
// component identity is stable across renders. When they were declared inside
// Admin, every keystroke re-created the component type, remounting the input —
// which dropped focus after each character and swallowed the first click on the
// button (you had to click "Mark shipped" twice).
const TrackShip = ({ value, onChange, shippedOn, onShippedOnChange, onShip, busy }: {
  value: string; onChange: (v: string) => void;
  shippedOn: string; onShippedOnChange: (v: string) => void;
  onShip: () => void; busy: boolean;
}) => (
  <span className="flex items-center gap-2">
    <input
      placeholder="tracking #"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="px-2 py-1 border border-border bg-background text-sm rounded-none focus:outline-none focus:ring-1 focus:ring-foreground w-36"
    />
    <input
      type="date"
      title="Date it was actually posted (quoted in the customer's email)"
      value={shippedOn}
      max={localToday()}
      onChange={(e) => onShippedOnChange(e.target.value)}
      className="px-2 py-1 border border-border bg-background text-sm rounded-none focus:outline-none focus:ring-1 focus:ring-foreground"
    />
    <button onClick={onShip} disabled={busy} className="btn-outline text-xs px-3 py-1 disabled:opacity-50">
      {busy ? "…" : "Mark shipped"}
    </button>
  </span>
);

// Shipping notification draft, produced by ship-delivery when a delivery is
// marked shipped. Nothing is emailed until the admin reviews it here and
// clicks Send — closing the modal sends nothing.
type ShipDraft = { deliveryId: string; to: string; subject: string; text: string };

const ShipEmailModal = ({ draft, onChange, onSend, onClose, sending }: {
  draft: ShipDraft; onChange: (d: ShipDraft) => void; onSend: () => void; onClose: () => void; sending: boolean;
}) => (
  <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4" onClick={() => !sending && onClose()}>
    <div className="bg-background border border-border w-full max-w-lg p-5" onClick={(e) => e.stopPropagation()}>
      <div className="flex items-baseline justify-between mb-3">
        <h3 className="font-typewriter text-sm uppercase tracking-widest">Shipping email — review before it goes</h3>
        <span className="text-xs font-body text-muted-foreground">to {draft.to}</span>
      </div>
      <label className="block text-sm mb-3">
        <span className="block font-typewriter text-[11px] uppercase tracking-widest text-muted-foreground mb-1">Subject</span>
        <input value={draft.subject} onChange={(e) => onChange({ ...draft, subject: e.target.value })}
          className="w-full px-2 py-1.5 border border-border bg-background text-sm rounded-none focus:outline-none focus:ring-1 focus:ring-foreground" />
      </label>
      <label className="block text-sm mb-4">
        <span className="block font-typewriter text-[11px] uppercase tracking-widest text-muted-foreground mb-1">Message (edit freely)</span>
        <textarea value={draft.text} onChange={(e) => onChange({ ...draft, text: e.target.value })} rows={12}
          className="w-full px-2 py-1.5 border border-border bg-background text-sm rounded-none focus:outline-none focus:ring-1 focus:ring-foreground leading-relaxed" />
      </label>
      <div className="flex items-center gap-2">
        <button onClick={onSend} disabled={sending} className="btn-primary text-xs px-4 py-2 disabled:opacity-50">{sending ? "…" : "Send email"}</button>
        <button onClick={onClose} disabled={sending} className="ml-auto text-xs font-body text-muted-foreground hover:text-foreground">Don't send</button>
      </div>
      <p className="mt-3 text-[11px] font-body text-muted-foreground">
        The shipment is already marked shipped. Send email = emails the customer (reply-to hello@) and logs it. Don't send = no email goes out.
      </p>
    </div>
  </div>
);

// Move a not-yet-shipped delivery to a new date (customer asked; staff actions it).
const Reschedule = ({ value, onChange, onSave, disabled }: {
  value: string; onChange: (v: string) => void; onSave: () => void; disabled: boolean;
}) => (
  <span className="flex items-center gap-2">
    <input
      type="date"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="px-2 py-1 border border-border bg-background text-sm rounded-none focus:outline-none focus:ring-1 focus:ring-foreground"
    />
    <button
      onClick={onSave}
      disabled={disabled}
      className="text-xs font-typewriter uppercase tracking-wider text-muted-foreground hover:text-foreground disabled:opacity-40"
    >
      Save date
    </button>
  </span>
);

const Admin = () => {
  const navigate = useNavigate();
  const [authorized, setAuthorized] = useState<boolean | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<"today" | "overview" | "campaign" | "content" | "social" | "dispatch" | "fulfilment" | "orders" | "stock" | "customers" | "inbox" | "field" | "comms" | "subscribers" | "waitlist" | "notes" | "supply" | "production" | "ideas" | "decisions" | "board" | "assistant" | "guide" | "brand" | "positioning" | "brandstudy" | "ip">("today");
  const [tracking, setTracking] = useState<Record<string, string>>({});
  const [shippedOn, setShippedOn] = useState<Record<string, string>>({});
  const [shipDraft, setShipDraft] = useState<ShipDraft | null>(null);
  const [sendingDraft, setSendingDraft] = useState(false);
  const [dates, setDates] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [heard, setHeard] = useState<Record<string, string>>({});
  // Orders tab: which orders are ticked for printing.
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // Mobile nav: which group's tabs are shown in the two-level picker. Desktop
  // shows every group at once (sidebar), so this only drives the < md layout.
  const [mobileGroup, setMobileGroup] = useState<string>("Today");

  // Keep the mobile group in sync with the active tab, so navigating from
  // elsewhere (e.g. the Today cockpit's shortcuts) reveals the right group.
  useEffect(() => {
    const g = NAV_GROUPS.find((s) => (s.keys as readonly string[]).includes(tab))?.group;
    if (g) setMobileGroup(g);
  }, [tab]);

  const loadOrders = useCallback(async () => {
    setLoading(true);
    const { data, error } = await supabase
      .from("orders")
      .select(ORDER_SELECT)
      .order("created_at", { ascending: false });
    if (error) console.error("load orders failed", error);
    setOrders(((data as unknown) as Order[]) ?? []);
    setLoading(false);
  }, []);

  useEffect(() => {
    (async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) {
        navigate("/auth");
        return;
      }
      const { data: isAdmin } = await (supabase as unknown as {
        rpc: (fn: string) => Promise<{ data: boolean | null }>;
      }).rpc("is_admin");
      if (!isAdmin) {
        setAuthorized(false);
        setLoading(false);
        return;
      }
      setAuthorized(true);
      await loadOrders();
    })();
  }, [navigate, loadOrders]);

  const markFulfilled = async (id: string) => {
    setBusy(id);
    await supabase.from("orders").update({ status: "fulfilled", updated_at: new Date().toISOString() }).eq("id", id);
    await loadOrders();
    setBusy(null);
  };

  const shipDelivery = async (deliveryId: string) => {
    setBusy(deliveryId);
    const { data, error } = await supabase.functions.invoke("ship-delivery", {
      body: {
        deliveryId,
        trackingNumber: tracking[deliveryId] || "",
        shippedOn: shippedOn[deliveryId] || localToday(),
      },
    });
    const draft = (data as { draft?: Omit<ShipDraft, "deliveryId"> | null })?.draft;
    if (error || (data as { error?: string })?.error) {
      toast.error((data as { error?: string })?.error || "Couldn't mark shipped. Try again.");
    } else if (draft) {
      setShipDraft({ deliveryId, ...draft });
      toast.success("Marked shipped — review the email before it goes.");
    } else {
      toast.success("Marked shipped. No email on this order, so nothing to send.");
    }
    await loadOrders();
    setBusy(null);
  };

  const sendShipDraft = async () => {
    if (!shipDraft) return;
    setSendingDraft(true);
    const { data, error } = await supabase.functions.invoke("send-order-email", {
      body: { deliveryId: shipDraft.deliveryId, subject: shipDraft.subject, text: shipDraft.text },
    });
    if (error || (data as { error?: string })?.error) {
      toast.error((data as { error?: string })?.error || "Email failed to send. The draft is still open — try again.");
    } else {
      toast.success(`Shipping email sent to ${shipDraft.to}.`);
      setShipDraft(null);
    }
    setSendingDraft(false);
  };

  const rescheduleDelivery = async (deliveryId: string, current: string) => {
    const next = dates[deliveryId] ?? current;
    if (!next || next === current) return;
    setBusy(deliveryId);
    const { data, error } = await supabase.functions.invoke("reschedule-delivery", {
      body: { deliveryId, scheduledFor: next },
    });
    if (error || (data as { error?: string })?.error) {
      toast.error((data as { error?: string })?.error || "Couldn't change the date.");
    } else {
      toast.success("Delivery date updated.");
    }
    await loadOrders();
    setBusy(null);
  };

  const saveHeard = async (id: string) => {
    setBusy(id);
    await supabase.from("orders").update({ heard_about: (heard[id] ?? "").trim() || null } as never).eq("id", id);
    await loadOrders();
    setBusy(null);
    toast.success("Saved.");
  };

  const toggleSelected = (id: string) =>
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });

  // Opens the selected orders (in list order) in a print window.
  const printSelected = () => {
    const picked = orders.filter((o) => selected.has(o.id));
    if (picked.length === 0) return;
    const w = window.open("", "_blank", "width=820,height=980");
    if (!w) { toast.error("Pop-up blocked — allow pop-ups for this site to print."); return; }
    w.document.write(buildOrdersPrintHtml(picked)); w.document.close();
    // Inline onclick handlers are stripped in some document.write windows, so attach from here.
    const arm = () => { const b = w.document.getElementById("__printBtn"); if (b) b.addEventListener("click", () => w.print()); };
    if (w.document.readyState === "complete") arm(); else w.addEventListener("load", arm);
  };

  if (authorized === null || (authorized && loading)) {
    return (
      <main className="pt-24 min-h-[60vh] flex items-center justify-center">
        <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
      </main>
    );
  }

  if (authorized === false) {
    return (
      <main className="pt-24">
        <section className="section-padding">
          <div className="container-narrow text-center">
            <h1 className="text-3xl font-typewriter uppercase">Not authorised</h1>
            <p className="mt-4 font-body text-muted-foreground">This area is for store admins only.</p>
          </div>
        </section>
      </main>
    );
  }

  const today = todayISO();

  // Flatten every still-scheduled shipment across all orders, soonest first.
  // Only real orders: abandoned checkouts (status "pending") also have
  // delivery rows, and the reminders digest already excludes them.
  const dispatch = orders
    .filter((o) => o.status === "paid" || o.status === "fulfilled")
    .flatMap((o) => o.order_deliveries.filter((d) => d.status === "scheduled").map((d) => ({ d, o })))
    .sort((a, b) => a.d.scheduled_for.localeCompare(b.d.scheduled_for));

  return (
    <main className="pt-24">
      <Helmet>
        <title>Orders — Admin</title>
        <meta name="robots" content="noindex" />
      </Helmet>
      <section className="section-padding">
        <div className="container-wide">
          <div className="flex items-center justify-between mb-6">
            <h1 className="text-3xl font-typewriter uppercase">Admin</h1>
            <button onClick={loadOrders} className="text-sm font-body text-muted-foreground hover:text-foreground transition-colors">
              Refresh
            </button>
          </div>

          <div className="flex flex-col md:flex-row gap-8 md:gap-10">
            {/* Mobile: two-level grouped nav. A row of group chips reveals that
                group's tabs in the row below (2–7 items, no blind scrolling);
                the active tab stays highlighted. Desktop uses the sidebar. */}
            <div className="md:hidden border-b border-border pb-3">
              <div className="flex gap-1 overflow-x-auto pb-2 mb-2 border-b border-dashed border-border">
                {NAV_GROUPS.map((section) => (
                  <button
                    key={section.group}
                    onClick={() => setMobileGroup(section.group)}
                    className={`whitespace-nowrap px-3 py-1.5 text-xs font-typewriter uppercase tracking-wider transition-colors ${
                      mobileGroup === section.group ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {section.group}
                  </button>
                ))}
              </div>
              <div className="flex gap-1 overflow-x-auto">
                {(NAV_GROUPS.find((s) => s.group === mobileGroup) ?? NAV_GROUPS[0]).keys.map((k) => {
                  const label = k === "dispatch" ? `To ship (${dispatch.length})` : k === "orders" ? `Orders (${orders.length})` : TAB_LABEL[k];
                  return (
                    <button
                      key={k}
                      onClick={() => setTab(k)}
                      className={`whitespace-nowrap px-3 py-1.5 text-sm font-typewriter uppercase tracking-wider transition-colors ${
                        tab === k ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>

            <aside className="hidden md:block md:w-48 md:shrink-0">
              <nav className="flex flex-col gap-y-6 border-r border-border pr-6">
                {NAV_GROUPS.map((section) => (
                  <div key={section.group} className="shrink-0">
                    <p className="hidden md:block font-typewriter text-[10px] uppercase tracking-widest text-muted-foreground mb-2">{section.group}</p>
                    <div className="flex md:flex-col gap-1">
                      {section.keys.map((k) => {
                        const label = k === "dispatch" ? `To ship (${dispatch.length})` : k === "orders" ? `Orders (${orders.length})` : TAB_LABEL[k];
                        return (
                          <button
                            key={k}
                            onClick={() => setTab(k)}
                            className={`text-left whitespace-nowrap px-3 py-1.5 text-sm font-typewriter uppercase tracking-wider transition-colors ${
                              tab === k ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground"
                            }`}
                          >
                            {label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </nav>
            </aside>

            <div className="flex-1 min-w-0">

          {tab === "today" && <AdminCockpit orders={orders} onGo={(t) => setTab(t as typeof tab)} />}

          {tab === "overview" && (
            <div className="space-y-12">
              <AdminDashboard orders={orders} />
              <hr className="border-border" />
              <FinancialModel />
            </div>
          )}

          {tab === "campaign" && (
            <div className="space-y-12">
              <PlanTracker orders={orders} />
              <hr className="border-border max-w-[760px]" />
              <PipelineTracker orders={orders} />
            </div>
          )}

          {tab === "stock" && <StockControl />}

          {tab === "customers" && <CustomersAdmin />}
          {tab === "fulfilment" && <FulfilmentAdmin />}
          {tab === "inbox" && <CommsInbox onGo={(t) => setTab(t as typeof tab)} />}
          {tab === "subscribers" && <SubscribersAdmin />}
          {tab === "waitlist" && <WaitlistAdmin />}

          {tab === "content" && <ContentGenerator />}

          {tab === "field" && <FieldTeamCRM />}

          {tab === "comms" && <CommsLibrary />}

          {tab === "notes" && <FieldNotesAdmin />}

          {tab === "supply" && <SupplyAdmin />}

          {tab === "production" && <ProductionAdmin />}

          {tab === "ideas" && <ProductIdeas />}

          {tab === "decisions" && <DecisionLog />}

          {tab === "dispatch" && (
            dispatch.length === 0 ? (
              <p className="font-body text-muted-foreground">Nothing scheduled to ship. ✓</p>
            ) : (
              <div className="space-y-4">
                {dispatch.map(({ d, o }) => {
                  const overdue = d.scheduled_for < today;
                  return (
                    <div key={d.id} className={`border p-4 ${overdue ? "border-foreground" : "border-border"}`}>
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <p className="font-body font-medium">
                            {o.shipping_name || o.email}
                            <span className="ml-2 text-xs font-typewriter uppercase tracking-widest text-muted-foreground">
                              Shipment {d.sequence}
                            </span>
                          </p>
                          <p className="text-sm font-body text-muted-foreground mt-1">{formatAddress(o.shipping_address)}</p>
                          <p className="text-xs font-body text-muted-foreground mt-0.5">
                            {o.email}{o.phone ? ` · ${o.phone}` : ""}
                          </p>
                        </div>
                        <div className="text-right">
                          <p className={`text-sm font-body ${overdue ? "text-foreground font-medium" : "text-muted-foreground"}`}>
                            {overdue ? "OVERDUE · " : ""}{d.scheduled_for}
                          </p>
                        </div>
                      </div>
                      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                        <Reschedule
                          value={dates[d.id] ?? d.scheduled_for}
                          onChange={(v) => setDates((dd) => ({ ...dd, [d.id]: v }))}
                          onSave={() => rescheduleDelivery(d.id, d.scheduled_for)}
                          disabled={busy === d.id || (dates[d.id] ?? d.scheduled_for) === d.scheduled_for}
                        />
                        <TrackShip
                          value={tracking[d.id] ?? ""}
                          onChange={(v) => setTracking((t) => ({ ...t, [d.id]: v }))}
                          shippedOn={shippedOn[d.id] ?? localToday()}
                          onShippedOnChange={(v) => setShippedOn((s) => ({ ...s, [d.id]: v }))}
                          onShip={() => shipDelivery(d.id)}
                          busy={busy === d.id}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          )}

          {tab === "orders" && (
            orders.length === 0 ? (
              <p className="font-body text-muted-foreground">No orders yet.</p>
            ) : (
              <div className="space-y-6">
                <div className="sticky top-24 z-10 flex flex-wrap items-center gap-3 border border-border bg-background px-4 py-2">
                  <label className="flex items-center gap-2 text-sm font-body cursor-pointer">
                    <input
                      type="checkbox"
                      checked={selected.size > 0 && orders.every((o) => selected.has(o.id))}
                      onChange={(e) => setSelected(e.target.checked ? new Set(orders.map((o) => o.id)) : new Set())}
                      className="h-4 w-4 accent-foreground"
                    />
                    Select all
                  </label>
                  <span className="text-xs font-body text-muted-foreground">
                    {selected.size === 0 ? "Tick orders to print their details" : `${selected.size} selected`}
                  </span>
                  <div className="ml-auto flex items-center gap-3">
                    {selected.size > 0 && (
                      <button onClick={() => setSelected(new Set())} className="text-xs font-body text-muted-foreground hover:text-foreground">
                        Clear
                      </button>
                    )}
                    <button onClick={printSelected} disabled={selected.size === 0} className="btn-primary text-xs px-4 py-2 disabled:opacity-50">
                      Print selected{selected.size > 0 ? ` (${selected.size})` : ""}
                    </button>
                  </div>
                </div>
                {orders.map((o) => (
                  <div key={o.id} className={`border p-5 ${selected.has(o.id) ? "border-foreground" : "border-border"}`}>
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex items-start gap-3">
                      <input
                        type="checkbox"
                        checked={selected.has(o.id)}
                        onChange={() => toggleSelected(o.id)}
                        aria-label={`Select order ${orderRef(o.id)} for printing`}
                        className="mt-1 h-4 w-4 shrink-0 accent-foreground cursor-pointer"
                      />
                      <div>
                        <p className="font-body font-medium">
                          {o.shipping_name || o.email}
                          {o.fulfillment_method === "pickup" && (
                            <span className="ml-2 text-[10px] font-typewriter uppercase tracking-widest bg-foreground text-background px-1.5 py-0.5">Collect in person</span>
                          )}
                        </p>
                        <p className="text-sm font-body text-muted-foreground">
                          {o.fulfillment_method === "pickup" ? "Pickup — customer will contact you to arrange collection." : formatAddress(o.shipping_address)}
                        </p>
                        <p className="text-xs font-body text-muted-foreground mt-1">
                          {orderRef(o.id)} · {o.email}{o.phone ? ` · ${o.phone}` : ""} · {fmtDate(o.created_at)}
                        </p>
                      </div>
                      </div>
                      <div className="text-right">
                        <p className="font-typewriter text-lg">{formatPrice(o.total_cents)} {o.currency}</p>
                        <span className={`inline-block mt-1 text-xs uppercase tracking-widest px-2 py-1 ${o.status === "fulfilled" ? "bg-foreground text-background" : "bg-muted text-muted-foreground"}`}>
                          {o.status}
                        </span>
                      </div>
                    </div>

                    <ul className="mt-4 space-y-1 text-sm font-body text-muted-foreground">
                      {o.order_items.map((it) => (
                        <li key={it.id}>
                          {it.quantity} × {it.product_name} ({it.variant_label}), {formatPrice(it.unit_price_cents * it.quantity)}
                        </li>
                      ))}
                    </ul>

                    {(o.utm_source || o.referrer) && (
                      <p className="mt-3 text-xs font-body text-muted-foreground">
                        {o.utm_source ? `Source: ${o.utm_source}${o.utm_medium ? ` / ${o.utm_medium}` : ""}${o.utm_campaign ? ` / ${o.utm_campaign}` : ""}` : ""}
                        {o.utm_source && o.referrer ? " · " : ""}
                        {o.referrer ? `Referrer: ${o.referrer}` : ""}
                      </p>
                    )}

                    <div className="mt-3 flex items-center gap-2">
                      <span className="text-xs font-typewriter uppercase tracking-widest text-muted-foreground shrink-0">How they heard</span>
                      <input
                        value={heard[o.id] ?? o.heard_about ?? ""}
                        onChange={(e) => setHeard((h) => ({ ...h, [o.id]: e.target.value }))}
                        placeholder="e.g. word of mouth, Instagram, a mate"
                        className="flex-1 px-2 py-1 border border-border bg-background text-sm font-body rounded-none focus:outline-none focus:ring-1 focus:ring-foreground"
                      />
                      <button onClick={() => saveHeard(o.id)} disabled={busy === o.id} className="btn-outline text-xs px-3 py-1 disabled:opacity-50">Save</button>
                    </div>

                    {o.order_deliveries.length > 0 && (
                      <div className="mt-4 pt-4 border-t border-border">
                        <p className="font-typewriter text-xs uppercase tracking-widest text-muted-foreground mb-3">Deliveries</p>
                        <div className="space-y-2">
                          {[...o.order_deliveries].sort((a, b) => a.sequence - b.sequence).map((d) => (
                            <div key={d.id} className="flex flex-wrap items-center gap-3 text-sm font-body">
                              <span className="w-24 shrink-0">Shipment {d.sequence}</span>
                              <span className="w-24 shrink-0 text-muted-foreground">{d.scheduled_for}</span>
                              <span className={`text-xs uppercase tracking-widest px-2 py-0.5 ${d.status === "shipped" || d.status === "delivered" ? "bg-foreground text-background" : "bg-muted text-muted-foreground"}`}>
                                {d.status}
                              </span>
                              {d.status === "scheduled" ? (
                                <TrackShip
                                  value={tracking[d.id] ?? ""}
                                  onChange={(v) => setTracking((t) => ({ ...t, [d.id]: v }))}
                                  shippedOn={shippedOn[d.id] ?? localToday()}
                                  onShippedOnChange={(v) => setShippedOn((s) => ({ ...s, [d.id]: v }))}
                                  onShip={() => shipDelivery(d.id)}
                                  busy={busy === d.id}
                                />
                              ) : d.tracking_number && <span className="text-muted-foreground">#{d.tracking_number}</span>}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {o.status !== "fulfilled" && (
                      <div className="mt-4">
                        <button onClick={() => markFulfilled(o.id)} disabled={busy === o.id} className="btn-primary text-xs px-4 py-2 disabled:opacity-50">
                          {busy === o.id ? "…" : "Mark order fulfilled"}
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )
          )}

          {tab === "board" && <StaffBoard />}

          {tab === "assistant" && <StaffAssistant />}

          {tab === "guide" && <AdminGuide />}

          {tab === "brand" && <BrandGuide />}

          {tab === "positioning" && <CompetitorsAdmin />}

          {tab === "brandstudy" && <BrandStudy />}

          {tab === "ip" && <IPAdmin />}

          {tab === "social" && <SocialGuide />}
            </div>
          </div>
        </div>
      </section>

      {shipDraft && (
        <ShipEmailModal
          draft={shipDraft}
          onChange={setShipDraft}
          onSend={sendShipDraft}
          onClose={() => setShipDraft(null)}
          sending={sendingDraft}
        />
      )}
    </main>
  );
};

export default Admin;

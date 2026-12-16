// Printable order sheets for Admin → Orders. Pure (no DOM, no Supabase) so the
// HTML can be unit-tested; Admin opens it in a new window and prints from there.

export interface PrintableOrderItem {
  product_name: string;
  variant_label: string;
  quantity: number;
  unit_price_cents: number;
}
export interface PrintableDelivery {
  sequence: number;
  scheduled_for: string;
  status: string;
  tracking_number: string | null;
}
export interface PrintableOrder {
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
  order_items: PrintableOrderItem[];
  order_deliveries: PrintableDelivery[];
}

// Same short reference the receipt email quotes (stripe-webhook orderRef).
export const orderRef = (id: string): string => `CE-${id.slice(0, 8).toUpperCase()}`;

export const escapeHtml = (v: unknown): string =>
  String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const money = (cents: number, currency: string) => `$${(cents / 100).toFixed(2)} ${currency}`;

const fmtDateTime = (s: string) =>
  new Date(s).toLocaleString("en-AU", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

// Address as printed lines: street lines, then "city state postcode", then country.
export function addressLines(a: Record<string, unknown> | null): string[] {
  if (!a) return [];
  const locality = [str(a.city), str(a.state), str(a.postal_code)].filter(Boolean).join(" ");
  return [str(a.line1), str(a.line2), locality, str(a.country)].filter(Boolean);
}

function orderSection(o: PrintableOrder): string {
  const pickup = o.fulfillment_method === "pickup";
  const itemsTotal = o.order_items.reduce((n, it) => n + it.unit_price_cents * it.quantity, 0);
  const adjustment = o.total_cents - itemsTotal;
  const bottles = o.order_items.reduce((n, it) => n + it.quantity, 0);

  const addr = addressLines(o.shipping_address);
  const shipTo = pickup
    ? `<strong>Collect in person</strong><br/>Customer will contact us to arrange collection.`
    : [o.shipping_name ? `<strong>${escapeHtml(o.shipping_name)}</strong>` : "", ...addr.map(escapeHtml)]
        .filter(Boolean).join("<br/>") || "No address on file";

  const itemRows = o.order_items.map((it) => `<tr>
      <td class="n">${it.quantity}</td>
      <td>${escapeHtml(it.product_name)} <span class="mut">(${escapeHtml(it.variant_label)})</span></td>
      <td class="n">${escapeHtml(money(it.unit_price_cents, o.currency))}</td>
      <td class="n">${escapeHtml(money(it.unit_price_cents * it.quantity, o.currency))}</td>
    </tr>`).join("") || `<tr><td colspan="4" class="mut">No items</td></tr>`;

  const adjustmentRow = adjustment !== 0
    ? `<tr><td colspan="3" class="r mut">Postage / discounts (net)</td><td class="n">${escapeHtml(adjustment < 0 ? "-" : "")}${escapeHtml(money(Math.abs(adjustment), o.currency))}</td></tr>`
    : "";

  const deliveries = [...o.order_deliveries].sort((a, b) => a.sequence - b.sequence);
  const deliveryHtml = deliveries.length === 0 ? "" : `
    <h3>Shipments</h3>
    <table>
      <thead><tr><th>#</th><th>Scheduled</th><th>Status</th><th>Tracking</th></tr></thead>
      <tbody>${deliveries.map((d) => `<tr>
        <td class="n">${d.sequence}</td>
        <td>${escapeHtml(d.scheduled_for)}</td>
        <td>${escapeHtml(d.status)}</td>
        <td>${d.tracking_number ? escapeHtml(d.tracking_number) : '<span class="blank"></span>'}</td>
      </tr>`).join("")}</tbody>
    </table>`;

  const source = o.utm_source
    ? `${o.utm_source}${o.utm_medium ? ` / ${o.utm_medium}` : ""}${o.utm_campaign ? ` / ${o.utm_campaign}` : ""}`
    : "";
  const extras = [
    o.heard_about ? `How they heard: ${escapeHtml(o.heard_about)}` : "",
    source ? `Source: ${escapeHtml(source)}` : "",
    o.referrer ? `Referrer: ${escapeHtml(o.referrer)}` : "",
  ].filter(Boolean);

  return `<section class="order">
    <div class="top">
      <div>
        <h2>${escapeHtml(orderRef(o.id))}</h2>
        <p class="mut">Placed ${escapeHtml(fmtDateTime(o.created_at))} · ${bottles} ${bottles === 1 ? "bottle" : "bottles"}</p>
      </div>
      <div class="r">
        <span class="status">${escapeHtml(o.status)}</span>
        <p class="total">${escapeHtml(money(o.total_cents, o.currency))}</p>
      </div>
    </div>
    <div class="cols">
      <div>
        <h3>${pickup ? "Collection" : "Ship to"}</h3>
        <p>${shipTo}</p>
      </div>
      <div>
        <h3>Customer</h3>
        <p>${o.shipping_name ? `${escapeHtml(o.shipping_name)}<br/>` : ""}${escapeHtml(o.email)}${o.phone ? `<br/>${escapeHtml(o.phone)}` : ""}</p>
      </div>
    </div>
    <h3>Items</h3>
    <table>
      <thead><tr><th>Qty</th><th>Item</th><th>Each</th><th>Line total</th></tr></thead>
      <tbody>${itemRows}
        ${adjustmentRow}
        <tr><td colspan="3" class="r"><strong>Total paid</strong></td><td class="n"><strong>${escapeHtml(money(o.total_cents, o.currency))}</strong></td></tr>
      </tbody>
    </table>
    ${deliveryHtml}
    ${extras.length ? `<p class="mut extra">${extras.join(" · ")}</p>` : ""}
    <p class="mut id">Order ID ${escapeHtml(o.id)}</p>
  </section>`;
}

// Complete HTML document for the selected orders, newest first as passed in.
export function buildOrdersPrintHtml(orders: PrintableOrder[], printedAt: Date = new Date()): string {
  const stamp = printedAt.toLocaleString("en-AU", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
  return `<!doctype html><html><head><meta charset="utf-8"><title>Orders (${orders.length})</title>
  <style>
    body{font-family:ui-monospace,Menlo,monospace;font-size:11.5px;color:#111;margin:26px;max-width:760px;line-height:1.45}
    h1{font-size:15px;letter-spacing:.1em;text-transform:uppercase;margin:0}
    h2{font-size:14px;letter-spacing:.08em;margin:0}
    h3{font-size:9px;letter-spacing:.14em;text-transform:uppercase;color:#666;margin:14px 0 4px;font-weight:normal}
    p{margin:0}
    .mut{color:#666}
    .head{margin-bottom:6px}
    .order{border:1px solid #999;padding:14px 16px;margin:14px 0;break-inside:avoid;page-break-inside:avoid}
    .top{display:flex;justify-content:space-between;align-items:flex-start;gap:12px}
    .r{text-align:right}
    .status{display:inline-block;font-size:9px;letter-spacing:.12em;text-transform:uppercase;border:1px solid #111;padding:1px 6px}
    .total{font-size:14px;margin-top:4px}
    .cols{display:grid;grid-template-columns:1fr 1fr;gap:0 24px}
    table{border-collapse:collapse;width:100%}
    th,td{border:1px solid #bbb;padding:4px 7px;text-align:left;vertical-align:top}
    th{font-size:9px;letter-spacing:.08em;text-transform:uppercase;background:#f2f2f2;font-weight:normal}
    td.n{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
    td.r{text-align:right}
    .blank{display:inline-block;min-width:110px;border-bottom:1px solid #999;height:11px}
    .extra{margin-top:10px}
    .id{margin-top:6px;font-size:9px}
    @media print{.noprint{display:none} body{margin:12px}}
  </style></head><body>
  <div class="head">
    <h1>Coastal Endurance · Orders</h1>
    <p class="mut">${orders.length} ${orders.length === 1 ? "order" : "orders"} · printed ${escapeHtml(stamp)}</p>
    <p class="noprint" style="margin-top:8px"><button id="__printBtn">Print</button></p>
  </div>
  ${orders.map(orderSection).join("\n")}
  </body></html>`;
}

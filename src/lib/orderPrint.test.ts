import { describe, it, expect } from "vitest";
import { addressLines, buildOrdersPrintHtml, orderRef, type PrintableOrder } from "./orderPrint";

const base: PrintableOrder = {
  id: "abcd1234-0000-4000-8000-000000000000",
  created_at: "2026-10-01T03:00:00Z",
  email: "jo@example.com",
  phone: "+61 400 000 000",
  status: "paid",
  total_cents: 4200,
  currency: "AUD",
  fulfillment_method: null,
  shipping_name: "Jo Bloggs",
  shipping_address: { line1: "1 Beach Rd", line2: "", city: "Byron Bay", state: "NSW", postal_code: "2481", country: "AU" },
  utm_source: null, utm_medium: null, utm_campaign: null, referrer: null, heard_about: null,
  order_items: [{ product_name: "Field Oil 001", variant_label: "Single", quantity: 1, unit_price_cents: 4200 }],
  order_deliveries: [],
};

describe("orderPrint", () => {
  it("uses the same short reference as the receipt email", () => {
    expect(orderRef(base.id)).toBe("CE-ABCD1234");
  });

  it("builds address lines, skipping blanks", () => {
    expect(addressLines(base.shipping_address)).toEqual(["1 Beach Rd", "Byron Bay NSW 2481", "AU"]);
    expect(addressLines(null)).toEqual([]);
  });

  it("prints one section per order with ship-to, items and total", () => {
    const html = buildOrdersPrintHtml([base, { ...base, id: "ffff0000-0000-4000-8000-000000000000" }]);
    expect(html.match(/class="order"/g)).toHaveLength(2);
    expect(html).toContain("CE-ABCD1234");
    expect(html).toContain("CE-FFFF0000");
    expect(html).toContain("Byron Bay NSW 2481");
    expect(html).toContain("Field Oil 001");
    expect(html).toContain("$42.00 AUD");
    expect(html).not.toContain("Postage / discounts");
  });

  it("shows the net postage/discount line only when total differs from items", () => {
    const withPostage = buildOrdersPrintHtml([{ ...base, total_cents: 5200 }]);
    expect(withPostage).toContain("Postage / discounts (net)");
    expect(withPostage).toContain("$10.00 AUD");
    const discounted = buildOrdersPrintHtml([{ ...base, total_cents: 3200 }]);
    expect(discounted).toContain("-$10.00 AUD");
  });

  it("prints collection instead of an address for pickup orders", () => {
    const html = buildOrdersPrintHtml([{ ...base, fulfillment_method: "pickup", shipping_address: null }]);
    expect(html).toContain("Collect in person");
    expect(html).not.toContain("Byron Bay");
  });

  it("lists shipments in sequence order with tracking", () => {
    const html = buildOrdersPrintHtml([{
      ...base,
      order_deliveries: [
        { sequence: 2, scheduled_for: "2026-12-01", status: "scheduled", tracking_number: null },
        { sequence: 1, scheduled_for: "2026-10-05", status: "shipped", tracking_number: "ABC123" },
      ],
    }]);
    expect(html.indexOf("2026-10-05")).toBeLessThan(html.indexOf("2026-12-01"));
    expect(html).toContain("ABC123");
  });

  it("escapes customer-supplied text", () => {
    const html = buildOrdersPrintHtml([{ ...base, shipping_name: "<script>alert(1)</script>", heard_about: "a & b" }]);
    expect(html).not.toContain("<script>alert");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("a &amp; b");
  });
});

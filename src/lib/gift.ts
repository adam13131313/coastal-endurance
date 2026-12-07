// Shared by the public /gift/:token page and the admin gift-link panel.

export const CURRENCIES = ["AUD", "GBP", "USD", "EUR", "NZD"] as const;

export const formatMoney = (cents: number, currency: string) =>
  new Intl.NumberFormat("en-AU", { style: "currency", currency, currencyDisplay: "narrowSymbol" })
    .format(cents / 100)
    .concat(currency === "AUD" ? " AUD" : "");

export const COUNTRY_NAMES: Record<string, string> = {
  GB: "the UK", AU: "Australia", NZ: "New Zealand", US: "the US", IE: "Ireland",
  CA: "Canada", DE: "Germany", FR: "France", NL: "the Netherlands",
};

// Default postage PER PARCEL (AUD cents) the admin form fills in per
// destination. AU Post for a ~200 g tracked parcel; edit per offer if heavier.
export const DEFAULT_POSTAGE_AUD: Record<string, number> = {
  AU: 0, NZ: 1800, GB: 2000, IE: 2000, US: 2000, CA: 2000, DE: 2000, FR: 2000, NL: 2000,
};

// Convert an AUD amount into another currency at the shop's own rate — the
// ratio between a variant's local price and its AUD price (e.g. £42 / A$78) —
// rounded to the nearest 50 cents/pence so it reads as a deliberate price.
export function fromAud(audCents: number, rate: number): number {
  return Math.round((audCents * rate) / 50) * 50;
}

// "4 parcels, one every 3 months" / "1 parcel".
export function parcelsPhrase(parcels: number, intervalMonths?: number | null): string {
  if (parcels <= 1) return "1 parcel";
  return intervalMonths ? `${parcels} parcels, one every ${intervalMonths} months` : `${parcels} parcels`;
}

export const giftUrl = (token: string) => `https://coastalendurance.com/gift/${token}`;

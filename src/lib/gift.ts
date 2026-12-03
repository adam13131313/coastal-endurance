// Shared by the public /gift/:token page and the admin gift-link panel.

export const formatMoney = (cents: number, currency: string) =>
  new Intl.NumberFormat("en-AU", { style: "currency", currency, currencyDisplay: "narrowSymbol" })
    .format(cents / 100)
    .concat(currency === "AUD" ? " AUD" : "");

export const COUNTRY_NAMES: Record<string, string> = {
  GB: "the UK", AU: "Australia", NZ: "New Zealand", US: "the US", IE: "Ireland",
  CA: "Canada", DE: "Germany", FR: "France", NL: "the Netherlands",
};

// Default postage (AUD cents) the admin form fills in per destination. AU Post
// for a ~200 g tracked parcel; edit per offer if it's heavier.
export const DEFAULT_POSTAGE_AUD: Record<string, number> = {
  AU: 0, NZ: 1800, GB: 2000, IE: 2000, US: 2000, CA: 2000, DE: 2000, FR: 2000, NL: 2000,
};

export const giftUrl = (token: string) => `https://coastalendurance.com/gift/${token}`;

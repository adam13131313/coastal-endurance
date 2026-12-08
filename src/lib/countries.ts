// Countries for contact records. Stored as ISO 3166-1 alpha-2 codes ("GB"),
// the same form Stripe gives us on orders, so a typed "United Kingdom" and an
// order's "GB" are never two different values. Names are shown, codes saved.

// Where customers actually are, first; then everyone else alphabetically.
const PRIMARY = ["AU", "GB", "NZ", "US", "IE", "CA"];
const OTHERS = [
  "AT", "BE", "BG", "CH", "CY", "CZ", "DE", "DK", "EE", "ES", "FI", "FR", "GR", "HK",
  "HR", "HU", "IS", "IT", "JP", "LT", "LU", "LV", "MT", "NL", "NO", "PL", "PT", "RO",
  "SE", "SG", "SI", "SK", "ZA", "AE",
];

const display = (() => {
  try {
    return new Intl.DisplayNames(["en"], { type: "region" });
  } catch {
    return null;
  }
})();

export const countryName = (code: string | null | undefined): string => {
  if (!code) return "";
  if (!/^[A-Z]{2}$/.test(code)) return code; // a legacy free-text value
  return display?.of(code) ?? code;
};

const byName = (a: string, b: string) => countryName(a).localeCompare(countryName(b));

export const COUNTRY_OPTIONS: { code: string; name: string }[] = [
  ...PRIMARY,
  ...OTHERS.filter((c) => !PRIMARY.includes(c)).sort(byName),
].map((code) => ({ code, name: countryName(code) }));

// "United Kingdom" / "uk" / "gb" → "GB". Returns the input unchanged when it
// can't be matched, so nothing is ever silently lost.
const ALIASES: Record<string, string> = { UK: "GB", "GREAT BRITAIN": "GB", ENGLAND: "GB", SCOTLAND: "GB", WALES: "GB", USA: "US" };
export function toCountryCode(value: string | null | undefined): string | null {
  const v = value?.trim();
  if (!v) return null;
  const up = v.toUpperCase();
  if (ALIASES[up]) return ALIASES[up];
  if (/^[A-Z]{2}$/.test(up) && countryName(up) !== up) return up;
  const hit = COUNTRY_OPTIONS.find((o) => o.name.toUpperCase() === up);
  return hit ? hit.code : v;
}

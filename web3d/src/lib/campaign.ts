// Campaign tags (utm_source, utm_medium, utm_campaign) read from a URL query
// string, each capped at 64 characters like the store's own reader
// (_landingAttribution in api/solar-archive.js). No imports, so
// api/scripts/test_film_campaign.mjs can run it under plain node.
export const CAMPAIGN_KEYS = ["utm_source", "utm_medium", "utm_campaign"];

export function campaignTags(search: string): [string, string][] {
  const out: [string, string][] = [];
  try {
    const q = new URLSearchParams(search);
    for (const k of CAMPAIGN_KEYS) {
      const v = q.get(k);
      if (v) out.push([k, v.slice(0, 64)]);
    }
  } catch {
    return [];
  }
  return out;
}

// The holiday line on the film's first screen. The same windows and words as
// the store's banner (HOLIDAY-BANNER block in api/solar-archive.js);
// api/scripts/test_film_campaign.mjs fails when the two drift apart. Windows
// are America/Denver wall-clock strings, compared as strings.
export const HOLIDAY_WINDOWS = [
  { from: "2026-11-27T00:00:00", to: "2026-12-04T23:59:59",
    text: "20% off everything through Friday, Dec 4. Order by then for Christmas delivery in the US." },
  { from: "2026-12-05T00:00:00", to: "2026-12-24T23:59:59",
    text: "Too late for a print by Christmas? Give a gift card and let them choose their day.",
    link: { href: "https://shop.myheliogram.com/products/my-heliogram-gift-card?utm_source=myheliogram&utm_medium=banner&utm_campaign=holiday26&utm_content=film", label: "Buy a gift card" } },
];

export type HolidayWindow = { from: string; to: string; text: string; link?: { href: string; label: string } };

export function holidayLine(date: Date): string | null {
  return holidayWindow(date)?.text ?? null;
}

export function holidayWindow(date: Date): HolidayWindow | null {
  const p: Record<string, string> = {};
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Denver", hourCycle: "h23", year: "numeric", month: "2-digit",
    day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(date).forEach((x) => { p[x.type] = x.value; });
  const now = `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`;
  for (const w of HOLIDAY_WINDOWS as HolidayWindow[]) if (now >= w.from && now <= w.to) return w;
  return null;
}

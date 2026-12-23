// Category name guesses for a merchant, used when the user has no earlier
// purchase from the same merchant. The database picks the first hint that
// names one of the user's spending categories (case-insensitive), so each
// rule lists a few common names for the same kind of category.
//
// This list is separate from the CSV importer's keyword map on purpose: it
// only covers card purchases and only produces spending-category names.

import { normalizeMerchant } from "./values.js";

const RULES = [
  {
    keywords: ["uber eats", "doordash", "grubhub", "postmates", "restaurant", "cafe", "coffee", "starbucks",
      "dunkin", "mcdonald", "mcdonalds", "chipotle", "pizza", "taco", "burger", "grill", "kitchen", "diner",
      "bakery", "bar", "pub", "brewing", "subway", "panera", "chick fil a", "wendys", "caribou"],
    names: ["Dining Out", "Restaurants", "Dining", "Food & Dining", "Eating Out", "Food"],
  },
  {
    keywords: ["whole foods", "trader joe", "kroger", "safeway", "aldi", "cub foods", "hy vee", "lunds", "byerlys",
      "grocery", "groceries", "costco", "sams club", "food co op", "supermarket", "instacart"],
    names: ["Groceries", "Grocery", "Food"],
  },
  {
    keywords: ["shell", "exxon", "exxonmobil", "chevron", "bp", "holiday", "speedway", "kwik trip", "casey",
      "caseys", "marathon", "sunoco", "fuel", "gas station"],
    names: ["Gas", "Fuel", "Gas & Fuel", "Transportation", "Auto"],
  },
  {
    keywords: ["uber", "lyft", "parking", "transit", "metro"],
    names: ["Transportation", "Rideshare", "Travel"],
  },
  {
    keywords: ["netflix", "spotify", "hulu", "disney", "hbo", "youtube", "steam", "playstation", "xbox",
      "nintendo", "cinema", "theater", "theatre", "amc", "ticketmaster"],
    names: ["Entertainment", "Subscriptions", "Streaming"],
  },
  {
    keywords: ["home depot", "lowes", "menards", "ace hardware", "hardware"],
    names: ["Home Improvement", "Home Maintenance", "Home", "Household"],
  },
  {
    keywords: ["target", "walmart", "amazon", "best buy", "ikea"],
    names: ["Shopping", "Household", "General Merchandise"],
  },
  {
    keywords: ["cvs", "walgreens", "pharmacy", "clinic", "dental", "medical"],
    names: ["Health", "Medical", "Healthcare", "Pharmacy"],
  },
  {
    keywords: ["airlines", "airline", "delta air", "united airlines", "southwest", "hotel", "holiday inn", "airbnb", "marriott",
      "hilton", "expedia"],
    names: ["Travel"],
  },
  {
    keywords: ["comcast", "xfinity", "verizon", "t mobile", "at t", "spectrum"],
    names: ["Utilities", "Phone", "Internet"],
  },
];

const MAX_HINTS = 20;

/** Ordered, de-duplicated category name guesses for a merchant. */
export function categoryHints(merchant) {
  const key = ` ${normalizeMerchant(merchant).key} `;
  if (key.trim() === "") return [];
  const matches = [];
  for (const rule of RULES) {
    for (const keyword of rule.keywords) {
      if (key.includes(` ${keyword} `)) matches.push({ keyword, names: rule.names });
    }
  }
  // Longer keywords are more specific: "uber eats" replaces "uber", and
  // "holiday inn" (travel) replaces "holiday" (gas).
  matches.sort((a, b) => b.keyword.length - a.keyword.length);
  const specific = matches.filter(
    ({ keyword }, i) => !matches.slice(0, i).some((m) => m.keyword !== keyword && ` ${m.keyword} `.includes(` ${keyword} `)),
  );
  const seen = new Set();
  const hints = [];
  for (const { names } of specific) {
    for (const name of names) {
      const k = name.toLowerCase();
      if (!seen.has(k)) {
        seen.add(k);
        hints.push(name);
      }
    }
  }
  return hints.slice(0, MAX_HINTS);
}

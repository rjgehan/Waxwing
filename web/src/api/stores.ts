import { api, ApiError } from './client';

/*
 Explore → Grocery stores: what things cost at each chain of shops, from every household's
 receipts and typed prices on this server (no shop here publishes its own), and the places the
 household took off its map. Whose a price was is never sent, only how many households have
 priced there and whether one was yours. Field names match the backend's `StorePrices`,
 `StoreItemPrice` and `HiddenPlaceResponse` exactly, as the iPhone's StorePrices.swift does.

 The stores themselves come from OpenStreetMap (Overpass), not from the server: see
 `searchStores` at the bottom.
*/

export const GROCERY_STORES = '/explore/stores';

/** A branch of a shop, as somebody linked a receipt to it: every field may be missing. */
export interface ShopBranch {
  name?: string | null;
  address?: string | null;
  latitude?: number | null;
  longitude?: number | null;
}

/**
 * A chain of shops ("Kings", however each receipt spelled it): the newest price anybody paid
 * there for each thing (A to Z), the day it was last priced, how many households have, and what
 * this household's grocery list as it stands comes to there — `listTotal` for the `listPriced`
 * of its `listCount` rows still to buy that the chain has a price for. `yours` when this
 * household shops there too.
 */
export interface StorePrices {
  id: string;
  name: string;
  lastPricedOn: string | null;
  prices: StoreItemPrice[];
  listTotal: number;
  listPriced: number;
  listCount: number;
  households: number;
  yours: boolean;
  /** Branches receipts were linked to: pinned even where the map's own search does not find them. */
  places: ShopBranch[];
}

/** What one thing last cost at one chain: `price` for `quantity` `unit` of it (one, when null). */
export interface StoreItemPrice {
  ingredientId: string;
  ingredientName: string;
  price: number;
  quantity: number | null;
  unit: string | null;
  /** `YYYY-MM-DD`, as the server sends it. */
  observedOn: string | null;
  onSale: boolean;
  source: string | null;
  /** Who made it ("Twinings"), when whoever paid said. */
  brand: string | null;
  yours: boolean;
}

/**
 * A place the household said is not a grocery store — the soup kitchen filed as a food shop —
 * kept off the map until it is shown again. Known again by its name and where it stands, since
 * every search finds the map's places afresh (and the iPhone's come from Apple, not from here).
 */
export interface HiddenPlace {
  id: string;
  name: string;
  address: string | null;
  latitude: number;
  longitude: number;
  hiddenAt: string | null;
}

/** One of the household's own shops, and the branch it was last linked to. */
export interface Shop {
  id: string;
  name: string;
  place: ShopBranch | null;
}

/** A grocery store on the map: where OpenStreetMap (or a linked receipt) has it. */
export interface StorePlace {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  address?: string | null;
}

/**
 * A place, and its id: the shop and where it stands to about ten metres, so the same store found
 * by two searches is one — the iPhone's StorePlace id, word for word.
 */
export function storePlace(name: string, latitude: number, longitude: number, address?: string | null): StorePlace {
  const id = `${name.toLowerCase()}@${Math.round(latitude * 10_000)},${Math.round(longitude * 10_000)}`;
  return { id, name, latitude, longitude, address: address || null };
}

/** As the crow flies, in metres. */
export function metresBetween(a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }): number {
  const rad = Math.PI / 180;
  const dLat = (b.latitude - a.latitude) * rad;
  const dLon = (b.longitude - a.longitude) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

// --- The server ------------------------------------------------------------------------------

/**
 * Every chain anybody on the server has priced something at, with the newest prices there and
 * this household's list priced there. A server from before the store map answers 404, which the
 * map takes as "no prices yet".
 */
export async function fetchStorePrices(householdId: string): Promise<StorePrices[]> {
  try {
    const shops = await api<StorePrices[]>('GET', `/api/households/${householdId}/stores/prices`);
    // Forgiving, as the iPhone is: a shop missing its counts still shows, with what it has.
    return shops.map((s) => ({
      ...s,
      name: s.name ?? '',
      prices: s.prices ?? [],
      listTotal: Number(s.listTotal ?? 0),
      listPriced: s.listPriced ?? 0,
      listCount: s.listCount ?? 0,
      households: s.households ?? 0,
      yours: s.yours ?? false,
      places: s.places ?? [],
    }));
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return [];
    throw e;
  }
}

/** The household's own shops, each with the branch it was last linked to. */
export function fetchShops(householdId: string): Promise<Shop[]> {
  return api<Shop[]>('GET', `/api/households/${householdId}/stores`);
}

/** The places the household took off its map, lately hidden first. */
export function fetchHiddenPlaces(householdId: string): Promise<HiddenPlace[]> {
  return api<HiddenPlace[]>('GET', `/api/households/${householdId}/stores/hidden`);
}

/**
 * "Not a store": off the map for everyone in the household, on the web and the iPhone. Hiding one
 * already hidden gives back the one there is.
 */
export function hidePlace(householdId: string, place: StorePlace): Promise<HiddenPlace> {
  return api<HiddenPlace>('POST', `/api/households/${householdId}/stores/hidden`, {
    name: place.name.slice(0, 120),
    latitude: place.latitude,
    longitude: place.longitude,
    ...(place.address ? { address: place.address.slice(0, 200) } : {}),
  });
}

/** Back on the map. */
export async function showPlace(householdId: string, hiddenId: string): Promise<void> {
  await api<null>('DELETE', `/api/households/${householdId}/stores/hidden/${hiddenId}`);
}

/**
 * Whether a hidden place is this one. The server and the iPhone say: the same name (case aside)
 * within 40 m. The phone's names are Apple's and the web's are OpenStreetMap's, which do not
 * always agree ("Kings Food Markets" and "Kings"), so here a name that is the same shop by
 * `StoreMatch` counts too — still within 40 m, so a chain's other branches stay on the map.
 */
export function hides(hidden: HiddenPlace, place: StorePlace): boolean {
  const named = hidden.name.toLowerCase() === place.name.toLowerCase() || StoreMatch.key(hidden.name) === StoreMatch.key(place.name);
  return named && metresBetween(hidden, place) < 40;
}

// --- Which shop a place is -------------------------------------------------------------------

const GENERIC = new Set([
  'the', 'food', 'foods', 'market', 'markets', 'supermarket', 'supermarkets', 'grocery',
  'groceries', 'store', 'stores', 'inc', 'co', 'llc',
]);

const NOT_GROCER_WORDS = new Set([
  'liquor', 'liquors', 'wine', 'wines', 'spirits', 'beer', 'beers', 'cigar', 'cigars', 'smoke', 'smokes', 'vape',
  'tobacco', 'shelter', 'ministry', 'ministries', 'church',
]);

/**
 * Which of the server's shops a place on the map is. Receipts are headed with the chain's name
 * and its prices are the chain's, so a shop is matched by name, not by where it is: "ShopRite of
 * Hoboken" off a receipt is every ShopRite on the map, and the map's "Kings Food Markets" is the
 * receipt's "KINGS FOOD MARKETS". The words every grocer uses ("market", "foods", "the") and a
 * trailing "of <town>" are set aside first, so "Whole Foods Market" is "whole" on both sides.
 *
 * The same rules as the iPhone's StoreMatch and the server's StoreChains, word for word: change
 * one and change all three.
 */
export const StoreMatch = {
  /** The words a shop's name is known by: "shoprite", "whole", "trader joes". */
  key(name: string): string {
    const folded = name
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .replace(/'/g, '')
      .replace(/’/g, '')
      .replace(/&/g, ' and ');
    let words = folded.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 0);
    // "ShopRite of Hoboken": the town is which branch, not which shop.
    const of = words.indexOf('of');
    if (of > 0) words = words.slice(0, of);
    const kept = words.filter((w) => !GENERIC.has(w));
    // A name that is nothing but grocer's words ("The Food Market") is matched as it stands.
    return (kept.length === 0 ? words : kept).join(' ');
  },

  /** The same shop: the same key, or one key the start of the other ("kings" and "kings hoboken"). */
  same(a: string, b: string): boolean {
    const ka = StoreMatch.key(a);
    const kb = StoreMatch.key(b);
    if (!ka || !kb) return false;
    return ka === kb || ka.startsWith(kb + ' ') || kb.startsWith(ka + ' ');
  },

  /**
   * A wine shop, a tobacconist or a soup kitchen filed among the food shops; nobody does a big
   * shop there. What this misses, the household hides from the map by hand (Not a store).
   */
  notGrocer(name: string): boolean {
    const lowered = name.toLowerCase();
    const words = lowered.split(/[^\p{L}]+/u);
    if (words.some((w) => NOT_GROCER_WORDS.has(w))) return true;
    return ['soup kitchen', 'food bank', 'community fridge', 'food pantry'].some((phrase) => lowered.includes(phrase));
  },

  /** The shop a place is, if it is one — the one priced most lately when two match. */
  shop(name: string, shops: StorePrices[]): StorePrices | null {
    let best: StorePrices | null = null;
    for (const s of shops) {
      if (!StoreMatch.same(s.name, name)) continue;
      if (!best || (s.lastPricedOn ?? '') > (best.lastPricedOn ?? '')) best = s;
    }
    return best;
  },
};

/**
 * A branch a receipt was linked to, as a place on the map under its own name when that is the
 * chain's ("Kings" under "Kings Food Markets" keeps "Kings"; a stray name gives way). Null with
 * nowhere to stand.
 */
export function branchPlace(branch: ShopBranch, chain: string): StorePlace | null {
  if (branch.latitude == null || branch.longitude == null) return null;
  const named = branch.name && StoreMatch.same(branch.name, chain) ? branch.name : chain;
  return storePlace(named, branch.latitude, branch.longitude, branch.address);
}

// --- The words -------------------------------------------------------------------------------

/**
 * Prices are kept as numbers with no currency; the iPhone says them in the phone's own, or
 * dollars when it will not say. A browser has no currency of its own, so dollars, in the
 * browser's way of writing them.
 */
const CURRENCY = 'USD';

/** "$3.49". */
export function moneyText(value: number): string {
  return new Intl.NumberFormat(undefined, { style: 'currency', currency: CURRENCY }).format(value);
}

/** "≈ $3.49": a last-paid price, which is a guess at today's. */
export function moneyAbout(value: number): string {
  return `≈ ${moneyText(value)}`;
}

/** "Oct 18" from "2026-10-18", with the year only when it is not this one. */
export function dayText(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return null;
  const date = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString(undefined, sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' });
}

/** "2", "1.32": a quantity as typed, without trailing noughts. */
function numberText(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Number(value.toPrecision(6)));
}

/** "1.32 lb", "2" — how much a price was for, or null for one of something. */
function amountText(quantity: number | null, unit: string | null): string | null {
  const u = unit?.trim() ?? '';
  if (quantity == null || (quantity === 1 && !u)) return null;
  return [numberText(quantity), u || null].filter(Boolean).join(' ');
}

/** "Twinings, 20 bags", "Twinings", "20 bags" — whose and how much a price was for, or null. */
function whatText(brand: string | null, quantity: number | null, unit: string | null): string | null {
  const b = brand?.trim();
  const parts = [b || null, amountText(quantity, unit)].filter(Boolean);
  return parts.length ? parts.join(', ') : null;
}

/** "Baby spinach": a grocery name as a row's title. */
export function titled(name: string): string {
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** The words the store map is written in (the iPhone's StoreWords). */
export const StoreWords = {
  /** "≈ $42.00 for 12 of 18 things on your list", or what is missing for there to be one. */
  list(shop: StorePrices): string {
    if (shop.listCount === 0) return 'Nothing on your list to price';
    if (shop.listPriced === 0) return 'No prices here for anything on your list';
    const things = shop.listCount === 1 ? 'thing' : 'things';
    return `${moneyAbout(shop.listTotal)} for ${shop.listPriced} of ${shop.listCount} ${things} on your list`;
  },

  /** "23 prices from 3 households · last Oct 18", or that there are none yet. */
  priced(shop: StorePrices): string {
    if (shop.prices.length === 0) return 'No prices yet';
    let words = `${shop.prices.length} ${shop.prices.length === 1 ? 'price' : 'prices'}`;
    if (shop.households > 1) words += ` from ${shop.households} households`;
    else if (!shop.yours) words += ' from another household';
    const day = dayText(shop.lastPricedOn);
    return day ? `${words} · last ${day}` : words;
  },

  /**
   * "Twinings, 20 bags · Oct 18 · on sale · yours" — under a price in a shop's list. "yours" only
   * where others have prices there too; at a shop only you have priced, every one would say it.
   */
  detail(price: StoreItemPrice, sayYours = true): string | null {
    const parts = [
      whatText(price.brand, price.quantity, price.unit),
      dayText(price.observedOn),
      price.onSale ? 'on sale' : null,
      sayYours && price.yours ? 'yours' : null,
    ].filter(Boolean);
    return parts.length ? parts.join(' · ') : null;
  },

  /** What a pin says: the list at this shop ("≈ $42"), or how many prices there are when the list has none. */
  pin(shop: StorePrices): string {
    return shop.listPriced > 0
      ? moneyAbout(shop.listTotal).replace('.00', '')
      : `${shop.prices.length} ${shop.prices.length === 1 ? 'price' : 'prices'}`;
  },

  /** "0.4 mi", "650 ft", "1.2 km", "300 m" — in the browser's own units, as Maps says them. */
  distance(metres: number): string {
    const region = (() => {
      try {
        return new Intl.Locale(navigator.language).maximize().region ?? '';
      } catch {
        return '';
      }
    })();
    const imperial = ['US', 'LR', 'MM'].includes(region);
    const fmt = (value: number, unit: string, places: number) =>
      new Intl.NumberFormat(undefined, { style: 'unit', unit, unitDisplay: 'short', maximumFractionDigits: places, minimumFractionDigits: places }).format(value);
    if (imperial) {
      const miles = metres / 1609.344;
      // Under a tenth of a mile Maps counts feet, to the nearest ten.
      return miles < 0.1 ? fmt(Math.round(metres / 0.3048 / 10) * 10, 'foot', 0) : fmt(miles, 'mile', 1);
    }
    return metres < 1000 ? fmt(Math.round(metres / 10) * 10, 'meter', 0) : fmt(metres / 1000, 'kilometer', 1);
  },
};

// --- OpenStreetMap ---------------------------------------------------------------------------

/** The public Overpass API: OpenStreetMap's shops, with no key and nothing to sign up for. */
export const OVERPASS_URL = 'https://overpass-api.de/api/interpreter';

/**
 * The kinds of shop searched for: where a household does its food shopping — supermarkets and
 * grocers, the greengrocer, butcher and deli, and the corner shop (Apple's "food market", which
 * the iPhone searches, takes in delis and corner shops too). Bakeries, off-licences and the like
 * are left out: nobody prices a grocery list there.
 */
const SHOP_KINDS = ['supermarket', 'grocery', 'greengrocer', 'convenience', 'butcher', 'deli'];

/** At most this much of the world (in degrees, either way) is searched at once: a town, not a state. */
export const SEARCH_SPAN_LIMIT = 0.3;

export interface Bounds {
  south: number;
  west: number;
  north: number;
  east: number;
}

export function boundsContain(b: Bounds, p: { latitude: number; longitude: number }): boolean {
  return p.latitude >= b.south && p.latitude <= b.north && p.longitude >= b.west && p.longitude <= b.east;
}

/** A search that did not come back, said as a sentence for the map. */
export class StoreSearchError extends Error {}

interface OverpassElement {
  type: 'node' | 'way' | 'relation';
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
}


/** "12 River St": the street address OpenStreetMap has, or the town when it has no street. */
function addressOf(tags: Record<string, string>): string | null {
  const street = tags['addr:street'];
  if (street) return [tags['addr:housenumber'], street].filter(Boolean).join(' ');
  return tags['addr:city'] ?? null;
}

/**
 * The grocers OpenStreetMap knows in `bounds`, and any shop there named like one of `chains` (at
 * most eight, as the iPhone searches) — a Kings filed as something other than a grocer still
 * shows. One request, of a few kilobytes; it is asked for on opening and on "Search this area",
 * never on every drag. Grocers whose names say they are not one (`StoreMatch.notGrocer`) are left
 * out; shops found by name are kept only where the name really is the chain's.
 */
export async function searchStores(bounds: Bounds, chains: string[], signal?: AbortSignal): Promise<StorePlace[]> {
  const box = `${bounds.south.toFixed(5)},${bounds.west.toFixed(5)},${bounds.north.toFixed(5)},${bounds.east.toFixed(5)}`;
  // A chain's first word is what its branches share most reliably ("trader" in "Trader Joe's",
  // whose apostrophe the key drops), and only letters and digits, so nothing in it needs escaping
  // in the query; StoreMatch then says which of what came back really is it.
  const firstWords = [...new Set(chains.slice(0, 8).map((c) => StoreMatch.key(c).split(' ')[0]).filter((w) => w && w.length > 1))];
  const byName = firstWords.length ? `nwr["shop"]["name"~"${firstWords.join('|')}",i](${box});` : '';
  const query = `[out:json][timeout:20];
(
  nwr["shop"~"^(${SHOP_KINDS.join('|')})$"](${box});
  ${byName}
);
out center tags 400;`;

  let res: Response;
  try {
    res = await fetch(OVERPASS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `data=${encodeURIComponent(query)}`,
      signal,
    });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new StoreSearchError("Couldn't reach the map's store search. Check your connection and try again.");
  }
  if (res.status === 429 || res.status === 504) {
    throw new StoreSearchError("The map's store search is busy just now. Try again in a minute.");
  }
  if (!res.ok) throw new StoreSearchError("Couldn't search for stores here. Try again in a moment.");
  let data: { elements?: OverpassElement[]; remark?: string };
  try {
    data = await res.json();
  } catch {
    throw new StoreSearchError("Couldn't search for stores here. Try again in a moment.");
  }
  // Overpass says it ran out of time in a remark, with what it had so far (often nothing).
  if (data.remark && /timed out|runtime error/i.test(data.remark) && !(data.elements ?? []).length) {
    throw new StoreSearchError("The map's store search took too long. Zoom in a little and try again.");
  }

  const found: StorePlace[] = [];
  for (const el of data.elements ?? []) {
    const tags = el.tags ?? {};
    const lat = el.lat ?? el.center?.lat;
    const lon = el.lon ?? el.center?.lon;
    const name = (tags.name ?? tags.brand ?? '').trim();
    if (lat == null || lon == null || !name) continue;
    const place = storePlace(name, lat, lon, addressOf(tags));
    const grocer = SHOP_KINDS.includes(tags.shop ?? '');
    const chain = chains.slice(0, 8).some((c) => StoreMatch.same(name, c));
    if (chain || (grocer && !StoreMatch.notGrocer(name))) found.push(place);
  }
  return found;
}

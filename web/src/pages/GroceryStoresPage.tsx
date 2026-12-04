import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { useHousehold } from '../household/HouseholdContext';
import { useTablessScreen } from '../components/Layout';
import NoHousehold from '../components/NoHousehold';
import { Icon } from '../components/icons';
import { ActionMenu, Button, cx, IconButton, NavBar, NoteBox, Tile } from '../components/ui';
import {
  DirectionsLink,
  HiddenPlacesSheet,
  pricePinHtml,
  storeDotHtml,
  StorePricesSheet,
  YourShopsSheet,
} from '../components/explore/StoreParts';
import {
  boundsContain,
  branchPlace,
  fetchHiddenPlaces,
  fetchShops,
  fetchStorePrices,
  hidePlace,
  hides,
  metresBetween,
  searchStores,
  SEARCH_SPAN_LIMIT,
  showPlace,
  StoreMatch,
  StoreSearchError,
  StoreWords,
  type Bounds,
  type HiddenPlace,
  type StorePlace,
  type StorePrices,
} from '../api/stores';

/**
 * Explore → Grocery stores: a map of the grocery stores around you (OpenStreetMap's, so nothing to
 * sign up for and no key), with every chain anybody on this server has prices from picked out by
 * what your list would come to there — "≈ $42" on the pin. Tap a store for where it is and the
 * way there, and, for one with prices, every price paid there. The iPhone's StoreMap.swift is the
 * same screen on Apple Maps.
 *
 * The prices are everybody's on the server, pooled by chain: what their receipts said and what
 * they typed on a grocery row with a shop, the newest for each thing. Whose a price was is never
 * shown (the server does not send it), only how many households have priced there and which
 * prices are yours. A store nobody has a receipt from is on the map all the same, plainly, with a
 * word on how its prices get there. Shops are matched to the map by name (`StoreMatch`), since a
 * receipt names the chain and the chain sets the prices.
 *
 * The map searches where it opens — on you, when the browser may say where you are; else on the
 * household's linked branches — and again only when you ask after moving it ("Search this area"),
 * never on every drag: the stores come from the public Overpass server, which is shared by
 * everybody and asks to be used lightly. The household's own shops are searched for by name as
 * well, so a Kings filed as something other than a grocer still shows, and every branch a receipt
 * was linked to (by anyone) is pinned where it stands.
 *
 * What the map calls a food shop and is not one — the soup kitchen down the street — the household
 * hides from its map (Not a store), on every phone and browser in the house, and can show again.
 */
export default function GroceryStoresPage() {
  useTablessScreen();
  const { activeHouseholdId } = useHousehold();

  const mapEl = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const pins = useRef<L.LayerGroup | null>(null);
  const youDot = useRef<L.CircleMarker | null>(null);

  const [shops, setShops] = useState<StorePrices[]>([]);
  const shopsRef = useRef<StorePrices[]>([]);
  shopsRef.current = shops;
  const [places, setPlaces] = useState<StorePlace[]>([]);
  const [hidden, setHidden] = useState<HiddenPlace[]>([]);
  /** The one just hidden, for Undo. */
  const [justHidden, setJustHidden] = useState<HiddenPlace | null>(null);
  const [selection, setSelection] = useState<string | null>(null);
  /** Opened, located and first searched: until then "Search this area" would only be in the way. */
  const [started, setStarted] = useState(false);
  const [searching, setSearching] = useState(false);
  const searchingRef = useRef(false);
  /** What the map shows now, and what the places on it were found for. */
  const [view, setView] = useState<Bounds | null>(null);
  const [searched, setSearched] = useState<Bounds | null>(null);
  /** The map shows too much of the world to search it all at once. */
  const [tooWide, setTooWide] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [you, setYou] = useState<{ latitude: number; longitude: number } | null>(null);
  const [refused, setRefused] = useState(false);
  const [sheet, setSheet] = useState<
    { kind: 'shops' } | { kind: 'prices'; shop: StorePrices; place: StorePlace | null } | { kind: 'hidden' } | null
  >(null);

  /** The places found, less the ones the household hid. */
  const shown = useMemo(() => places.filter((p) => !hidden.some((h) => hides(h, p))), [places, hidden]);
  const selected = shown.find((p) => p.id === selection) ?? null;

  /** Far enough from where the places were found that they may no longer be the ones around. */
  const moved = useMemo(() => {
    if (!view || !searched) return false;
    const across = Math.max(searched.north - searched.south, searched.east - searched.west);
    const shift = Math.max(
      Math.abs((view.north + view.south) / 2 - (searched.north + searched.south) / 2),
      Math.abs((view.east + view.west) / 2 - (searched.east + searched.west) / 2),
    );
    const zoom = (view.north - view.south) / Math.max(searched.north - searched.south, 0.0001);
    return shift > across * 0.35 || zoom > 2 || zoom < 0.4;
  }, [view, searched]);

  const distanceTo = useCallback((place: StorePlace) => (you ? StoreWords.distance(metresBetween(you, place)) : null), [you]);

  // --- The map itself ------------------------------------------------------------------------

  useEffect(() => {
    if (!mapEl.current || mapRef.current) return;
    const map = L.map(mapEl.current, { zoomControl: false, attributionControl: false });
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      // OpenStreetMap's tiles are free on the condition that this is always on show.
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors',
    }).addTo(map);
    // Top left, where the cards along the bottom never cover it.
    L.control.attribution({ position: 'topleft', prefix: false }).addTo(map);
    L.control.zoom({ position: 'topright' }).addTo(map);
    pins.current = L.layerGroup().addTo(map);
    map.on('moveend', () => setView(boundsOf(map)));
    map.on('click', () => setSelection(null));
    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
      pins.current = null;
      youDot.current = null;
    };
  }, []);

  // The pins: one for each shop with prices, a dot for every other store. Redrawn whole, which
  // for a few hundred markers is quicker than keeping track of them.
  useEffect(() => {
    const layer = pins.current;
    if (!layer) return;
    layer.clearLayers();
    // The chosen one last, so it is drawn over its neighbours.
    const ordered = [...shown].sort((a, b) => Number(a.id === selection) - Number(b.id === selection));
    for (const place of ordered) {
      const shop = StoreMatch.shop(place.name, shops);
      const priced = shop != null && shop.prices.length > 0;
      const on = place.id === selection;
      const marker = L.marker([place.latitude, place.longitude], {
        icon: L.divIcon({
          className: 'store-marker',
          html: priced ? pricePinHtml(StoreWords.pin(shop), on) : storeDotHtml(on),
          // Sized by what is in it; placed below, once it is on the map and can be measured.
          iconSize: null as unknown as L.PointExpression,
        }),
        title: place.name,
        riseOnHover: true,
        zIndexOffset: on ? 2000 : priced ? 1000 : 0,
      });
      marker.on('click', () => setSelection(place.id));
      marker.addTo(layer);
      const el = marker.getElement();
      if (el) {
        el.setAttribute('aria-label', priced ? `${place.name}, ${StoreWords.pin(shop)} for your list` : place.name);
        // A price pin stands on its point; a dot sits on the spot.
        el.style.marginLeft = `${-el.offsetWidth / 2}px`;
        el.style.marginTop = `${priced ? -el.offsetHeight : -el.offsetHeight / 2}px`;
      }
    }
  }, [shown, shops, selection]);

  // You, as the blue dot.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !you) return;
    youDot.current?.remove();
    youDot.current = L.circleMarker([you.latitude, you.longitude], {
      radius: 7,
      weight: 3,
      color: '#ffffff',
      fillColor: '#2f7cf6',
      fillOpacity: 1,
      interactive: false,
    }).addTo(map);
  }, [you]);

  // --- Searching -----------------------------------------------------------------------------

  /**
   * The grocers OpenStreetMap has in what the map shows, and the shops with prices by name — at
   * most eight of those, the household's own first, then the ones priced most lately — all in the area, one of each, with every
   * branch a receipt was linked to pinned too. Nothing is asked for while one is on its way.
   */
  const search = useCallback(async () => {
    const map = mapRef.current;
    if (!map || searchingRef.current) return;
    const area = boundsOf(map);
    if (area.north - area.south > SEARCH_SPAN_LIMIT || area.east - area.west > SEARCH_SPAN_LIMIT) {
      setTooWide(true);
      return;
    }
    setTooWide(false);
    searchingRef.current = true;
    setSearching(true);
    setError(null);
    const priced = shopsRef.current.filter((s) => s.prices.length > 0);

    // Branches receipts were linked to: where somebody really bought, even where OpenStreetMap
    // files the shop as something else or does not have it.
    const branches: StorePlace[] = [];
    for (const shop of priced) {
      for (const branch of shop.places) {
        const place = branchPlace(branch, shop.name);
        if (place && boundsContain(area, place)) branches.push(place);
      }
    }

    // Overpass gives up on its own after 20 seconds; this is for a connection that never answers.
    const timer = new AbortController();
    const timeout = window.setTimeout(() => timer.abort(), 25_000);
    let found: StorePlace[] | null = null;
    try {
      // The household's own shops first, so the eight looked for by name are never all other people's.
      const byName = [...priced.filter((s) => s.yours), ...priced.filter((s) => !s.yours)].map((s) => s.name);
      found = await searchStores(area, byName, timer.signal);
    } catch (e) {
      setError(
        e instanceof StoreSearchError
          ? e.message
          : timer.signal.aborted
            ? "The map's store search took too long. Try again in a moment."
            : "Couldn't search for stores here. Try again in a moment.",
      );
    } finally {
      window.clearTimeout(timeout);
    }

    const all = [...(found ?? [])];
    // One the search found there already is the same shop.
    for (const b of branches) {
      if (!all.some((f) => StoreMatch.same(f.name, b.name) && metresBetween(f, b) < 80)) all.push(b);
    }
    const seen = new Set<string>();
    const next = all.filter((p) => !seen.has(p.id) && seen.add(p.id));
    setPlaces(next);
    // A search that failed is still to do: "Search this area" stays up to try again.
    setSearched(found ? area : null);
    setSelection((s) => (s && next.some((p) => p.id === s) ? s : null));
    searchingRef.current = false;
    setSearching(false);
  }, []);

  // --- Opening -------------------------------------------------------------------------------

  useEffect(() => {
    if (!activeHouseholdId) return;
    let live = true;
    (async () => {
      const where = locate((late) => live && setYou(late), () => live && setRefused(true));
      fetchHiddenPlaces(activeHouseholdId)
        .then((h) => live && setHidden(h))
        .catch(() => {
          // Nothing hidden is the safe way to be wrong: the places are only back on the map.
        });
      const prices = fetchStorePrices(activeHouseholdId).catch((e: Error) => {
        if (live) setError(`Couldn't load the prices. ${e.message}`);
        return [] as StorePrices[];
      });
      const own = fetchShops(activeHouseholdId).catch(() => []);
      const [here, chains, ours] = await Promise.all([where, prices, own]);
      const map = mapRef.current;
      if (!live || !map) return;
      setShops(chains);
      shopsRef.current = chains;
      if (here) {
        setYou(here);
        map.setView([here.latitude, here.longitude], 15);
      } else {
        // Where the household shops: its own shops' branches, and any branch of a chain it shops at.
        const branches = [
          ...ours.map((s) => s.place),
          ...chains.filter((c) => c.yours).flatMap((c) => c.places),
        ].filter((b): b is NonNullable<typeof b> => b != null && b.latitude != null && b.longitude != null);
        if (branches.length) {
          map.fitBounds(L.latLngBounds(branches.map((b) => [b.latitude!, b.longitude!] as [number, number])), {
            maxZoom: 15,
            padding: [40, 40],
          });
        } else {
          // Nowhere to start from: the whole of the US, to be zoomed in on and searched.
          map.setView(FALLBACK_CENTRE, 4);
        }
      }
      setView(boundsOf(map));
      setStarted(true);
      await search();
    })();
    return () => {
      live = false;
    };
  }, [activeHouseholdId, search]);

  /** Back to where you are. */
  function recentre() {
    if (you) mapRef.current?.setView([you.latitude, you.longitude], Math.max(mapRef.current.getZoom(), 15));
  }

  // --- Hiding and showing --------------------------------------------------------------------

  const undoTimer = useRef<number | null>(null);
  useEffect(() => () => {
    if (undoTimer.current) window.clearTimeout(undoTimer.current);
  }, []);

  function clearUndo(place: HiddenPlace) {
    if (undoTimer.current) window.clearTimeout(undoTimer.current);
    undoTimer.current = window.setTimeout(() => setJustHidden((j) => (j?.id === place.id ? null : j)), 6_000);
  }

  /** Off the map at once, for the household; Undo for a few seconds. A server that will not keep it puts it back, with why. */
  async function hide(place: StorePlace) {
    if (!activeHouseholdId) return;
    setSelection(null);
    const pending: HiddenPlace = {
      id: `pending-${place.id}`,
      name: place.name,
      address: place.address ?? null,
      latitude: place.latitude,
      longitude: place.longitude,
      hiddenAt: null,
    };
    setHidden((h) => [pending, ...h]);
    setJustHidden(pending);
    try {
      const kept = await hidePlace(activeHouseholdId, place);
      // Hidden already (from a phone, say): the one there is comes back, and is kept once.
      setHidden((h) => [kept, ...h.filter((x) => x.id !== pending.id && x.id !== kept.id)]);
      setJustHidden((j) => (j?.id === pending.id ? kept : j));
      clearUndo(kept);
    } catch (e) {
      setHidden((h) => h.filter((x) => x.id !== pending.id));
      setJustHidden((j) => (j?.id === pending.id ? null : j));
      setError(`Couldn't hide ${place.name}. ${(e as Error).message}`);
    }
  }

  /** Back on the map; hidden again if the server says no. */
  async function show(place: HiddenPlace) {
    if (!activeHouseholdId) return;
    setHidden((h) => h.filter((x) => x.id !== place.id));
    setJustHidden((j) => (j?.id === place.id ? null : j));
    if (place.id.startsWith('pending-')) return;
    try {
      await showPlace(activeHouseholdId, place.id);
    } catch (e) {
      setHidden((h) => [place, ...h]);
      setError(`Couldn't show ${place.name} again. ${(e as Error).message}`);
    }
  }

  if (!activeHouseholdId) return <NoHousehold />;

  const priced = shops.filter((s) => s.prices.length > 0);
  const offerSearch = started && !searching && (moved || searched == null);

  // --- The cards along the bottom ------------------------------------------------------------

  /** A store tapped on the map: where it is, how far, and — one with prices — what it costs there. */
  function placeCard(place: StorePlace) {
    const shop = StoreMatch.shop(place.name, shops);
    const hasPrices = shop != null && shop.prices.length > 0;
    const whereabouts = [place.address, distanceTo(place)].filter(Boolean).join(' · ');
    return (
      <div className="card space-y-3 p-4 shadow-lift" aria-label={place.name} role="region">
        <div className="flex items-start gap-3">
          <Tile icon="cart" tone={hasPrices ? 'accent' : 'sky'} size={40} />
          <div className="min-w-0 flex-1">
            <p className="text-[1.0625rem] font-semibold leading-snug">{place.name}</p>
            {whereabouts && <p className="line-clamp-2 text-[0.8125rem] text-muted">{whereabouts}</p>}
          </div>
          <IconButton label={`Close ${place.name}`} shape="plain" onClick={() => setSelection(null)} className="!h-[30px] !w-[30px] text-muted">
            <Icon name="x" size={14} strokeWidth={2.4} />
          </IconButton>
        </div>
        {hasPrices ? (
          <div>
            <p className="text-[0.9375rem] font-semibold">{StoreWords.list(shop)}</p>
            <p className="text-[0.8125rem] text-muted">{StoreWords.priced(shop)}</p>
          </div>
        ) : (
          <p className="text-[0.8125rem] text-muted">
            No prices from here yet. Scan the receipt next time you shop here (on the iPhone app), and what it cost shows here
            for everyone on this server.
          </p>
        )}
        <div className="flex items-center gap-2.5">
          {hasPrices && (
            <Button size="sm" icon="list" onClick={() => setSheet({ kind: 'prices', shop, place })}>
              Prices here
            </Button>
          )}
          <DirectionsLink place={place} from={you} />
          {hasPrices ? (
            // A shop with prices is seldom the mistake; its way off the map is tucked away.
            <ActionMenu
              label={`More for ${place.name}`}
              className="ml-auto"
              items={[{ label: 'Not a store — hide it', tone: 'danger', onSelect: () => hide(place) }]}
            />
          ) : (
            <Button
              variant="secondary"
              size="sm"
              icon="eyeOff"
              title="Hides it from the map for everyone in your household"
              onClick={() => hide(place)}
            >
              Not a store
            </Button>
          )}
        </div>
      </div>
    );
  }

  /** Nothing tapped: the shops with prices, how to see stores near you, or how prices get here. */
  const overview = (
    <div className="flex flex-col items-center gap-2.5">
      {refused && (
        <NoteBox tone="mustard" icon="locate" className="w-full">
          Allow location for this site to see the stores near you — it's in your browser's settings for this page.
        </NoteBox>
      )}
      {tooWide && (
        <NoteBox tone="sky" icon="search" className="w-full">
          Zoom in on where you shop, then Search this area.
        </NoteBox>
      )}
      {error && (
        <NoteBox tone="mustard" icon="triangleAlert" className="w-full">
          {error}
        </NoteBox>
      )}
      {justHidden && (
        <div className="card flex w-full items-center gap-2.5 px-3.5 py-3" role="status">
          <Icon name="eyeOff" size={16} className="shrink-0 text-muted" />
          <span className="min-w-0 flex-1 text-[0.875rem]">Hid {justHidden.name} for your household</span>
          <button type="button" onClick={() => show(justHidden)} className="press text-[0.9375rem] font-semibold text-accent-ink">
            Undo
          </button>
        </div>
      )}
      <button
        type="button"
        onClick={() => priced.length > 0 && setSheet({ kind: 'shops' })}
        disabled={priced.length === 0}
        className="card press flex w-full items-center gap-3 p-3.5 text-left shadow-lift disabled:active:bg-surface"
      >
        <Tile icon="tag" tone="herb" size={40} />
        <span className="min-w-0 flex-1">
          <span className="block text-base font-semibold">{priced.length === 0 ? 'No prices yet' : 'Shops with prices'}</span>
          <span className="block text-[0.8125rem] text-muted">
            {priced.length === 0
              ? 'Nobody here has scanned a receipt yet. Scan one after you shop (on the iPhone app: Groceries → ••• → Scan a receipt), and its prices show here for everyone.'
              : priced
                  .slice(0, 2)
                  .map((s) => `${s.name} ${StoreWords.pin(s)}`)
                  .join(' · ')}
          </span>
        </span>
        {searching ? (
          <span className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-line border-t-muted" aria-label="Searching" />
        ) : (
          priced.length > 0 && <Icon name="chevR" size={16} className="shrink-0 text-faint" />
        )}
      </button>
      {hidden.length > 0 && !justHidden && (
        <button
          type="button"
          onClick={() => setSheet({ kind: 'hidden' })}
          className="press material-bar rounded-full px-3 py-[7px] text-[0.8125rem] font-medium text-muted"
        >
          {hidden.length === 1 ? '1 place hidden · Show it' : `${hidden.length} places hidden · Show them`}
        </button>
      )}
    </div>
  );

  return (
    <div className="flex flex-col bg-bg max-md:fixed max-md:inset-0 max-md:z-10 max-md:pt-safe md:h-[calc(100dvh-7.5rem)]">
      <NavBar back="/explore" backLabel="Explore" title="Grocery stores" className="max-md:px-5" />
      <div className="relative min-h-0 flex-1 overflow-hidden md:rounded-card md:border md:border-line">
        {/* Its own stacking context, so Leaflet's panes stay under the cards laid over it. */}
        <div ref={mapEl} className="absolute inset-0 isolate z-0 bg-surface2 !font-sans" aria-label="Map of grocery stores" role="region" />
        <div className="pointer-events-none absolute inset-x-0 top-3 z-[1] flex justify-center">
          {offerSearch && (
            <Button variant="dark" size="sm" icon="search" className="pointer-events-auto shadow-lift" onClick={() => search()}>
              Search this area
            </Button>
          )}
        </div>
        {you && (
          <div className="absolute right-[10px] top-[86px] z-[1]">
            <IconButton label="Show where you are" shape="round" onClick={recentre} className="shadow-card">
              <Icon name="locate" size={18} />
            </IconButton>
          </div>
        )}
        <div className={cx('absolute inset-x-0 bottom-0 z-[1] px-4 pb-[max(env(safe-area-inset-bottom),0.75rem)] md:px-5 md:pb-5')}>
          <div className="mx-auto max-w-md">{selected ? placeCard(selected) : overview}</div>
        </div>
      </div>

      {sheet?.kind === 'shops' && (
        <YourShopsSheet shops={shops} onOpen={(shop) => setSheet({ kind: 'prices', shop, place: null })} onClose={() => setSheet(null)} />
      )}
      {sheet?.kind === 'prices' && (
        <StorePricesSheet
          shop={sheet.shop}
          place={sheet.place}
          distance={sheet.place ? distanceTo(sheet.place) : null}
          from={you}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet?.kind === 'hidden' && <HiddenPlacesSheet hidden={hidden} onShow={show} onClose={() => setSheet(null)} />}
    </div>
  );
}

/** The middle of the contiguous US: where the map opens with nowhere better to go. */
const FALLBACK_CENTRE: [number, number] = [39.5, -98.35];

function boundsOf(map: L.Map): Bounds {
  const b = map.getBounds();
  return { south: b.getSouth(), west: b.getWest(), north: b.getNorth(), east: b.getEast() };
}

/**
 * Where you are, once, to start the map there and say how far each store is — or null when the
 * browser cannot or may not say (`onRefused` when it was asked and said no). Nothing is kept.
 * A browser that leaves the question unanswered is not waited on for long; an answer that comes
 * after that still puts you on the map (`onLate`), without moving it.
 */
function locate(
  onLate: (where: { latitude: number; longitude: number }) => void,
  onRefused: () => void,
): Promise<{ latitude: number; longitude: number } | null> {
  return new Promise((resolve) => {
    if (!('geolocation' in navigator)) return resolve(null);
    let settled = false;
    const timer = window.setTimeout(() => {
      settled = true;
      resolve(null);
    }, 12_000);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const where = { latitude: pos.coords.latitude, longitude: pos.coords.longitude };
        if (settled) return onLate(where);
        settled = true;
        window.clearTimeout(timer);
        resolve(where);
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) onRefused();
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        resolve(null);
      },
      { enableHighAccuracy: false, maximumAge: 5 * 60_000, timeout: 10_000 },
    );
  });
}

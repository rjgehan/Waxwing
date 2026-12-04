import { useState } from 'react';
import { iconMarkup } from '../icons';
import { Button, cx, List, Pill, Row, SearchField, Sheet, Tile } from '../ui';
import {
  moneyText,
  StoreWords,
  titled,
  type HiddenPlace,
  type StorePlace,
  type StorePrices,
} from '../../api/stores';

/*
 The pieces of Explore → Grocery stores (GroceryStoresPage): the pins Leaflet puts on the map, the
 way there, and the three sheets — every chain with prices, one chain's prices, and the places the
 household hid. The iPhone's StoreMap.swift has the same pieces under the same names.
*/

// --- Pins ------------------------------------------------------------------------------------

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/**
 * One of the shops with prices on the map: what the list comes to there, in a pill with a point
 * beneath it. Markup rather than React, because Leaflet draws its markers itself; the tip of the
 * point is where the shop stands (GroceryStoresPage sets the offset once it is on the map).
 */
export function pricePinHtml(text: string, on: boolean): string {
  return (
    `<span class="flex flex-col items-center drop-shadow-[0_2px_4px_rgba(0,0,0,0.18)] transition-transform duration-150 origin-bottom ${on ? 'scale-110' : ''}">` +
    `<span class="flex items-center gap-1 whitespace-nowrap rounded-full px-[9px] py-[5px] text-[0.8125rem] font-bold tabular-nums ${
      on ? 'bg-accent text-on-accent' : 'border-[1.5px] border-accent bg-surface text-accent-ink'
    }">${iconMarkup('cart', 12, 2.4)}<span>${escapeHtml(text)}</span></span>` +
    `<span class="-mt-px h-0 w-0 border-x-[6px] border-t-[7px] border-x-transparent border-t-accent"></span>` +
    `</span>`
  );
}

/** A store with no prices: a small dot, so a street of delis does not bury the shops that have something to say. */
export function storeDotHtml(on: boolean): string {
  return (
    `<span class="flex items-center justify-center rounded-full border-[1.5px] border-surface text-surface shadow-[0_1px_2px_rgba(0,0,0,0.25)] transition-all duration-150 ${
      on ? 'h-7 w-7 bg-ink' : 'h-[18px] w-[18px] bg-muted'
    }">${iconMarkup('cart', on ? 13 : 9, 2.6)}</span>`
  );
}

// --- The way there ---------------------------------------------------------------------------

/**
 * Directions on OpenStreetMap, from where you are when the browser has said — the map's own
 * site, as the iPhone hands its stores to Apple Maps. It opens beside the app.
 */
export function directionsUrl(place: StorePlace, from: { latitude: number; longitude: number } | null): string {
  const start = from ? `${from.latitude.toFixed(5)},${from.longitude.toFixed(5)}` : '';
  const route = `${start};${place.latitude.toFixed(5)},${place.longitude.toFixed(5)}`;
  return `https://www.openstreetmap.org/directions?route=${encodeURIComponent(route)}`;
}

const LINK_BUTTON =
  'press inline-flex items-center justify-center gap-1.5 select-none font-semibold border border-line bg-surface text-ink active:bg-surface2';

/** Directions as a button: a link, so it opens a tab of its own. */
export function DirectionsLink({
  place,
  from,
  size = 'sm',
  className,
}: {
  place: StorePlace;
  from: { latitude: number; longitude: number } | null;
  size?: 'sm' | 'md';
  className?: string;
}) {
  return (
    <a
      href={directionsUrl(place, from)}
      target="_blank"
      rel="noopener noreferrer"
      className={cx(
        LINK_BUTTON,
        size === 'sm' ? 'h-9 rounded-[11px] px-3.5 text-[0.875rem]' : 'h-11 rounded-[13px] px-4 text-[1rem]',
        className,
      )}
    >
      <span aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconMarkup('directions', size === 'sm' ? 16 : 19) }} className="flex" />
      Directions
    </a>
  );
}

// --- Sheets ----------------------------------------------------------------------------------

/** Every chain with prices, each with your list priced there; tap one for its prices. */
export function YourShopsSheet({
  shops,
  onOpen,
  onClose,
}: {
  shops: StorePrices[];
  onOpen: (shop: StorePrices) => void;
  onClose: () => void;
}) {
  const priced = shops.filter((s) => s.prices.length > 0);
  return (
    <Sheet title="Shops with prices" subtitle="From everyone's receipts on this server" onClose={onClose}>
      <div className="space-y-3">
        <List label="Shops with prices" inset={68}>
          {priced.map((shop) => (
            <Row
              key={shop.id}
              lead={<Tile icon="cart" tone="accent" size={40} />}
              title={shop.name}
              subtitle={StoreWords.list(shop)}
              wrap
              end={shop.yours ? <Pill tone="herb">You shop here</Pill> : undefined}
              chevron
              onClick={() => onOpen(shop)}
            />
          ))}
        </List>
        <p className="px-1 text-xs text-faint">
          A list's total counts each thing at the newest price anybody paid there, for however much it was then. Nobody's
          name is on a price.
        </p>
      </div>
    </Sheet>
  );
}

/** Every price paid at one shop, A to Z, with the list priced there on top. */
export function StorePricesSheet({
  shop,
  place,
  distance,
  from,
  onClose,
}: {
  shop: StorePrices;
  /** Where it is, when it was opened from the map. */
  place: StorePlace | null;
  distance: string | null;
  from: { latitude: number; longitude: number } | null;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const typed = query.trim().toLowerCase();
  const shown = typed ? shop.prices.filter((p) => p.ingredientName.toLowerCase().includes(typed)) : shop.prices;
  const whereabouts = [place?.address, distance].filter(Boolean).join(' · ');
  return (
    <Sheet title={shop.name} subtitle={whereabouts || undefined} onClose={onClose} tall={shop.prices.length > 8}>
      <div className="space-y-3">
        <div className="card px-3.5 py-3">
          <p className="text-[0.9375rem] font-semibold">{StoreWords.list(shop)}</p>
          <p className="text-[0.8125rem] text-muted">{StoreWords.priced(shop)}</p>
        </div>
        {shop.prices.length > 8 && (
          <SearchField
            aria-label={`Search ${shop.prices.length} prices`}
            placeholder={`Search ${shop.prices.length} prices`}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        )}
        {shown.length === 0 ? (
          <p className="py-5 text-center text-sm text-muted">Nothing here matches that.</p>
        ) : (
          <List label={`Prices at ${shop.name}`}>
            {shown.map((price) => (
              <Row
                key={price.ingredientId}
                title={titled(price.ingredientName)}
                subtitle={StoreWords.detail(price, shop.households > 1)}
                end={
                  <span className="flex shrink-0 items-center gap-1.5">
                    {price.onSale && <Pill tone="herb">Sale</Pill>}
                    <span className="text-[0.9375rem] font-semibold tabular-nums">{moneyText(price.price)}</span>
                  </span>
                }
              />
            ))}
          </List>
        )}
        {place && <DirectionsLink place={place} from={from} size="md" className="w-full" />}
      </div>
    </Sheet>
  );
}

/** The places the household hid from its map, each with Show to put it back. */
export function HiddenPlacesSheet({
  hidden,
  onShow,
  onClose,
}: {
  hidden: HiddenPlace[];
  onShow: (place: HiddenPlace) => void;
  onClose: () => void;
}) {
  const [shownAgain, setShownAgain] = useState<Set<string>>(() => new Set());
  const left = hidden.filter((h) => !shownAgain.has(h.id));
  return (
    <Sheet title="Hidden places" subtitle="Off the map for everyone in your household" onClose={onClose}>
      <div className="space-y-3">
        {left.length === 0 ? (
          <p className="py-5 text-center text-sm text-muted">Nothing hidden now.</p>
        ) : (
          <List label="Hidden places" inset={68}>
            {left.map((place) => (
              <Row
                key={place.id}
                lead={<Tile icon="eyeOff" tone="sky" size={40} />}
                title={place.name}
                subtitle={place.address ?? undefined}
                wrap
                end={
                  <Button
                    variant="secondary"
                    size="sm"
                    aria-label={`Show ${place.name} on the map again`}
                    onClick={() => {
                      setShownAgain((s) => new Set(s).add(place.id));
                      onShow(place);
                    }}
                  >
                    Show
                  </Button>
                }
              />
            ))}
          </List>
        )}
        <p className="px-1 text-xs text-faint">
          Hide a place from its card on the map (Not a store) when the map has it down as a grocery store and it isn't one.
        </p>
      </div>
    </Sheet>
  );
}

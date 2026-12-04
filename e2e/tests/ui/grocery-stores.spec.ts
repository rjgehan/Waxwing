import { expect, test, type Page } from '@playwright/test';
import { call, newHousehold, unique } from '../../lib/api';
import { sheet, signIn } from '../../lib/ui';

/**
 * Explore → Grocery stores on the web: OpenStreetMap's grocers on a Leaflet map, a chain anybody
 * has prices from pinned by what the list comes to there ("≈ $42"), and Not a store hiding a place
 * for the household through the same server API the iPhone uses.
 *
 * Nothing here goes to the internet: the map's tiles and the Overpass search are answered by the
 * test (`page.route`), with stores placed around where the browser says it is.
 */

/** Hoboken, where the browser says it is. */
const HERE = { latitude: 40.744, longitude: -74.0324 };

test.use({ geolocation: HERE, permissions: ['geolocation'] });

/** A transparent 1×1 PNG, for every map tile. */
const TILE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

type Stub = { name: string; lat: number; lon: number; shop?: string; street?: string };

/**
 * Answers the map's tile and store requests; anything else off this machine is refused, so a
 * test can never reach the real servers. Returns how many store searches were asked for.
 */
async function stubTheMap(page: Page, stores: Stub[]) {
  const searches: string[] = [];
  await page.route('https://tile.openstreetmap.org/**', (route) =>
    route.fulfill({ status: 200, contentType: 'image/png', body: TILE }),
  );
  await page.route('https://overpass-api.de/**', async (route) => {
    searches.push(decodeURIComponent((route.request().postData() ?? '').replace(/^data=/, '')));
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        elements: stores.map((s, i) => ({
          type: 'node',
          id: 1000 + i,
          lat: s.lat,
          lon: s.lon,
          tags: { shop: s.shop ?? 'supermarket', name: s.name, ...(s.street ? { 'addr:housenumber': '12', 'addr:street': s.street } : {}) },
        })),
      }),
    });
  });
  return searches;
}

/** A chain only this test has priced: one thing on the list, $42 there. */
async function pricedChain(hh: { id: string; owner: { token: string } }) {
  const chain = unique('Freshfare');
  const token = hh.owner.token;
  const row = await call('POST', `/api/households/${hh.id}/grocery-list/items`, { token, body: { ingredientName: 'saffron threads' } });
  await call('PUT', `/api/households/${hh.id}/grocery-list/items/${row.id}/price`, { token, body: { price: 42, storeName: chain } });
  return chain;
}

const hiddenNow = async (hh: { id: string; owner: { token: string } }) =>
  (await call('GET', `/api/households/${hh.id}/stores/hidden`, { token: hh.owner.token })).map((h: any) => h.name);

test('the map pins a priced chain by its list total, a plain grocer quietly, and Not a store hides one for the household', async ({ page }) => {
  const hh = await newHousehold();
  const chain = await pricedChain(hh);
  const grocer = unique('Hillside Deli');
  const searches = await stubTheMap(page, [
    // OpenStreetMap calls it "<chain> Market"; the receipt called it "<chain>": one shop.
    { name: `${chain} Market`, lat: HERE.latitude + 0.0015, lon: HERE.longitude + 0.001, street: 'River St' },
    { name: grocer, lat: HERE.latitude - 0.0012, lon: HERE.longitude - 0.001, shop: 'deli' },
    // Filed among the grocers, but its name says otherwise: never on the map.
    { name: 'Hoboken Wine & Spirits', lat: HERE.latitude, lon: HERE.longitude + 0.002, shop: 'convenience' },
  ]);

  await signIn(page, hh.owner, hh.id);
  await page.goto('/explore');
  // The door says what the list comes to at the chain.
  const door = page.getByRole('link', { name: 'Grocery stores' });
  await expect(door).toBeVisible();
  await door.click();
  await expect(page).toHaveURL(/\/explore\/stores$/);
  await expect(page.getByRole('heading', { name: 'Grocery stores' })).toBeVisible();

  // The priced chain is a "≈ $42" pin; the deli a plain dot; the wine shop nowhere.
  const pin = page.getByRole('button', { name: `${chain} Market, ≈ $42 for your list` });
  await expect(pin).toBeVisible();
  await expect(pin).toContainText('≈ $42');
  const dot = page.getByRole('button', { name: grocer, exact: true });
  await expect(dot).toHaveCount(1);
  await expect(dot).not.toContainText('$');
  await expect(page.getByRole('button', { name: 'Hoboken Wine & Spirits' })).toHaveCount(0);
  // Searched once, on opening, for the grocers and (the household's own first) the chain by name.
  expect(searches).toHaveLength(1);
  expect(searches[0]).toContain('supermarket|grocery');
  expect(searches[0]).toContain('freshfare');

  // Shops with prices, along the bottom (every chain on the server: other tests' are there too).
  await page.getByRole('button', { name: /^Shops with prices/ }).click();
  await expect(sheet(page).getByRole('button', { name: new RegExp(`^${chain}`) })).toContainText('You shop here');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // The chain's card: where, what the list comes to, and its prices.
  await pin.getByText('≈ $42').click();
  const card = page.getByRole('region', { name: `${chain} Market` });
  await expect(card.getByText('12 River St')).toBeVisible();
  await expect(card.getByText('≈ $42.00 for 1 of 1 thing on your list')).toBeVisible();
  await expect(card.getByRole('link', { name: 'Directions' })).toHaveAttribute('href', /openstreetmap\.org\/directions/);
  await card.getByRole('button', { name: 'Prices here' }).click();
  await expect(sheet(page).getByRole('heading', { name: chain })).toBeVisible();
  await expect(sheet(page).getByText('Saffron threads')).toBeVisible();
  await expect(sheet(page).getByText('$42.00', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await card.getByRole('button', { name: `Close ${chain} Market` }).click();

  // The deli: no prices, and Not a store takes it off the map for the household.
  await dot.click();
  const deliCard = page.getByRole('region', { name: grocer });
  await expect(deliCard.getByText(/No prices from here yet/)).toBeVisible();
  await deliCard.getByRole('button', { name: 'Not a store' }).click();
  await expect(dot).toHaveCount(0);
  await expect(page.getByText(`Hid ${grocer} for your household`)).toBeVisible();
  await expect.poll(() => hiddenNow(hh)).toEqual([grocer]);

  // Undo puts it back, on the server too.
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(dot).toHaveCount(1);
  await expect.poll(() => hiddenNow(hh)).toEqual([]);

  // Hidden again and left: once Undo has gone, "1 place hidden · Show it" brings it back.
  await dot.click();
  await page.getByRole('region', { name: grocer }).getByRole('button', { name: 'Not a store' }).click();
  await expect(dot).toHaveCount(0);
  await expect.poll(() => hiddenNow(hh)).toEqual([grocer]);
  await page.getByRole('button', { name: '1 place hidden · Show it' }).click({ timeout: 12_000 });
  await expect(sheet(page).getByRole('heading', { name: 'Hidden places' })).toBeVisible();
  await sheet(page).getByRole('button', { name: `Show ${grocer} on the map again` }).click();
  await expect(sheet(page).getByText('Nothing hidden now.')).toBeVisible();
  await expect.poll(() => hiddenNow(hh)).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(dot).toHaveCount(1);

  // Moving the map does not search again by itself; Search this area does.
  // Zoomed out to four times the area: far enough that the stores found may not be the ones around.
  // (A click while the last zoom is still animating is dropped, so each is let finish.)
  const zoomOut = page.getByRole('button', { name: 'Zoom out' });
  await zoomOut.click();
  await page.waitForTimeout(500);
  await zoomOut.click();
  await page.waitForTimeout(500);
  const again = page.getByRole('button', { name: 'Search this area' });
  await expect(again).toBeVisible();
  expect(searches).toHaveLength(1);
  await again.click();
  await expect.poll(() => searches.length).toBe(2);
  await expect(again).toHaveCount(0);
});

test('a place hidden on the iPhone is hidden on the web too, by its name and where it stands', async ({ page }) => {
  const hh = await newHousehold();
  const kitchen = unique('Community Kitchen');
  // As the iPhone hides it: Apple's name and coordinates, a few metres from OpenStreetMap's.
  await call('POST', `/api/households/${hh.id}/stores/hidden`, {
    token: hh.owner.token,
    body: { name: kitchen, address: '520 Clinton St', latitude: HERE.latitude + 0.0001, longitude: HERE.longitude },
  });
  const corner = unique('Corner Grocer');
  await stubTheMap(page, [
    { name: kitchen, lat: HERE.latitude, lon: HERE.longitude, shop: 'grocery' },
    { name: corner, lat: HERE.latitude + 0.001, lon: HERE.longitude, shop: 'grocery' },
  ]);

  await signIn(page, hh.owner, hh.id);
  await page.goto('/explore/stores');
  await expect(page.getByRole('button', { name: corner, exact: true })).toHaveCount(1);
  await expect(page.getByRole('button', { name: kitchen, exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '1 place hidden · Show it' }).click();
  await expect(sheet(page).getByText('520 Clinton St')).toBeVisible();
});

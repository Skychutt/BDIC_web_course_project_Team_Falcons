/** Exercise the actual ticket UI and map iframe with synthetic coordinates and no vendor calls. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PACKAGE || "playwright");
const base = process.env.CINEMA_BASE_URL || "http://127.0.0.1:5002";
const site = new URL(base).origin;
const cinema = {
  id: "3903515429419798039", name: "万达影城(CBD万达广场店)", address: "北京市朝阳区建国路93号万达广场B座3楼",
  is_active: true, district_id: "4", brand: "万达影城", coordinate_system: "GCJ02", longitude: 116.47, latitude: 39.91,
};
// These IDs collide if either is coerced to a JavaScript Number.
const other = { ...cinema, id: "3903515429419798038", name: "万达影城(西铁营店)", longitude: 116.35 };
const user = { id: "1", role: "CUSTOMER", display_name: "Taylor" };
const booking = {
  id: "15", cinema_id: cinema.id, cinema_name: cinema.name, screen_name: "Screen 1", screen_type: "STANDARD",
  film_title: "Inception", starts_at: "2020-11-28T17:30:00+08:00", ends_at: "2020-11-28T19:58:00+08:00",
  status: "CONFIRMED", net_ticket_minor: 500, ticket_count: 1,
};
const fixtures = {
  "/auth/csrf": { csrf_token: "test" },
  "/ui/bootstrap": { user, cinemas: [other, cinema], districts: [{ id: "4", name: "Chaoyang" }], films: [], genres: [] },
  "/me/wallet": { balance_minor: 10000 },
  "/ui/bookings": { items: [booking], total: 1, page: 1, page_size: 8 },
  "/bookings/15/ticket": { ...booking, booking_id: booking.id, cinema_address: cinema.address, duration_minutes: 148,
    status: "ENDED", holder_name: user.display_name, seats: [{ row_no: 4, seat_no: 2 }], qr_matrix: [[1]] },
  "/maps/config": { enabled: true },
};

const browser = await chromium.launch({ headless: true, ...(process.env.CINEMA_QA_CHROME ? { channel: "chrome" } : {}) });
try {
  const page = await browser.newPage({ reducedMotion: "reduce" });
  page.setDefaultTimeout(7000);
  await page.route("**/*", route => {
    const { origin, pathname } = new URL(route.request().url());
    if (origin !== site || pathname.startsWith("/_AMapService")) return route.abort();
    if (!pathname.startsWith("/api/")) return route.continue();
    return route.fulfill({ json: { data: fixtures[pathname.slice(4)] } });
  });
  await page.addInitScript(() => {
    window.locates = 0;
    Object.defineProperty(navigator, "geolocation", { value: { getCurrentPosition(done) {
      window.locates++;
      done({ coords: { longitude: 116.39, latitude: 39.9, accuracy: 12 } });
    } } });
    window.searches = [];
    const service = instruction => class {
      search(origin, destination, done) {
        window.searches.push(destination);
        done("complete", { routes: [{ distance: 800, time: 360, steps: [{ path: [origin, destination], instruction }] }] });
      }
    };
    window.AMap = {
      Map: class {
        on(event, callback) { if (event === "complete") callback(); }
        setZoomAndCenter(zoom, center) { window.focused = { zoom, center }; }
        add() {} remove() {} setFitView() {}
      },
      Pixel: class {}, Marker: class { on() {} }, Polyline: class {}, CircleMarker: class {},
      plugin: (_, ready) => ready(),
      convertFrom: (_, system, done) => done("complete", { locations: [{ getLng: () => 116.4, getLat: () => 39.91 }] }),
      Geocoder: class { getAddress(_, done) { done("complete", { regeocode: { addressComponent: { adcode: "110105" } } }); } },
      Walking: service("沿奥林匹克路向西北步行159米向右前方行走"),
      Driving: service("沿建国路向东行驶200米左转"),
    };
  });
  await page.goto(base + "/#/account");
  const href = "#/cinemas?cinema_id=" + cinema.id + "&map=1";
  assert.equal(await page.locator("[data-booking] [data-ticket-map]").getAttribute("href"), href);
  await page.getByRole("button", { name: "View ticket" }).click();
  await page.getByRole("dialog").getByRole("link", { name: "Show cinema location" }).click();
  await page.waitForURL(base + "/" + href);
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  assert.equal(await page.locator(".cinema-card.is-selected").getAttribute("data-cinema"), cinema.id);
  assert.equal(await page.locator('[data-map="destination"] strong').innerText(), "Wanda Cinema (CBD Wanda Plaza)");
  const destination = [cinema.longitude, cinema.latitude];
  const iframe = await page.locator('[data-map="canvas"] iframe').elementHandle();
  const frame = await iframe.contentFrame();
  await frame.waitForFunction(() => window.focused?.zoom > 10);
  assert.deepEqual(await frame.evaluate(() => window.focused.center), destination);
  assert.equal(await page.evaluate(() => window.locates), 0);
  await page.locator('[data-map="locate"]').click();
  const panel = frame.locator("#route-panel");
  for (const lang of ["en", "zh", "en"]) {
    await page.locator(`#site-header [data-lang="${lang}"]`).click();
    await panel.getByText(lang === "zh" ? /步行/ : /Walking/).first().waitFor();
    const branch = await page.locator('[data-map="destination"] strong').textContent();
    assert.equal(branch, lang === "zh" ? cinema.name : "Wanda Cinema (CBD Wanda Plaza)");
    const text = await panel.innerText();
    if (lang === "zh") {
      assert.match(text, /奥林匹克路/);
      assert.match(text, /驾车/);
    } else {
      assert.doesNotMatch(text, /\p{Script=Han}/u);
      assert.match(text, /Driving/);
      assert.match(text, /159.*right/i);
      assert.match(text, /200.*left/i);
    }
  }
  assert.deepEqual(await frame.evaluate(() => window.searches), [destination, destination]);
  assert.equal(await page.evaluate(() => window.locates), 1);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.equal(await frame.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.locator('[data-map="clear"]').click();
  await panel.waitFor({ state: "hidden" });
  assert.deepEqual(await frame.evaluate(() => window.focused.center), destination);
  await page.goBack();
  await page.locator('[data-booking] [data-ticket-map]').click();
  await page.waitForURL(base + "/" + href);
  assert.equal(await page.locator(".cinema-card.is-selected").getAttribute("data-cinema"), cinema.id);
  assert.equal(await page.evaluate(() => window.locates), 1);
  console.log("PASS ticket opens its own cinema, then both routes switch languages without repeating location or route requests");
} finally {
  await browser.close();
}

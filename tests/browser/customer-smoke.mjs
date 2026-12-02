/** Browser-driven checkout, response-loss recovery, rescheduling and discovery.
 * Only operates on the disposable :5002 fixture; API reads verify actual state.
 * Usage: CINEMA_QA_PASSWORD=... node tests/browser/customer-smoke.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require(
  process.env.PLAYWRIGHT_PACKAGE ||
    "playwright",
);
const fixture = JSON.parse(
  await fs.readFile("instance/browser-fixture.json", "utf8"),
);
const base = fixture.base_url;
assert.equal(base, "http://127.0.0.1:5002");
assert.match(fixture.schema, /^cinema_browser_[a-f0-9]+$/);
const password = process.env.CINEMA_QA_PASSWORD;
assert.ok(password);
const out = "docs/browser-customer";
await fs.mkdir(out, { recursive: true });
const report = {
  run_at: new Date().toISOString(),
  base,
  checks: [],
  page_errors: [],
  screenshots: [],
};
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
  viewport: { width: 1440, height: 1050 },
});
const page = await context.newPage();
page.setDefaultTimeout(15000);
page.on("pageerror", (e) => report.page_errors.push(e.message));
async function api(path) {
  const r = await context.request.get(base + "/api" + path);
  const j = await r.json();
  assert.ok(r.ok(), JSON.stringify(j));
  return j.data;
}
async function check(name, fn) {
  await fn();
  report.checks.push({ name, status: "passed" });
  console.log("PASS " + name);
}
async function shot(name) {
  await page
    .locator(".toast")
    .waitFor({ state: "hidden", timeout: 7000 })
    .catch(() => {});
  await page.screenshot({ path: out + "/" + name + ".png", fullPage: true });
  report.screenshots.push(name + ".png");
}
async function noOverflow() {
  const d = await page.evaluate(() => ({
    width: document.documentElement.scrollWidth,
    viewport: innerWidth,
  }));
  assert.ok(d.width <= d.viewport + 1, JSON.stringify(d));
}
try {
  const cinemaId = fixture.ids.cinemas[0];
  const showings = fixture.screenings
    .filter((s) => s.cinema_id === cinemaId)
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at));
  const first = showings[0],
    target = showings[1];
  assert.ok(first && target);
  await check(
    "Browser sign-in and server-provided discovery filters",
    async () => {
      await page.goto(base + "/#/login");
      await page.getByLabel("Email address").fill("customer@cinema.test");
      await page.getByLabel("Password", { exact: true }).fill(password);
      await page.locator("#auth-form button[type=submit]").click();
      await page
        .getByRole("heading", { name: "Find your next screening", exact: true })
        .waitFor();
      const dateInput = page.locator("input[name=date]");
      await page.locator("select[name=party_size]").selectOption("2");
      for (const [index, invalid] of [[1, ""], [0, "9999-12-31"]]) {
        const shortcut = page.locator(".quick-dates [data-date]").nth(index);
        const date = await shortcut.getAttribute("data-date");
        await dateInput.fill(invalid);
        assert.equal(await dateInput.evaluate(input => input.validity.valid), false);
        await shortcut.click();
        await page.locator(`.date-chip.active[data-date="${date}"]`).waitFor();
        assert.equal(new URLSearchParams(page.url().split("?")[1]).get("date"), date);
        assert.equal(await page.locator("select[name=party_size]").inputValue(), "2");
      }
      await page.locator("input[name=date]").fill(first.starts_at.slice(0, 10));
      await page.locator("select[name=cinema_id]").selectOption(cinemaId);
      await page.locator(".search-advanced summary").click();
      await page.locator("select[name=fare_type]").selectOption("student");
      await page.locator("input[name=budget_yuan]").fill("1000");
      await page.locator("select[name=require_contiguous]").selectOption("true");
      await page.getByRole("button", { name: "Find showtimes" }).click();
      const card = page.locator(`.session-button[href^="#/seats/${first.id}?"][href*="fare_type=student"]`);
      assert.match(await card.innerText(), /2 student tickets · .* total before coupons/);
      await noOverflow();
      await shot("discovery-desktop");
    },
  );
  await check("Empty searches can clear optional filters without losing the ticket mix", async () => {
    const probe = await context.newPage();
    try {
      const date = first.starts_at.slice(0, 10);
      const filters = new URLSearchParams({ date, party_size: "2", cinema_id: cinemaId, fare_type: "mixed",
        student_count: "1", budget_minor: "0", budget_scope: "total", require_contiguous: "true", page: "2" });
      const original = base + "/#/discover?" + filters;
      await probe.goto(original);
      await probe.getByRole("link", { name: "Clear other filters and search" }).click();
      const result = probe.locator(`.session-button[href^="#/seats/${first.id}?"]`);
      assert.match(await result.innerText(), /1 standard \+ 1 student/);
      assert.deepEqual(Object.fromEntries(new URLSearchParams(probe.url().split("?")[1])),
        { date, party_size: "2", fare_type: "mixed", student_count: "1" });
      await probe.goBack();
      await probe.getByRole("link", { name: "Clear other filters and search" }).waitFor();
      assert.equal(probe.url(), original);
    } finally { await probe.close(); }
  });
  await check("A stale results page returns to the last valid page without changing filters or Back history", async () => {
    const probe = await context.newPage();
    try {
      const query = new URLSearchParams({ date: first.starts_at.slice(0, 10), cinema_id: cinemaId,
        party_size: "2", fare_type: "student", page_size: "100", page: "2" });
      await probe.goto(base + "/#/reviews");
      await probe.goto(base + "/#/discover?" + query);
      query.set("page", "1");
      await probe.waitForURL(base + "/#/discover?" + query);
      await probe.locator(`.session-button[href^="#/seats/${first.id}?"]`).waitFor();
      await probe.goBack();
      await probe.locator(".review-filters").waitFor();
    } finally { await probe.close(); }
  });
  const map = await api("/screenings/" + first.id + "/seats");
  const seatIds = map.seats
    .filter((s) => s.state === "AVAILABLE" && Number(s.row_no) < 4)
    .slice(0, 2)
    .map((s) => s.id);
  assert.equal(seatIds.length, 2);
  const couponList = "**/api/me/coupons*";
  let couponReads = 0;
  let couponsOffline = true;
  await page.route(couponList, route => {
    couponReads++;
    return couponsOffline ? route.abort("failed") : route.continue();
  });
  await check(
    "Choose actual seats, hold them, preserve deadline on refresh",
    async () => {
      await page
        .locator(`.session-button[href^="#/seats/${first.id}?"]`)
        .click();
      await page.locator(".seat-grid").waitFor();
      assert.equal(couponReads, 0, "Selecting seats does not require the coupon list");
      while (await page.locator("[data-seat][aria-pressed=true]").count())
        await page.locator("[data-seat][aria-pressed=true]").first().click();
      for (const id of seatIds)
        await page.locator(`[data-seat="${id}"]`).click();
      await shot("seat-selection-desktop");
      await page.locator("#create-hold").click();
      await page.locator("#retry-coupons").waitFor();
      couponsOffline = false;
      const reloadedCoupons = page.waitForResponse(r => new URL(r.url()).pathname === "/api/me/coupons" && r.ok());
      await page.locator("#retry-coupons").click();
      await reloadedCoupons;
      couponsOffline = true;
      const holdId = new URLSearchParams(page.url().split("?")[1]).get(
        "hold_id",
      );
      assert.ok(holdId);
      report.hold_id = holdId;
      const before = (await api("/me/holds?page_size=100")).items.find(
        (h) => h.id === holdId,
      );
      await page.reload();
      await page.locator("#retry-coupons").waitFor();
      const after = (await api("/me/holds?page_size=100")).items.find(
        (h) => h.id === holdId,
      );
      assert.equal(after.expires_at, before.expires_at);
      assert.deepEqual(await page.locator("[data-fare]").evaluateAll(xs => xs.map(x => x.value)), ["STUDENT", "STUDENT"]);
      await page.locator("[data-fare]").first().selectOption("STANDARD");
      await page.locator("#quote-form button[type=submit]").click();
      await page.locator("#pay-now").waitFor();
      await shot("checkout-desktop");
    },
  );
  const walletBefore = await api("/me/wallet");
  const entriesBefore = await api("/me/wallet-entries?page_size=100");
  let receipt;
  await check(
    "Result checks are read-only and a lost receipt recovers after reload with one debit",
    async () => {
      let locked = false;
      const paymentKeys = [];
      await page.route("**/api/bookings", async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        paymentKeys.push(route.request().headers()["idempotency-key"]);
        if (paymentKeys.length === 1) {
          locked =
            (await page.locator("[data-fare]").first().isDisabled()) &&
            (await page.locator("#coupon").isDisabled()) &&
            (await page.locator("#change-seats").isDisabled());
          return route.abort("failed");
        }
        const response = await route.fetch();
        const j = await response.json();
        assert.equal(response.status(), 201);
        receipt = j.data;
        await route.abort("failed");
      });
      await page.locator("#pay-now").click();
      await page.getByRole("button", { name: "Check payment result" }).click();
      await page.getByRole("button", { name: "Retry the same payment" }).waitFor();
      assert.equal(paymentKeys.length, 1);
      assert.equal((await api("/me/wallet")).balance_minor, walletBefore.balance_minor);
      await page.getByRole("button", { name: "Retry the same payment" }).click();
      await page
        .getByRole("button", { name: "Check payment result" })
        .waitFor();
      assert.ok(
        locked,
        "All checkout-changing controls must lock during payment",
      );
      const readsBeforeRecovery = couponReads;
      await page.reload();
      await page
        .getByRole("heading", { name: "See you at the cinema." })
        .waitFor();
      assert.equal(couponReads, readsBeforeRecovery, "Lost receipt recovery is independent of coupons");
      await page.unroute(couponList);
      assert.equal(await page.locator(".seat-tag").count(), 2);
      assert.ok(paymentKeys[0]);
      assert.deepEqual(paymentKeys, [paymentKeys[0], paymentKeys[0]]);
      await page.unroute("**/api/bookings");
      const walletAfter = await api("/me/wallet");
      assert.equal(
        walletBefore.balance_minor - walletAfter.balance_minor,
        receipt.amount_due_minor,
      );
      const entries = await api("/me/wallet-entries?page_size=100");
      const newEntries = entries.items.filter(
        (e) => !entriesBefore.items.some((old) => old.id === e.id),
      );
      assert.equal(newEntries.length, 1);
      assert.equal(newEntries[0].entry_type, "PAYMENT");
      assert.equal(newEntries[0].amount_minor, -receipt.amount_due_minor);
      report.booking_id = receipt.booking_id;
      await shot("purchase-success");
    },
  );
  const paidHoldUrl = base + "/#/seats/" + first.id + "?hold_id=" + report.hold_id;
  await check("Reload and reopen a paid hold with its original seat numbers and receipt", async () => {
    const receiptText = await page.locator(".success-ticket").innerText();
    const fresh = await context.newPage();
    const paymentPosts = [];
    const trackPayment = request => {
      if (request.method() === "POST" && new URL(request.url()).pathname === "/api/bookings")
        paymentPosts.push(request.url());
    };
    context.on("request", trackPayment);
    try {
      await page.reload();
      await fresh.goto(paidHoldUrl);
      for (const tab of [page, fresh]) {
        await tab.locator(".success-ticket").waitFor({ timeout: 5000 });
        assert.equal(await tab.locator(".success-ticket").innerText(), receiptText);
        assert.equal(await tab.getByRole("link", { name: "View my tickets" }).getAttribute("href"),
          "#/account?tab=orders&booking=" + receipt.booking_id);
      }
      assert.deepEqual(paymentPosts, []);
    } finally {
      context.off("request", trackPayment);
      await fresh.close();
    }
  });
  await check("Open reschedule checkout closes at the original screening cutoff", async () => {
    const probe = await context.newPage();
    const map = await api(`/screenings/${target.id}/seats`);
    const seats = map.seats.filter(s => s.state === "AVAILABLE").slice(0, 2);
    const start = Date.parse(map.as_of);
    const original = `/api/ui/bookings/${receipt.booking_id}`;
    const query = new URLSearchParams({ source_booking_id: receipt.booking_id, seat_ids: seats.map(s => s.id).join(",") });
    let holdId;
    try {
      await probe.clock.install({ time: new Date(start - 60000) });
      await probe.clock.pauseAt(new Date(start));
      // Move only the displayed original start time close to the cutoff. The target,
      // hold, quote and wallet still use the real isolated server.
      await probe.route("**" + original, async route => {
        const response = await route.fetch();
        const payload = await response.json();
        payload.data.starts_at = new Date(start + 30 * 60000 + 2000).toISOString();
        await route.fulfill({ response, json: payload });
      });
      await probe.route(/\/api\/screenings(?:\?|\/\d+\/seats(?:\?|$))/, async route => {
        const response = await route.fetch();
        const payload = await response.json();
        payload.data.as_of = await probe.evaluate(() => new Date().toISOString());
        await route.fulfill({ response, json: payload });
      });
      const seatsUrl = `${base}/#/seats/${target.id}?${query}`;
      await probe.goto(seatsUrl);
      await probe.locator("#create-hold").click();
      await probe.locator("#quote-form button[type=submit]").click();
      await probe.locator("#pay-now").waitFor();
      holdId = new URLSearchParams(new URL(probe.url()).hash.split("?")[1]).get("hold_id");
      await probe.clock.runFor(2000);
      assert.ok(await probe.locator("#pay-now").isEnabled(), "Exactly 30 minutes remains eligible");
      await probe.clock.runFor(1);
      const originalOrder = probe.getByRole("link", { name: "View original order" });
      await originalOrder.waitFor();
      assert.equal(await probe.locator("#pay-now, #reselect").count(), 0);
      assert.equal(await originalOrder.getAttribute("href"), `#/account?tab=orders&booking=${receipt.booking_id}`);
      for (const url of [seatsUrl, `${base}/#/discover?source_booking_id=${receipt.booking_id}`]) {
        await probe.goto(url);
        await originalOrder.waitFor();
        assert.equal(await probe.locator("#create-hold, .session-button").count(), 0);
      }
      await probe.goto(`${base}/#/seats/${target.id}?seat_ids=${seats[0].id}`);
      await probe.locator("#create-hold").waitFor();
      assert.ok(await probe.locator("#create-hold").isEnabled());
      assert.equal((await api(original.slice(4))).status, "CONFIRMED");
      assert.equal((await api("/me/wallet")).balance_minor, receipt.balance_minor);
    } finally {
      if (holdId) {
        const { csrf_token } = await api("/auth/csrf");
        await context.request.delete(`${base}/api/holds/${holdId}`, { headers: { "X-CSRF-Token": csrf_token } });
      }
      await probe.close();
    }
  });
  await check(
    "Whole-booking reschedule keeps fare mix and replaces old tickets atomically",
    async () => {
      await page.getByRole("link", { name: "View my tickets" }).click();
      await page.locator(`[data-booking="${receipt.booking_id}"]`).waitFor();
      await page
        .locator(`[data-booking="${receipt.booking_id}"]`)
        .getByRole("link", { name: "Reschedule party" })
        .click();
      await page
        .getByRole("heading", { name: "Find your next screening." })
        .waitFor();
      await page
        .locator("input[name=date]")
        .fill(target.starts_at.slice(0, 10));
      await page.getByRole("button", { name: "Find showtimes" }).click();
      const narrowed = new URL(page.url());
      narrowed.hash += "&start_from=00:00&start_to=00:00";
      await page.goto(narrowed.href);
      await page.getByRole("link", { name: "Clear other filters and search" }).click();
      assert.equal(new URLSearchParams(page.url().split("?")[1]).get("source_booking_id"), receipt.booking_id);
      assert.equal(await page.locator(`.session-button[href^="#/seats/${first.id}?"]`).count(), 0);
      const alternative = page.locator(`.session-button[href^="#/seats/${target.id}?"]`);
      const targetMap = await api("/screenings/" + target.id + "/seats");
      const faceTotal = targetMap.fares.find(f => f.fare_type === "STANDARD").price_minor
        + targetMap.fares.find(f => f.fare_type === "STUDENT").price_minor;
      const amount = "¥" + (faceTotal / 100).toFixed(2);
      assert.equal(await alternative.locator(".session-price").innerText(), amount + " total");
      assert.match(await alternative.innerText(), /1 standard \+ 1 student/);
      await alternative.click();
      assert.equal(await page.locator(".summary-total strong").innerText(), amount);
      await page.locator("#create-hold").click();
      await page.locator("#quote-form").waitFor();
      await page.goto(base + "/#/account?tab=holds");
      await page.locator(`[data-resume][href^="#/seats/${target.id}?"]`).click();
      await page.locator("#change-seats").click();
      await page.locator("#party-size").waitFor();
      await page.reload();
      await page.locator("#party-size").waitFor();
      assert.ok(await page.locator("#party-size").isDisabled());
      assert.equal(await page.locator("#party-size").inputValue(), "2");
      for (let i = 0; i < 2; i++)
        await page.locator('[data-seat]:enabled[aria-pressed=false]').first().click();
      await page.locator("#create-hold").click();
      await page.locator("#quote-form").waitFor();
      assert.equal(await page.locator("[data-fare]:disabled").count(), 2);
      assert.deepEqual(
        (
          await page
            .locator("[data-fare]")
            .evaluateAll((xs) => xs.map((x) => x.value))
        ).sort(),
        ["STANDARD", "STUDENT"],
      );
      await page.locator("#quote-form button[type=submit]").click();
      await page.locator("#pay-now").waitFor();
      await shot("reschedule-quote");
      await page.locator("#pay-now").click();
      await page
        .getByRole("heading", { name: "Your booking is changed." })
        .waitFor();
      const href = await page
        .getByRole("link", { name: "View my tickets" })
        .getAttribute("href");
      const newId = new URLSearchParams(href.split("?")[1]).get("booking");
      const original = await api("/ui/bookings/" + receipt.booking_id),
        current = await api("/ui/bookings/" + newId);
      assert.equal(original.status, "RESCHEDULED");
      assert.equal(current.status, "CONFIRMED");
      assert.equal(current.predecessor_id, receipt.booking_id);
      assert.equal(current.tickets.length, 2);
      assert.deepEqual(current.tickets.map((t) => t.fare_type).sort(), [
        "STANDARD",
        "STUDENT",
      ]);
      await page.reload();
      await page.getByRole("heading", { name: "Your booking is changed." }).waitFor();
      assert.equal(await page.locator(".success-ticket .seat-tag").count(), 2);
      await page.goto(paidHoldUrl);
      await page.getByRole("heading", { name: "These tickets are no longer valid" }).waitFor();
      assert.equal(await page.getByRole("link", { name: "View booking and refund" }).getAttribute("href"),
        "#/account?tab=orders&booking=" + receipt.booking_id);
      report.rescheduled_booking_id = newId;
    },
  );
  await check("Customer rating updates the real film aggregate", async () => {
    await page.goto(base + "/#/film/" + fixture.ids.film_id);
    await page.getByRole("link", { name: "Reviews & discussions", exact: true }).click();
    await page.getByRole("radio", { name: "4 stars", exact: true }).check();
    await page.locator("#community-review-form button[type=submit]").click();
    await page
      .getByText("Saved. Your rating is included in the audience score.", { exact: true })
      .waitFor();
    const film = await api("/films/" + fixture.ids.film_id);
    assert.ok(film.rating.count >= 1);
    await shot("film-detail");
  });
  await check(
    "Floating assistant keeps conversation and draft across page navigation",
    async () => {
      await page.goto(base + "/#/assistant");
      await page.locator("#ai-message").waitFor();
      assert.ok(page.url().endsWith("#/discover"));
      assert.match(await page.locator("#ai-mode").innerText(), /offline parser/i);
      await page.locator("#ai-message").fill(`Find two student tickets on ${target.starts_at.slice(0, 10)}, middle seats`);
      const recommendation = page.waitForResponse(res => new URL(res.url()).pathname === "/api/assistant/chat" && res.ok());
      await page.locator("#ai-send").click();
      const card = (await (await recommendation).json()).data.cards[0];
      assert.equal(card.fare_type, "student");
      await page.locator('.ai-widget-results .recommendation').first().waitFor();
      await page.locator('.ai-widget-preferences summary').click();
      assert.match(await page.locator("#ai-conditions").innerText(), /2 people/i);
      const bookingLink = await page.locator('.ai-widget-results a[href*="from=assistant"]').first().getAttribute("href");
      assert.match(bookingLink, /^#\/seats\/\d+\?/);
      assert.equal(new URLSearchParams(bookingLink.split("?")[1]).get("fare_type"), "student");
      assert.equal(new URLSearchParams(bookingLink.split("?")[1]).get("zone"), "MIDDLE");
      await page.locator("#ai-message").fill("Keep this draft");
      await page.locator("#ai-close").click();
      await page.locator('.main-nav a[href="#/cinemas"]').click();
      await page.locator('.ai-launcher').click();
      assert.equal(await page.locator("#ai-message").inputValue(), "Keep this draft");
      assert.ok((await page.locator('.ai-widget-results .recommendation').count()) > 0);
      await page.locator('.ai-widget-results a[href*="from=assistant"]').first().click();
      await page.locator('.seat-grid').waitFor();
      assert.ok((await page.locator('.summary-total strong').innerText()).includes((card.fares.student * 2 / 100).toFixed(2)));
      const selected = page.locator('[data-seat][aria-pressed="true"]');
      for (const id of await selected.evaluateAll(buttons => buttons.map(b => b.dataset.seat))) {
        await page.locator(`[data-seat="${id}"]`).click();
        await page.locator(`[data-seat="${id}"][aria-pressed="false"]`).waitFor();
      }
      await page.locator('#recommend-adjacent').click();
      await selected.first().waitFor();
      const ids = await selected.evaluateAll(buttons => buttons.map(b => b.dataset.seat));
      const map = await api(`/screenings/${card.screening_id}/seats`);
      assert.deepEqual(ids.map(id => map.seats.find(s => s.id === id).zone), ["MIDDLE", "MIDDLE"]);
      assert.equal(await page.locator('#assistant-panel').isVisible(), false);
      await page.locator('.ai-launcher').click();
      assert.equal(await page.locator("#ai-message").inputValue(), "Keep this draft");
      await page.locator("#ai-message").press("Escape");
      assert.equal(await page.locator('#assistant-panel').isVisible(), false);
      await shot("assistant-desktop");
    },
  );
  await check(
    "390 px discovery and seat map remain usable without page overflow",
    async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(
        base + "/#/discover?date=" + target.starts_at.slice(0, 10),
      );
      await page.locator(".session-button").first().waitFor();
      await noOverflow();
      await shot("discovery-mobile");
      await page.goto(base + "/#/seats/" + target.id);
      await page.locator(".seat-grid").waitFor();
      await noOverflow();
      await shot("seat-selection-mobile");
    },
  );
  assert.deepEqual(report.page_errors, []);
  report.status = "passed";
} catch (e) {
  report.status = "failed";
  report.error = e.stack;
  await shot("failure").catch(() => {});
  console.error(e);
  process.exitCode = 1;
} finally {
  await fs.writeFile(out + "/results.json", JSON.stringify(report, null, 2));
  await browser.close();
}

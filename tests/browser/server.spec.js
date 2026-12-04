// A report that reads its rows from a server (record 0021): the web component with server-url on
// pages/element/server.html, under the strict Content-Security-Policy (connect-src 'self'). This spec
// answers the server's rows route; tests/browser-path.test.js runs the same network code against a
// real pivotkit-server. The states, the banner above rows already shown, the line over a slow
// skeleton, and Copy link keeping the parameters.
import { captureClipboard, expect, test, toolbar } from "./fixtures.js";

const ROUTE = "**/pk-test-server/api/v1/sources/records";
const ROWS = { columns: ["Region", "Sales"], types: ["string", "number"], rowCount: 3, data: [["North", "South", "West"], [10, 20, 7]], requestId: "Ab3_xY9-k2Q" };
const json = (status, body) => ({ status, contentType: "application/json", body: JSON.stringify(body) });

// a refused or aborted request is the browser's console line, not the page's
test.use({ ignoreConsole: [/^Failed to load resource/] });

const live = (page) => page.locator("#live");
const state = (page) => live(page).getByTestId("server-state");
const states = (page) => page.evaluate(() => /** @type {any} */ (window).__states.map((s) => s.state));

test("the report reads its rows with the page's token, in the header only, with the parameters allowParams lets through", async ({ page }) => {
    /** @type {import("@playwright/test").Request[]} */
    const sent = [];
    await page.route(ROUTE, (route) => {
        sent.push(route.request());
        return route.fulfill(json(200, ROWS));
    });
    await page.goto("pages/element-server.html?customer=acme&customer=beta&region=north");
    await expect(live(page).getByTestId("pivot-table")).toContainText("North");
    await expect(live(page).getByTestId("pivot-table")).toContainText("37");
    expect(sent).toHaveLength(1);
    const headers = await sent[0].allHeaders();
    expect(headers.authorization).toBe("Bearer pkb.a-test-token");
    expect(sent[0].url()).not.toContain("pkb.");
    expect(headers.cookie).toBeUndefined();
    expect(headers.referer).toBeUndefined();
    expect(sent[0].postDataJSON()).toEqual({ source: "sales", params: { customer: "acme" } });
    expect(await page.evaluate(() => /** @type {any} */ (window).__asked)).toEqual([{ source: "sales", params: { customer: "acme" } }]);
    expect(await states(page)).toEqual(["loading", "ready"]);
    expect(JSON.stringify(await page.evaluate(() => /** @type {any} */ (window).__states))).not.toContain("pkb.");
});

test("a refusal shows a message in place of the report, with the server's code and request for IT support", async ({ page }) => {
    await page.route(ROUTE, (route) => route.fulfill(json(403, { code: "NOT_ALLOWED", requestId: "q3Zr8mT0aXw" })));
    await page.goto("pages/element-server.html");
    await expect(state(page)).toHaveAttribute("data-state", "refused");
    await expect(state(page)).toContainText("No access to this data");
    await expect(state(page)).toContainText("For IT support: NOT_ALLOWED, request q3Zr8mT0aXw");
    await expect(live(page).getByTestId("pivot-table")).toHaveCount(0);
    expect(await states(page)).toEqual(["loading", "refused"]);
});

test("too large names the server's limit in the report's language", async ({ page }) => {
    await page.route(ROUTE, (route) => route.fulfill(json(413, { code: "LIMIT_EXCEEDED", maxRows: 50000, requestId: "q3Zr8mT0aXw" })));
    await page.goto("pages/element-server.html?lang=de");
    await expect(state(page)).toHaveAttribute("data-state", "large");
    await expect(state(page)).toContainText("Zu viele Daten für einen Bericht");
    await expect(state(page)).toContainText("mehr als 50.000 Zeilen");
});

test("a 401 asks getToken() once more; when it gives nothing, the sign-in ended and the page is reloaded", async ({ page }) => {
    let calls = 0;
    await page.route(ROUTE, (route) => (calls++, route.fulfill(json(401, { code: "INVALID_TOKEN", expired: true }))));
    await page.goto("pages/element-server.html?token=none");
    await expect(state(page)).toHaveAttribute("data-state", "expired");
    await expect(state(page)).toContainText("Your sign-in has ended");
    expect(calls).toBe(0);
    await Promise.all([page.waitForEvent("load"), live(page).getByTestId("server-reload").click()]);
});

test("no answer: Try again reads once more and shows the rows", async ({ page }) => {
    let down = true;
    await page.route(ROUTE, (route) => (down ? route.abort("connectionrefused") : route.fulfill(json(200, ROWS))));
    await page.goto("pages/element-server.html");
    await expect(state(page)).toHaveAttribute("data-state", "unreachable");
    await expect(state(page)).toContainText(/For IT support: no answer from 127\.0\.0\.1:\d+/);
    down = false;
    await live(page).getByTestId("server-retry").click();
    await expect(live(page).getByTestId("pivot-table")).toContainText("North");
    await expect(state(page)).toHaveCount(0);
});

/**
 * Answers the rows route from a queue: each entry is an answer, or "hold", a request answered later
 * with `release(answer)`. Returns how many requests came and the release.
 * @param {import("@playwright/test").Page} page
 * @param {Array<object | "hold">} answers
 */
async function answerQueue(page, answers) {
    const asked = { calls: 0, release: (/** @type {object} */ _answer) => {} };
    await page.route(ROUTE, (route) => {
        const answer = answers[asked.calls++];
        if (answer !== "hold") {
            return answer === "down" ? route.abort("connectionrefused") : route.fulfill(answer);
        }
        return new Promise((done) => (asked.release = (a) => done(a === "down" ? route.abort("connectionrefused") : route.fulfill(a))));
    });
    return asked;
}

test("Try again keeps the message: Loading again… takes the button's place and the focus; a failure gives it back to Try again, rows to the table (#1039)", async ({ page }) => {
    const asked = await answerQueue(page, ["down", "hold", "hold"]);
    await page.goto("pages/element-server.html");
    await expect(state(page)).toHaveAttribute("data-state", "unreachable");
    await state(page).getByTestId("server-retry").click();
    // the message stays; the line says it reads again, and has the focus
    const again = state(page).getByTestId("server-retrying");
    await expect(again).toHaveText("Loading again…");
    await expect(again).toHaveAttribute("role", "status");
    await expect(again).toBeFocused();
    await expect(state(page)).toContainText("The report server cannot be reached");
    await expect(state(page).getByTestId("server-retry")).toHaveCount(0);
    // no answer again: the message stays, and the focus goes back to Try again
    asked.release("down");
    await expect(state(page).getByTestId("server-retry")).toBeFocused();
    await expect(again).toHaveCount(0);
    // by the keyboard this time; the rows come: the focus goes to the table's cell that takes the Tab
    await page.keyboard.press("Enter");
    await expect(again).toBeFocused();
    asked.release(json(200, ROWS));
    await expect(live(page).getByTestId("pivot-table")).toContainText("North");
    await expect(state(page)).toHaveCount(0);
    await expect(live(page).locator('[data-testid="pivot-table"] [tabindex="0"]')).toBeFocused();
    expect(await states(page)).toEqual(["loading", "unreachable", "loading", "unreachable", "loading", "ready"]);
});

test("Try again, then the focus moved on while it reads: neither a failure nor the rows take it back (#1039)", async ({ page }) => {
    const asked = await answerQueue(page, ["down", "hold", "hold"]);
    await page.goto("pages/element-server.html");
    await state(page).getByTestId("server-retry").click();
    await expect(state(page).getByTestId("server-retrying")).toBeFocused();
    // the person goes on to the page's own field
    await page.evaluate(() => {
        const field = document.createElement("input");
        field.id = "elsewhere";
        document.body.prepend(field);
        field.focus();
    });
    asked.release("down");
    await expect(state(page).getByTestId("server-retry")).toBeVisible();
    await expect(page.locator("#elsewhere")).toBeFocused();
    await state(page).getByTestId("server-retry").click();
    await page.locator("#elsewhere").focus();
    asked.release(json(200, ROWS));
    await expect(live(page).getByTestId("pivot-table")).toContainText("North");
    await expect(page.locator("#elsewhere")).toBeFocused();
});

test("rows already shown: Try again in the banner keeps the banner and the table while it reads (#1039)", async ({ page }) => {
    const asked = await answerQueue(page, [json(200, ROWS), "down", "hold"]);
    await page.goto("pages/element-server.html");
    await expect(live(page).getByTestId("pivot-table")).toContainText("37");
    await live(page).evaluate((el) => /** @type {any} */ (el).refresh());
    const banner = live(page).getByTestId("server-banner");
    await expect(banner).toHaveAttribute("data-state", "unreachable");
    await banner.getByTestId("server-retry").click();
    await expect(banner.getByTestId("server-retrying")).toBeFocused();
    await expect(live(page).getByTestId("pivot-table")).toContainText("37");
    asked.release(json(200, { ...ROWS, data: [["North", "South", "West"], [11, 20, 7]] }));
    await expect(live(page).getByTestId("pivot-table")).toContainText("38");
    await expect(banner).toHaveCount(0);
    await expect(live(page).locator('[data-testid="pivot-table"] [tabindex="0"]')).toBeFocused();
});

for (const inside of [false, true]) {
    test(`busy: the automatic try keeps the message, and moves the focus only from inside it: ${inside ? "inside" : "outside"} (#1039)`, async ({ page }) => {
        await randomOf(page, 0);
        await page.clock.install();
        const asked = await answerQueue(page, [busy(5), "hold"]);
        await page.goto("pages/element-server.html");
        await expect(state(page)).toHaveAttribute("data-state", "busy");
        if (inside) {
            await state(page).getByTestId("server-retry").focus();
        }
        await page.clock.runFor(5000);
        const again = state(page).getByTestId("server-retrying");
        await expect(again).toBeVisible();
        await expect(state(page)).toContainText("The report server is busy");
        if (inside) {
            await expect(again).toBeFocused();
        } else {
            await expect(again).not.toBeFocused();
            expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
        }
        asked.release(json(200, ROWS));
        await expect(live(page).getByTestId("pivot-table")).toContainText("North");
        const cell = live(page).locator('[data-testid="pivot-table"] [tabindex="0"]');
        if (inside) {
            await expect(cell).toBeFocused();
        } else {
            await expect(cell).not.toBeFocused();
        }
    });
}

test("busy: the retry countdown is hidden while the automatic try or Try again runs (#1153)", async ({ page }) => {
    await randomOf(page, 0);
    await page.clock.install();
    const asked = await answerQueue(page, [busy(5), "hold", busy(5), "hold"]);
    await page.goto("pages/element-server.html");
    await expect(state(page).getByTestId("server-countdown")).toHaveText("Many reports are loading at the moment. Trying again in 5 s.");
    await page.clock.runFor(5000);
    await expect(state(page).getByTestId("server-retrying")).toHaveText("Loading again…");
    await expect(state(page).getByTestId("server-countdown")).toHaveCount(0);
    await expect(state(page).locator(".pk-sr")).toHaveCount(0);
    await expect(state(page)).not.toContainText("Trying again in");
    await expect(state(page)).not.toContainText("Try again in");
    // rows already shown: the banner hides the countdown too when Try again runs during a wait
    asked.release(json(200, ROWS));
    await expect(live(page).getByTestId("pivot-table")).toContainText("North");
    await live(page).evaluate((el) => /** @type {any} */ (el).refresh());
    const banner = live(page).getByTestId("server-banner");
    await expect(banner.getByTestId("server-countdown")).toHaveText(/Trying again in 5 s\.$/);
    await banner.getByTestId("server-retry").click();
    await expect(banner.getByTestId("server-retrying")).toHaveText("Loading again…");
    await expect(banner.getByTestId("server-countdown")).toHaveCount(0);
    await expect(banner.locator(".pk-sr")).toHaveCount(0);
    asked.release(json(200, ROWS));
    await expect(banner).toHaveCount(0);
});

test("rows already shown: a failed refresh() keeps them, and a banner says from when they are", async ({ page }) => {
    let down = false;
    await page.route(ROUTE, (route) => (down ? route.abort("connectionrefused") : route.fulfill(json(200, ROWS))));
    await page.goto("pages/element-server.html");
    await expect(live(page).getByTestId("pivot-table")).toContainText("North");
    down = true;
    await live(page).evaluate((el) => /** @type {any} */ (el).refresh());
    const banner = live(page).getByTestId("server-banner");
    await expect(banner).toHaveAttribute("data-state", "unreachable");
    await expect(banner).toContainText(/still shows the data from \d{1,2}:\d{2}/);
    await expect(live(page).getByTestId("pivot-table")).toContainText("North");
    expect((await page.evaluate(() => /** @type {any} */ (window).__states)).at(-1)).toMatchObject({ state: "unreachable", shown: true });
});

test("a slow load says so over the skeleton after a few seconds", async ({ page }) => {
    /** @type {() => void} */
    let answer = () => {};
    await page.route(ROUTE, (route) => new Promise((done) => (answer = () => done(route.fulfill(json(200, ROWS))))));
    await page.goto("pages/element-server.html");
    await expect(live(page).getByTestId("server-slow")).toBeVisible({ timeout: 6000 });
    await expect(live(page).getByTestId("server-slow")).toContainText("Loading the report…");
    answer();
    await expect(live(page).getByTestId("pivot-table")).toContainText("North");
    await expect(live(page).getByTestId("server-slow")).toHaveCount(0);
});

test("Copy link keeps the parameters the report read and the link's access level, and names the parameters", async ({ page }) => {
    await captureClipboard(page);
    await page.route(ROUTE, (route) => route.fulfill(json(200, ROWS)));
    await page.goto("pages/element-server.html?customer=acme&pk-access=abc.def&other=x");
    await toolbar(live(page), "views");
    await expect(live(page).getByText("The link keeps customer: acme.")).toBeVisible();
    await live(page).getByTestId("copy-link").click();
    await expect(live(page).locator(".pk-toasts")).toContainText("Link copied, with customer: acme");
    const link = new URL(await page.evaluate(() => /** @type {any} */ (window).__copied));
    expect([...link.searchParams]).toEqual([["customer", "acme"], ["pk-access", "abc.def"]]);
});

test("the server's title names a parameter in the share note and the toast, as text; the link keeps the name", async ({ page }) => {
    await captureClipboard(page);
    const title = "Kunde <img src=x onerror=window.pwned=1>";
    await page.route(ROUTE, (route) => route.fulfill(json(200, { ...ROWS, paramTitles: { customer: title } })));
    await page.goto("pages/element-server.html?customer=4711&pk-access=abc.def");
    await toolbar(live(page), "views");
    await expect(live(page).getByText(`The link keeps ${title}: 4711.`)).toBeVisible();
    await live(page).getByTestId("copy-link").click();
    await expect(live(page).locator(".pk-toasts")).toContainText(`Link copied, with ${title}: 4711`);
    const link = new URL(await page.evaluate(() => /** @type {any} */ (window).__copied));
    expect([...link.searchParams]).toEqual([["customer", "4711"], ["pk-access", "abc.def"]]);
    expect(await page.evaluate(() => /** @type {any} */ (window).pwned)).toBeUndefined();
});

test("the link's access level shuts this account out: its own message, without the rows route", async ({ page }) => {
    let calls = 0;
    await page.route(ROUTE, (route) => (calls++, route.fulfill(json(200, ROWS))));
    await page.goto("pages/element-server.html?pk-access=abc.def&token=link");
    await expect(state(page)).toHaveAttribute("data-state", "linkRefused");
    await expect(state(page)).toContainText("This link is not shared with this account");
    await expect(state(page)).toContainText("For IT support: NOT_ALLOWED, request q3Zr8mT0aXw");
    expect(calls).toBe(0);
    expect(await page.evaluate(() => /** @type {any} */ (window).__asked)).toEqual([{ source: "sales", params: {}, access: "abc.def" }]);
});

test("the sign-in ends while rows are shown: a banner to reload the page, the rows stay", async ({ page }) => {
    let refused = false;
    await page.route(ROUTE, (route) => route.fulfill(refused ? json(401, { code: "INVALID_TOKEN", expired: true }) : json(200, ROWS)));
    await page.goto("pages/element-server.html?token=once");
    await expect(live(page).getByTestId("pivot-table")).toContainText("North");
    refused = true;
    await live(page).evaluate((el) => /** @type {any} */ (el).refresh());
    const banner = live(page).getByTestId("server-banner");
    await expect(banner).toHaveAttribute("data-state", "expired");
    await expect(banner).toContainText(/because your sign-in has ended\. The report still shows the data from \d{1,2}:\d{2}/);
    await expect(banner.getByTestId("server-reload")).toBeVisible();
    await expect(live(page).getByTestId("pivot-table")).toContainText("North");
});

test("a link that no longer works, a request that does not fit, and a sign-in step that failed: each says what helps", async ({ page }) => {
    await page.route(ROUTE, (route) => route.fulfill(json(400, { code: "INVALID_INPUT", requestId: "q3Zr8mT0aXw" })));
    await page.goto("pages/element-server.html?pk-access=abc.def&token=invalid");
    await expect(state(page)).toHaveAttribute("data-state", "linkInvalid");
    await expect(state(page)).toContainText("Ask the person who shared it for a new link");
    await page.goto("pages/element-server.html");
    await expect(state(page)).toHaveAttribute("data-state", "unfit");
    await expect(state(page)).toContainText("The link does not fit this report");
    await page.goto("pages/element-server.html?token=fail");
    await expect(state(page)).toHaveAttribute("data-state", "signIn");
    await expect(state(page)).not.toContainText("For IT support");
    await expect(live(page).getByTestId("server-reload")).toBeVisible();
    await page.goto("pages/element-server.html?token=large&lang=de");
    await expect(state(page)).toHaveAttribute("data-state", "signInLarge");
    await expect(state(page)).toContainText("Für den IT-Support: LIMIT_EXCEEDED, Anfrage q3Zr8mT0aXw");
});

/** A busy answer with the server's wait in seconds. */
const busy = (seconds) => ({ ...json(503, { code: "BUSY", requestId: "q3Zr8mT0aXw" }), headers: { "retry-after": String(seconds) } });

/**
 * Makes the page's Math.random give `value`, before the page loads: the automatic try adds a random
 * share to the server's wait (#1040), and a spec that counts the wait needs to know it. Every other
 * use gets the same value too, such as useFormName's ids: fine on these pages of one report.
 */
const randomOf = (page, value) => page.addInitScript((v) => (Math.random = () => v), value);

test("busy: the report counts down the server's wait and reads again on its own, once; Try again allows one more", async ({ page }) => {
    await randomOf(page, 0);
    await page.clock.install();
    const answers = [busy(10), busy(10), busy(10), json(200, ROWS)];
    let calls = 0;
    await page.route(ROUTE, (route) => route.fulfill(answers[calls++]));
    await page.goto("pages/element-server.html");
    await expect(state(page)).toHaveAttribute("data-state", "busy");
    const countdown = state(page).getByTestId("server-countdown");
    await expect(countdown).toHaveText("Many reports are loading at the moment. Trying again in 10 s.");
    // a screen reader hears the wait once, not every second
    await expect(countdown).toHaveAttribute("aria-hidden", "true");
    await expect(state(page).locator(".pk-sr")).toHaveText("Many reports are loading at the moment. The report tries again in 10 seconds.");
    await expect(state(page).getByTestId("server-retry")).toBeVisible();
    await page.clock.runFor(3000);
    await expect(countdown).toHaveText(/Trying again in 7 s\.$/);
    await page.clock.runFor(7000);
    // the second busy answer: no more automatic tries, and the report asks for Try again, with the server's wait (#1041)
    await expect(state(page)).toContainText("Many reports are loading at the moment. Choose “Try again” in 10 seconds.");
    await expect(countdown).toHaveCount(0);
    expect(calls).toBe(2);
    await page.clock.runFor("02:00");
    expect(calls).toBe(2);
    // Try again: one more read, and one more automatic try after it
    await state(page).getByTestId("server-retry").click();
    await expect(countdown).toHaveText(/Trying again in 10 s\.$/);
    expect(calls).toBe(3);
    await page.clock.runFor(10_000);
    await expect(live(page).getByTestId("pivot-table")).toContainText("North");
    expect(calls).toBe(4);
    expect(await states(page)).toEqual(["loading", "busy", "loading", "busy", "loading", "busy", "loading", "ready"]);
});

test("busy: the wait shown, said and kept is the server's plus its random share (#1040)", async ({ page }) => {
    await randomOf(page, 0.5);
    await page.clock.install();
    const answers = [busy(10), json(200, ROWS)];
    let calls = 0;
    await page.route(ROUTE, (route) => route.fulfill(answers[calls++]));
    await page.goto("pages/element-server.html");
    const countdown = state(page).getByTestId("server-countdown");
    await expect(countdown).toHaveText("Many reports are loading at the moment. Trying again in 11 s.");
    await expect(state(page).locator(".pk-sr")).toHaveText("Many reports are loading at the moment. The report tries again in 11 seconds.");
    await page.clock.runFor(10_000);
    await expect(countdown).toHaveText(/Trying again in 1 s\.$/);
    expect(calls).toBe(1);
    await page.clock.runFor(1000);
    await expect(live(page).getByTestId("pivot-table")).toContainText("North");
    expect(calls).toBe(2);
});

test("busy over rows already shown: the banner counts down and the report reads again on its own", async ({ page }) => {
    await randomOf(page, 0);
    await page.clock.install();
    const answers = [json(200, ROWS), busy(5), json(200, { ...ROWS, data: [["North", "South", "West"], [11, 20, 7]] })];
    let calls = 0;
    await page.route(ROUTE, (route) => route.fulfill(answers[calls++]));
    await page.goto("pages/element-server.html");
    await expect(live(page).getByTestId("pivot-table")).toContainText("37");
    await live(page).evaluate((el) => /** @type {any} */ (el).refresh());
    const banner = live(page).getByTestId("server-banner");
    await expect(banner).toHaveAttribute("data-state", "busy");
    await expect(banner.getByTestId("server-countdown")).toHaveText(/Trying again in 5 s\.$/);
    await expect(live(page).getByTestId("pivot-table")).toContainText("37");
    await page.clock.runFor(5000);
    await expect(live(page).getByTestId("pivot-table")).toContainText("38");
    await expect(banner).toHaveCount(0);
});

test("busy for one second: one second, not 1 seconds, shown, said and after the report stopped trying on its own (#1041)", async ({ page }) => {
    await randomOf(page, 0);
    await page.clock.install();
    let calls = 0;
    await page.route(ROUTE, (route) => (calls++, route.fulfill(busy(1))));
    await page.goto("pages/element-server.html");
    await expect(state(page).getByTestId("server-countdown")).toHaveText("Many reports are loading at the moment. Trying again in 1 s.");
    await expect(state(page).locator(".pk-sr")).toHaveText("Many reports are loading at the moment. The report tries again in 1 second.");
    await page.clock.runFor(1000);
    await expect(state(page)).toContainText("Many reports are loading at the moment. Choose “Try again” in 1 second. If it keeps happening, tell your IT support.");
    await page.clock.runFor("01:00");
    expect(calls).toBe(2);
});

test("busy over rows already shown, again after the automatic try and with no wait given: the banner asks for Try again, in German (#1041)", async ({ page }) => {
    await randomOf(page, 0);
    await page.clock.install();
    const answers = [json(200, ROWS), busy(5), json(503, { code: "BUSY" })];
    let calls = 0;
    await page.route(ROUTE, (route) => route.fulfill(answers[calls++]));
    await page.goto("pages/element-server.html?lang=de");
    await expect(live(page).getByTestId("pivot-table")).toContainText("37");
    await live(page).evaluate((el) => /** @type {any} */ (el).refresh());
    const banner = live(page).getByTestId("server-banner");
    await expect(banner.getByTestId("server-countdown")).toHaveText(/Neuer Versuch in 5 s\.$/);
    await page.clock.runFor(5000);
    await expect(banner).toContainText("Gerade laden viele Berichte. In einem Moment „Erneut versuchen“ wählen.");
    await expect(banner.getByTestId("server-countdown")).toHaveCount(0);
    await expect(live(page).getByTestId("pivot-table")).toContainText("37");
    expect(calls).toBe(3);
});

test("busy with a wait over a minute, or none given: no automatic try, the wait as the server said it, in German too", async ({ page }) => {
    await page.clock.install();
    let calls = 0;
    await page.route(ROUTE, (route) => (calls++, route.fulfill(busy(120))));
    await page.goto("pages/element-server.html?lang=de");
    await expect(state(page)).toHaveAttribute("data-state", "busy");
    await expect(state(page)).toContainText("In 120 Sekunden erneut versuchen");
    // it never tried on its own, so it does not ask for the button as after a stop
    await expect(state(page)).not.toContainText("„Erneut versuchen“ wählen");
    await page.clock.runFor("05:00");
    expect(calls).toBe(1);
    await page.unroute(ROUTE);
    await page.route(ROUTE, (route) => (calls++, route.fulfill(json(503, { code: "BUSY" }))));
    await state(page).getByTestId("server-retry").click();
    await expect(state(page)).toContainText("In einem Moment erneut versuchen");
    await page.clock.runFor("05:00");
    expect(calls).toBe(2);
});

test("Try again while the report waits for its automatic try reads once, and the wait is gone", async ({ page }) => {
    await page.clock.install();
    let calls = 0;
    await page.route(ROUTE, (route) => (calls++, route.fulfill(calls === 1 ? busy(10) : json(200, ROWS))));
    await page.goto("pages/element-server.html");
    await expect(state(page).getByTestId("server-countdown")).toBeVisible();
    await state(page).getByTestId("server-retry").click();
    await expect(live(page).getByTestId("pivot-table")).toContainText("North");
    await page.clock.runFor(20_000);
    expect(calls).toBe(2);
});

test.describe("the server's code does not load", () => {
    // one pattern: test.use reads an array of two as a value and its options
    test.use({ ignoreConsole: [/^Failed to load resource|the server's code did not load|Loading failed for the module/] });

    test("the report says so in place of the rows, and Try again loads it and reads them", async ({ page }) => {
        let blocked = true;
        await page.route("**/chunks/server-module-*.js", (route) => (blocked ? route.abort("connectionrefused") : route.continue()));
        await page.route(ROUTE, (route) => route.fulfill(json(200, ROWS)));
        await page.goto("pages/element-server.html");
        await expect(state(page)).toHaveAttribute("data-state", "unreachable");
        await expect(state(page)).toContainText("This menu could not be loaded.");
        expect(await states(page)).toEqual(["loading", "unreachable"]);
        blocked = false;
        await state(page).getByRole("button", { name: "Try again" }).click();
        await expect(live(page).getByTestId("pivot-table")).toContainText("North");
        await expect(state(page)).toHaveCount(0);
        expect(await states(page)).toEqual(["loading", "unreachable", "loading", "ready"]);
    });
});

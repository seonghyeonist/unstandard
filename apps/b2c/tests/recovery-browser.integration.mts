import assert from "node:assert/strict";
import {once} from "node:events";
import {createServer} from "node:http";
import {test} from "node:test";
import {chromium, expect} from "@playwright/test";
import {serveCheckout} from "../server/checkout.mts";
import {servePersonalCard} from "../server/personal-card-page.mts";

test("360px purchase recovery keeps the language and replaces a rejected link without replay",
  {skip: !process.env.B2C_BROWSER}, async t => {
    const server = createServer((req, res) => {
      const path = new URL(req.url!, "http://localhost").pathname;
      if (!serveCheckout(req, res, path) && !servePersonalCard(req, res, path)) res.writeHead(404).end();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    const origin = "http://127.0.0.1:" + addr.port;
    const browser = await chromium.launch({executablePath: process.env.B2C_BROWSER});
    t.after(() => browser.close());
    const page = await browser.newPage({viewport:{width:360, height:800}});
    const writes: string[] = [];
    let claimStatus = 404;
    await page.route("**/api/b2c/recovery/*", route => {
      const path = new URL(route.request().url()).pathname.split("/").pop()!;
      writes.push(path);
      return route.fulfill({status: path === "claim" ? claimStatus : 202, json:{}});
    });
    for (const lang of ["ko", "en"]) {
      claimStatus = lang === "ko" ? 404 : 422;
      for (const entry of ["checkout", "card"]) {
        await page.goto(origin + "/" + entry + "?lang=" + lang);
        await page.locator('a[href^="/recover"]').click();
        await expect(page.locator("html")).toHaveAttribute("lang", lang, {timeout:1500});
      }
      if (lang === "en") await page.goto("about:blank");
      await page.goto(origin + "/recover?lang=" + lang + "#token=" + "a".repeat(43));
      await expect.poll(() => new URL(page.url()).hash).toBe("");
      await page.locator("form button").click();
      const input = page.locator('input[type="email"]');
      await expect(input).toBeVisible({timeout:1500});
      await input.fill("synthetic@example.test");
      await page.locator("form button").click();
      await expect(page.getByRole("status")).toContainText(lang === "ko" ? "복구 가능한 주문" : "If the purchase is eligible");
      assert.deepEqual(writes.splice(0), ["claim", "request"]);
      claimStatus = 503;
      await page.goto(origin + "/recover?lang=" + lang + "#token=" + "b".repeat(43));
      await expect.poll(() => new URL(page.url()).hash).toBe("");
      await page.locator("form button").click();
      await expect(page.getByRole("status")).toContainText(lang === "ko" ? "복구할 수 없어요" : "Recovery unavailable");
      await expect(input).toBeHidden();
      claimStatus = 200;
      await page.locator("form button").click();
      await page.waitForURL(origin + "/card?lang=" + lang, {timeout:5000});
      assert.deepEqual(writes.splice(0), ["claim", "claim"]);
    }
  });

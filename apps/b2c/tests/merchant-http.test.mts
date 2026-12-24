import test from "node:test";
import assert from "node:assert/strict";
import {createAppHandler} from "../server/http.mts";
import type {Repository} from "../server/repository.mts";
import {merchantReviewKey} from "../server/merchant-review.mts";

const key = "c".repeat(64);
const authorization = "Basic " + Buffer.from("b2c:" + key).toString("base64");

test("only explicit paused sandbox review with a valid access key is accepted", () => {
  const env = {B2C_MERCHANT_REVIEW: "closed", B2C_SANDBOX_ACCESS_KEY: key};
  assert.equal(merchantReviewKey({}, "sandbox", false), undefined);
  assert.equal(merchantReviewKey(env, "sandbox", false), key);
  assert.throws(() => merchantReviewKey(env, "live", false));
  assert.throws(() => merchantReviewKey(env, "sandbox", true));
  assert.throws(() => merchantReviewKey({...env, B2C_MERCHANT_REVIEW: "yes"}, "sandbox", false));
  assert.throws(() => merchantReviewKey({...env, B2C_SANDBOX_ACCESS_KEY: ""}, "sandbox", false));
});

test("review excludes direct enrollment and retains payment claim, recovery and signature handlers", async () => {
  const routes: string[] = [];
  const handler = (reviewKey?: string) => createAppHandler({} as Repository, "https://fixture.example.test", {
    live: false, checkoutPaused: true, reviewKey,
    payment: async (_req, res, path) => {
      if (path === "/merchant-review") return false;
      routes.push(path);
      res.writeHead(418, {});
      res.end();
      return true;
    },
  });
  const review = handler(key);
  async function call(url: string, method = "POST", authorized = true, app = review) {
    let code = 0;
    let body = "";
    await app({method, url, socket: {}, headers: {origin: "https://fixture.example.test",
      authorization: authorized ? authorization : undefined},
    iterator() { throw new Error("unexpected body read"); }},
    {headersSent: false, setHeader() {}, writeHead(status) {code = status;}, end(value) {body = String(value ?? "");}});
    return {code, body};
  }
  assert.equal((await call("/merchant-review", "GET", false)).code, 401);
  assert.equal((await call("/merchant-review", "GET", true, handler())).code, 404);
  for (const path of ["/merchant-review", "/", "/api/b2c/landing"]) {
    const result = await call(path + "?lang=ko", "GET");
    assert.equal(result.code, 200);
    assert.match(result.body, /판매 중지/);
    assert.deepEqual(await call(path, "HEAD"), {code: 200, body: ""});
  }
  for (const path of ["/api/b2c/orders", "/api/b2c/me/invite", "/api/b2c/invites/claim", "/invite", "/api/b2c/invite"]) {
    const result = await call(path + "?adult=true&consent=true", path.endsWith("/invite") && path !== "/api/b2c/me/invite" ? "GET" : "POST");
    assert.equal(result.code, 403);
    assert.deepEqual(JSON.parse(result.body), {error: "enrollment_closed"});
  }
  assert.deepEqual(routes, []);
  const kept = ["/api/b2c/orders/claim", "/api/b2c/recovery/claim", "/api/b2c/webhooks/polar"];
  for (const path of kept) assert.equal((await call(path, "POST", !path.endsWith("/polar"))).code, 418);
  assert.deepEqual(routes, kept);
});

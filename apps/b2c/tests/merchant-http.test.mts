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

test("unapproved live runtime closes new entry and keeps existing rights", async () => {
  const routes: string[] = [];
  const app = createAppHandler({} as Repository, "https://fixture.example.test", {
    live: true, checkoutPaused: false,
    payment: async (_req, res, path) => {
      routes.push(path); res.writeHead(418, {}); res.end(); return true;
    },
  });
  async function call(url: string, method = "POST") {
    let code = 0, body = "";
    await app({method, url, socket: {}, headers: {origin: "https://fixture.example.test"},
      iterator() {throw Error("unexpected body read");}},
      {headersSent: false, setHeader() {}, writeHead(status) {code = status;},
        end(value) {body = String(value ?? "");}});
    return {code, body};
  }
  for (const path of ["/", "/api/b2c/landing", "/index.html", "/api/b2c/orders",
    "/api/b2c/me/invite", "/api/b2c/invites/claim", "/invite", "/api/b2c/invite",
    "/api/b2c/invite-script"]) {
    for (const method of ["GET", "POST"]) {
      const result = await call(path + "?adult=true&country=KR", method);
      assert.equal(result.code, 403);
      assert.deepEqual(JSON.parse(result.body), {error: "enrollment_closed"});
    }
  }
  assert.deepEqual(routes, []);
  const checkout = await call("/checkout", "GET");
  assert.equal(checkout.code, 200);
  assert.match(checkout.body, /<button id="buy" data-live="true" disabled>/);
  for (const path of ["/api/b2c/orders/claim", "/api/b2c/recovery/claim", "/api/b2c/webhooks/polar"]) {
    assert.equal((await call(path)).code, 418);
  }
  assert.deepEqual(routes, ["/api/b2c/orders/claim", "/api/b2c/recovery/claim", "/api/b2c/webhooks/polar"]);
  assert.equal((await call("/recover", "GET")).code, 200);
  assert.equal((await call("/help", "GET")).code, 200);
});

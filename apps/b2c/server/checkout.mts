import type { HttpRequest, HttpResponse } from "./request.mts";

const scriptPath = "/api/b2c/checkout-script";
const checkoutScript = String.raw`
const status = document.querySelector("[role=status]");
const button = document.querySelector("#buy");
const korean = new URLSearchParams(location.search).get("lang") === "ko";
document.documentElement.lang = korean ? "ko" : "en";
const words = (en, ko) => korean ? ko : en;
const support = document.querySelector("#support");
support.href = "/help?lang=" + document.documentElement.lang;
support.textContent = words("Missing email, refund or deletion help", "이메일 미수신 · 환불 · 삭제 문의");
const say = (en, ko) => { status.textContent = words(en, ko); };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function post(path, value, idempotencyKey) {
  const headers = {"Content-Type": "application/json"};
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  const response = await fetch("/api/b2c/" + path, {
    method: "POST", headers, body: JSON.stringify(value),
  });
  return [response.status, await response.json()];
}
if (button) {
  document.querySelector("a[href='/recover']").href = "/recover?lang=" + document.documentElement.lang;
  const attempt = JSON.parse(sessionStorage.getItem("b2c-checkout") || "null") ||
    {key: crypto.randomUUID(), locale: korean ? "ko" : "en"};
  button.textContent = button.disabled ? words("New purchases paused", "신규 구매 일시 중단") : button.dataset.live === "true" ? words("Open checkout", "결제창 열기")
    : words("Open Sandbox checkout", "샌드박스 결제창 열기");
  let checking = false;
  async function claim() {
    if (checking || !attempt.orderId) return;
    checking = true;
    say("Checking payment with the server…", "서버에서 결제를 확인하고 있어요…");
    try {
      for (let i = 0; i < 30; i++) {
        const [code] = await post("orders/claim", {orderId: attempt.orderId});
        if (code === 200) {
          sessionStorage.removeItem("b2c-checkout");
          location.assign("/card?lang=" + (korean ? "ko" : "en"));
          return;
        }
        if (code !== 202 && code !== 503) break;
        await sleep(2000);
      }
    } catch {}
    checking = false;
    say("Payment is still being checked. Use Check payment or your receipt email to recover access.", "결제를 확인 중이에요. 다시 확인하거나 결제 이메일로 접근을 복구할 수 있어요.");
  }
  const check = document.querySelector("#check");
  check.textContent = words("Check payment", "결제 확인");
  check.onclick = claim;
  check.hidden = !attempt.orderId;
  if (new URLSearchParams(location.search).get("return") === "1" && attempt.orderId) void claim();
  button.onclick = async () => {
    button.disabled = true;
    try {
      const [ready] = await post("purchase-proof", {});
      if (ready !== 200) throw new Error();
      sessionStorage.setItem("b2c-checkout", JSON.stringify(attempt));
      const [code, order] = await post("orders", {sku: "recontact-v4", locale: attempt.locale}, attempt.key);
      if (code === 202) {
        say("The server is preparing the same checkout. Try again shortly.", "같은 결제창을 준비하고 있어요. 잠시 후 다시 시도해 주세요.");
        return;
      }
      if (code !== 200 && code !== 201) throw new Error();
      attempt.orderId = order.orderId;
      sessionStorage.setItem("b2c-checkout", JSON.stringify(attempt));
      check.hidden = false;
      if (order.checkoutUrl) location.assign(order.checkoutUrl);
      else void claim();
    } catch {
      say("Checkout unavailable. Check your payment or try again with the same browser.", "결제창을 열 수 없어요. 결제를 확인하거나 같은 브라우저에서 다시 시도해 주세요.");
    } finally { button.disabled = false; }
  };
} else {
  const form = document.querySelector("form");
  const submit = form.querySelector("button");
  let token, pending = false, linkVersion = 0;
  document.querySelector("h1").textContent = words("Recover access", "구매 접근 복구");
  function showForm(value) {
    token = value;
    form.querySelector("label").hidden = Boolean(token);
    form.querySelector("input").required = !token;
    submit.textContent = token ? words("Recover", "복구하기") : words("Send recovery link", "복구 링크 받기");
  }
  function readLink() {
    linkVersion++;
    const value = new URLSearchParams(location.hash.slice(1)).get("token");
    history.replaceState(null, "", location.pathname + location.search);
    status.textContent = "";
    form.reset();
    showForm(value);
  }
  readLink();
  window.addEventListener("hashchange", readLink);
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (pending) return;
    pending = submit.disabled = true;
    const version = linkVersion;
    let navigating = false;
    try {
      if (token) {
        const [code] = await post("recovery/claim", {token});
        if (version !== linkVersion) return;
        if (code === 404 || code === 422) {
          showForm(null);
          say("This link is unavailable. Enter your email for a new link.", "사용할 수 없는 링크예요. 이메일을 입력해 새 링크를 요청해 주세요.");
          form.querySelector("input").focus();
          return;
        }
        if (code !== 200) throw new Error();
        location.assign("/card?lang=" + (korean ? "ko" : "en"));
        navigating = true;
      } else {
        const [code] = await post("recovery/request", {email: form.email.value});
        if (version !== linkVersion) return;
        if (code !== 202) throw new Error();
        say("If the purchase is eligible, your request will be processed. Only use a link you requested. It expires 15 minutes after issue.", "복구 가능한 주문이라면 요청을 처리해요. 직접 요청한 링크만 발급 후 15분 안에 사용하세요.");
      }
    } catch {
      if (version === linkVersion) say("Recovery unavailable. Contact support.", "복구할 수 없어요. 지원 창구로 문의해 주세요.");
    } finally {
      if (!navigating) pending = submit.disabled = false;
    }
  };
}
`;

export function serveCheckout(req: HttpRequest, res: HttpResponse, path: string, live = false, paused = live) {
  const script = path === scriptPath;
  const checkout = path === "/checkout";
  if ((!script && !checkout && path !== "/recover") || !["GET", "HEAD"].includes(req.method ?? "")) return false;
  const html = checkout
    ? `<main><h1>UNSTANDARD${live ? "" : " Sandbox"} · USD $8.99</h1><p>One payment before tax · 14 days · Personal card even without a reply · Invite one person free<br>세전 단건 결제 · 14일 · 상대가 응답하지 않아도 개인 카드 제공 · 1명 무료 초대</p><button id="buy" data-live="${live}" ${paused ? "disabled" : ""}>${live ? "Open checkout" : "Open Sandbox checkout"}</button> <button id="check" hidden>Check payment</button><p role="status"></p><a href="/recover">Recover access / 구매 복구</a></main>`
    : '<main><h1>Recover access</h1><form><label>Email <input name="email" type="email" maxlength="254"></label><button>Continue</button></form><p role="status"></p></main>';
  const csp = "default-src 'none'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
  res.writeHead(200, {
    "Content-Type": script ? "text/javascript; charset=utf-8" : "text/html; charset=utf-8",
    "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "Content-Security-Policy": csp,
    "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex",
  });
  res.end(req.method === "HEAD" ? undefined : script ? checkoutScript :
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>UNSTANDARD</title><script defer src="${scriptPath}"></script>${html}<p><a id="support" href="/help">Help / 문의</a></p></html>`);
  return true;
}

import type { HttpRequest, HttpResponse } from "./request.mts";

const script = String.raw`
const get = (id) => document.getElementById(id);
const form = get("card-input");
const status = get("card-status");
const lang = get("card-language");
const params = new URLSearchParams(location.search);
lang.value = params.get("lang") === "ko" ? "ko" : "en";
form.elements.timeZone.value = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const t = (en, ko) => lang.value === "ko" ? ko : en;
const say = (en, ko) => { status.textContent = t(en, ko); };
let current;
let timer;
let waitingSince;
let writing = false;

function translate() {
  document.documentElement.lang = lang.value;
  get("help-link").href = "/help?lang=" + lang.value;
  get("recover-link").href = "/recover?lang=" + lang.value;
  document.querySelectorAll("[data-en]").forEach((node) => {
    node.textContent = lang.value === "ko" ? node.dataset.ko : node.dataset.en;
  });
}

function display(payload, sharedClosed) {
  get("card-result").hidden = false;
  get("card-tone").value = payload.tone;
  for (const field of ["observation", "request", "concession"]) get(field).textContent = payload[field];
  get("deadline").textContent = new Intl.DateTimeFormat(payload.locale, {
    dateStyle: "medium", timeStyle: "short", timeZone: payload.timeZone,
  }).format(new Date(payload.deadline)) + " (" + payload.timeZone + ")";
  get("waited").textContent = payload.waitedMinutes === null ? "—" :
    new Intl.NumberFormat(payload.locale).format(payload.waitedMinutes);
  get("card-message").textContent = payload.wording[payload.tone];
  get("card-copy").hidden = payload.stopContact;
  get("card-invite").hidden = payload.stopContact || sharedClosed;
  get("pair-link").hidden = payload.stopContact || sharedClosed;
  get("pair-link").href = "/pair?lang=" + payload.locale;
  get("card-tone").onchange = (event) => { get("card-message").textContent = payload.wording[event.target.value]; };
  get("card-guidance").replaceChildren(...payload.guidance.map((line) => {
    const item = document.createElement("li");
    item.textContent = line;
    return item;
  }));
}

async function refresh() {
  clearTimeout(timer);
  form.hidden = true;
  get("card-result").hidden = true;
  get("invite-link").value = "";
  get("invite-link").hidden = true;
  try {
    const res = await fetch("/api/b2c/me/card", {cache: "no-store"});
    if (res.status >= 500 && waitingSince !== undefined) throw new Error("temporary");
    current = await res.json();
    if (res.status !== 202 || current.state !== "pending") waitingSince = undefined;
    if (res.status === 200 && current.payload?.templateVersion === 1) {
      lang.value = current.payload.locale;
      translate();
      display(current.payload, current.sharedClosed === true);
      say("Your card is ready.", "카드가 준비됐어요.");
    } else if (res.status === 202 && current.state === "input_required") {
      form.hidden = false;
      say("Your answers are private.", "입력한 내용은 나만 볼 수 있어요.");
    } else if (res.status === 202 && current.state === "pending") {
      waitingSince ??= Date.now();
      const delayed = Date.now() - waitingSince >= 15_000;
      if (delayed) {
        say("This is taking a little longer. We’ll keep checking automatically.", "카드 생성에 시간이 조금 더 걸리고 있어요. 자동으로 계속 확인할게요.");
      } else {
        say("Preparing your card…", "카드를 준비하고 있어요…");
      }
      timer = setTimeout(refresh, delayed ? 5000 : 2500);
    } else if (res.status === 410) {
      say("This purchase is no longer active.", "이 구매의 이용 기간이 끝났거나 접근이 철회됐어요.");
    } else if (res.status === 401) {
      say("Open this page from your purchase browser or recover access.", "구매한 브라우저에서 열거나 구매 접근을 복구해 주세요.");
    } else if (current.state === "failed") {
      say("Your card could not be prepared. Keep your receipt for support.", "카드를 생성하지 못했어요. 지원 문의를 위해 영수증을 보관해 주세요.");
    } else {
      say("Could not load the card. Try again.", "카드를 불러오지 못했어요. 다시 확인해 주세요.");
    }
  } catch {
    if (waitingSince !== undefined) {
      say("Connection interrupted. We’ll check again automatically.", "연결이 끊겼어요. 잠시 후 자동으로 다시 확인할게요.");
      timer = setTimeout(refresh, 5000);
    } else {
      say("Could not connect. Try again.", "연결하지 못했어요. 다시 확인해 주세요.");
    }
  }
}

form.onsubmit = async (event) => {
  event.preventDefault();
  if (writing) return;
  writing = true;
  const submit = form.querySelector("button");
  submit.disabled = true;
  const data = new FormData(form);
  const input = Object.fromEntries(data);
  input.waitHours = Number(input.waitHours);
  if (input.waitedMinutes === "") delete input.waitedMinutes;
  else input.waitedMinutes = Number(input.waitedMinutes);
  input.stopContact = data.has("stopContact");
  input.locale = lang.value;
  try {
    const res = await fetch("/api/b2c/me/card/input", {
      method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(input),
    });
    if ([202, 409].includes(res.status)) {
      form.reset();
      form.elements.timeZone.value = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
      await refresh();
    } else if ([401, 410].includes(res.status)) {
      await refresh();
    } else {
      say("Could not save. Check the form and try again.", "저장하지 못했어요. 입력을 확인하고 다시 시도해 주세요.");
    }
  } catch {
    say("Could not connect. Try again.", "연결하지 못했어요. 다시 시도해 주세요.");
  } finally { writing = false; submit.disabled = false; }
};

get("card-copy").onclick = async () => {
  try {
    await navigator.clipboard.writeText(get("card-message").textContent);
    say("Copied.", "복사했어요.");
  } catch { say("Select the message to copy it.", "문장을 직접 선택해 복사해 주세요."); }
};
get("card-invite").onclick = async () => {
  const button = get("card-invite");
  const link = get("invite-link");
  button.disabled = true;
  link.hidden = true;
  link.value = "";
  try {
    const response = await fetch("/api/b2c/me/invite", {method: "POST"});
    if (!response.ok) {
      say("An invitation is unavailable for this card.", "이 카드에서 초대를 만들 수 없어요.");
      return;
    }
    const payload = await response.json();
    const url = new URL(payload.url, location.origin);
    url.searchParams.set("lang", lang.value);
    link.value = url.href;
    link.hidden = false;
    link.select();
    say("Copy this link to invite one person. Creating a new link replaces the previous one.", "한 사람에게 보낼 링크를 복사하세요. 새 링크를 만들면 이전 링크는 만료돼요.");
  } catch {
    say("Could not create an invitation.", "초대를 만들지 못했어요.");
  } finally { button.disabled = false; }
};
get("card-refresh").onclick = refresh;
lang.onchange = () => { translate(); if (!form.hidden) say("Your answers are private.", "입력한 내용은 나만 볼 수 있어요."); };
translate();
void refresh();
`;

const label = (en: string, ko: string) => `<span data-en="${en}" data-ko="${ko}">${en}</span>`;
const html = `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Personal conversation card | UNSTANDARD</title>
<link rel="stylesheet" href="/styles.css"><script defer src="/api/b2c/card-script"></script>
<main class="shell card-screen">
  <header class="masthead"><a href="/">unstandard.</a>
    <label>${label("Language", "언어")} <select id="card-language"><option value="en">English</option><option value="ko">한국어</option></select></label>
  </header>
  <h1>${label("Personal conversation card", "개인 대화 카드")}</h1>
  <p id="card-status" role="status"></p>
  <form id="card-input" class="card-fields" hidden>
    <label>${label("What happened?", "어떤 일이 있었나요?")}<input name="event" required maxlength="500"></label>
    <label>${label("What would you ask for?", "상대에게 무엇을 부탁하고 싶나요?")}<input name="request" required maxlength="500"></label>
    <label>${label("What can you offer?", "어떤 점을 양보할 수 있나요?")}<input name="concession" required maxlength="500"></label>
    <label>${label("How many more hours can you wait?", "앞으로 몇 시간까지 기다릴 수 있나요?")}<input type="number" name="waitHours" min="1" max="72" required></label>
    <label>${label("Minutes already waited (optional)", "실제로 기다린 시간(분, 선택)")}<input type="number" name="waitedMinutes" min="0" max="20160"></label>
    <label>${label("Time zone", "시간대")}<input name="timeZone" required maxlength="64"></label>
    <label>${label("Preferred tone", "선호하는 말투")}<select name="tone">${tones()}</select></label>
    <label class="card-boundary"><input type="checkbox" name="stopContact"> ${label("They declined contact or a reply", "상대가 연락이나 답변을 거절했어요")}</label>
    <button type="submit">${label("Create my card", "개인 카드 만들기")}</button>
  </form>
  <article id="card-result" class="sample" hidden>
    <dl>
      <dt>${label("What happened", "관찰")}</dt><dd id="observation"></dd>
      <dt>${label("Request", "요청")}</dt><dd id="request"></dd>
      <dt>${label("Concession", "양보")}</dt><dd id="concession"></dd>
      <dt>${label("Your deadline", "내가 정한 기한")}</dt><dd id="deadline"></dd>
      <dt>${label("Minutes already waited", "실제로 기다린 시간(분)")}</dt><dd id="waited"></dd>
    </dl>
    <label>${label("Message tone", "문장 톤")} <select id="card-tone">${tones()}</select></label>
    <p id="card-message"></p><button id="card-copy">${label("Copy message", "문장 복사")}</button>
    <h2>${label("The next 72 hours", "앞으로 72시간")}</h2><ul id="card-guidance"></ul>
    <p><a id="pair-link" href="/pair">${label("Open shared room", "공동 방 열기")}</a></p>
    <button id="card-invite">${label("Create an invite link", "초대 링크 만들기")}</button>
    <input id="invite-link" readonly hidden aria-label="Invite link / 초대 링크">
  </article>
  <footer class="card-actions"><button id="card-refresh">${label("Check status", "상태 확인")}</button>
    <a id="recover-link" href="/recover">${label("Recover purchase", "구매 접근 복구")}</a>
    <a id="help-link" href="/help">${label("Refunds and privacy", "환불 및 개인정보")}</a></footer>
</main></html>`;

function tones() {
  return [["light", "Light", "가볍게"], ["firm", "Firm", "단호하게"], ["warm", "Warm", "따뜻하게"]]
    .map(([value, en, ko]) => `<option value="${value}" data-en="${en}" data-ko="${ko}">${en}</option>`).join("");
}

export function servePersonalCard(req: HttpRequest, res: HttpResponse, path: string) {
  const isScript = path === "/api/b2c/card-script";
  if ((!isScript && path !== "/card" && path !== "/api/b2c/card") || !["GET", "HEAD"].includes(req.method ?? "")) return false;
  res.writeHead(200, {"Content-Type": isScript ? "text/javascript; charset=utf-8" : "text/html; charset=utf-8",
    "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex", "Content-Security-Policy":
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"});
  res.end(req.method === "HEAD" ? undefined : isScript ? script : html);
  return true;
}

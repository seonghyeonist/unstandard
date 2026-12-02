import type { HttpRequest, HttpResponse } from "./request.mts";

const scriptPath = "/api/b2c/invite-script";
const script = String.raw`
const form = document.querySelector("form");
const text = document.querySelector("[role=status]");
const token = new URLSearchParams(location.hash.slice(1)).get("token");
const ko = new URLSearchParams(location.search).get("lang") === "ko";
history.replaceState(null, "", location.pathname + location.search);
document.documentElement.lang = ko ? "ko" : "en";
const t = (en, kr) => ko ? kr : en;
document.querySelector("h1").textContent = t("Invitation to a conversation", "대화 초대");
document.querySelector("label span").textContent = t(
  "I agree to join this room. My private answers are never shown to the other person.",
  "이 방에 참여하는 데 동의해요. 내 개인 응답은 상대에게 공개되지 않아요.");
document.querySelector("button").textContent = t("Join room", "참여하기");
form.hidden = !/^[A-Za-z0-9_-]{43}$/.test(token || "");
if (form.hidden) text.textContent = t("Open your original invite link.", "받은 초대 링크를 다시 열어 주세요.");
form.onsubmit = async (event) => {
  event.preventDefault();
  if (!form.elements.consent.checked) return;
  const button = form.querySelector("button");
  button.disabled = true;
  try {
    const res = await fetch("/api/b2c/invites/claim", {
      method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({
        token, consent: true, locale: ko ? "ko" : "en",
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
      }),
    });
    if (res.ok) {
      form.hidden = true;
      location.assign("/pair?lang=" + (ko ? "ko" : "en"));
    } else if (res.status === 409) {
      text.textContent = t("This browser already has a session. Open the original link in a separate browser.", "이미 로그인된 브라우저예요. 다른 브라우저에서 기존 링크를 열어 주세요.");
    } else {
      text.textContent = t("This invite is unavailable. Ask for a fresh link if you still wish to join.", "이 초대를 사용할 수 없어요. 참여를 원하면 새 링크를 요청해 주세요.");
    }
  } catch {
    text.textContent = t("Could not connect. Try again.", "연결하지 못했어요. 다시 시도해 주세요.");
  } finally { button.disabled = false; }
};
`;

export function serveInvite(req: HttpRequest, res: HttpResponse, path: string) {
  const js = path === scriptPath;
  if ((!js && path !== "/invite" && path !== "/api/b2c/invite") || !["GET", "HEAD"].includes(req.method ?? "")) return false;
  res.writeHead(200, {"Content-Type": js ? "text/javascript; charset=utf-8" : "text/html; charset=utf-8",
    "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex", "Content-Security-Policy":
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"});
  res.end(req.method === "HEAD" ? undefined : js ? script :
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
    <title>UNSTANDARD</title><link rel="stylesheet" href="/styles.css"><script defer src="${scriptPath}"></script>
    <main class="shell card-screen"><h1>Invitation to a conversation</h1>
    <p role="status"></p><form hidden><label><input name="consent" type="checkbox" required> <span></span></label>
    <button>Join room</button></form></main></html>`);
  return true;
}

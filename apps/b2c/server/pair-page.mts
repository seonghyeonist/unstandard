import type { HttpRequest, HttpResponse } from "./request.mts";

const scriptPath = "/api/b2c/pair-script";
const script = String.raw`
const ko = new URLSearchParams(location.search).get("lang") === "ko";
document.documentElement.lang = ko ? "ko" : "en";
const t = (en, kr) => ko ? kr : en;
const status = document.querySelector("[role=status]");
const content = document.querySelector("#pair-content");
const heading = document.querySelector("h1");
heading.textContent = t("Plan your next conversation", "다음 대화 정하기");
document.querySelector("#pair-refresh").textContent = t("Refresh status", "상태 새로고침");
const roles = {kept: t("Kept", "지킴"), adjust: t("Adjust", "조정"), skip: t("Skip", "건너뜀")};
let pending = false;
let refreshId = 0;

function element(kind, text, target = content) {
  const node = document.createElement(kind);
  node.textContent = text;
  target.append(node);
  return node;
}
function button(label, action, target = content) {
  const node = element("button", label, target);
  node.type = "button";
  node.onclick = action;
  return node;
}
const path = "/api/b2c/me/pair";
const states = {
  no_round: t("Start a round to see available time options.", "라운드를 시작하면 가능한 시간대를 볼 수 있어요."),
  submit: t("Select each time, channel and duration you can agree to.", "가능한 시간·방식·길이 조합을 각각 골라 주세요."),
  waiting: t("Your choices are saved. Check back when the other person has submitted.", "내 선택을 저장했어요. 상대가 제출한 뒤 다시 확인해 주세요."),
  choose: t("Only options you both selected are shown.", "두 사람 모두 가능하다고 고른 조합만 표시해요."),
  new_round: t("There are no shared options for this round. You can start a new round.", "이번 라운드에는 공동 후보가 없어요. 새 라운드를 시작할 수 있어요."),
  agreed: t("You both accepted this option.", "두 사람이 같은 조합을 수락했어요."),
};
const channel = (id) => id === "call" ? t("Call", "통화") : t("Text", "문자");
const minutes = (n) => ko ? n + "분" : n + " min";
const id = ({slotId, channel, minutes}) => [slotId, channel, minutes].join(":");

async function post(action, data) {
  if (pending) return;
  pending = true;
  try {
    const response = await fetch(path + "/" + action, {method: "POST",
      headers: {"Content-Type": "application/json"}, body: JSON.stringify(data)});
    await refresh();
    if (!response.ok) status.textContent = t("The room changed or that action is unavailable. Review the current status.", "방 상태가 바뀌었거나 이용할 수 없는 동작이에요. 현재 상태를 확인해 주세요.");
  } catch {
    status.textContent = t("Could not connect. Try again.", "연결하지 못했어요. 다시 시도해 주세요.");
  } finally { pending = false; }
}

function render(data) {
  const {state, revision, slots, timeZone} = data;
  const formatter = (zone) => new Intl.DateTimeFormat(ko ? "ko" : "en", {
    timeZone: zone, year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short",
  });
  const format = formatter(timeZone);
  const time = (stamp) => format.format(new Date(stamp));
  const title = (choice) => time(slots.find((slot) => slot.id === choice.slotId).startsAt) +
    " · " + channel(choice.channel) + " · " + minutes(choice.minutes);
  status.textContent = states[state];
  if (state === "no_round" || state === "new_round") {
    button(t("Start a round", "새 라운드 시작"), () => post("start", {revision}));
    return;
  }
  if (data.agreement) {
    element("h2", t("Shared agreement", "공동 합의"));
    element("p", title(data.agreement.candidate));
    if (data.agreement.partnerTimeZone) {
      element("p", t("Partner’s time: ", "상대 현지 시각: ") +
        formatter(data.agreement.partnerTimeZone).format(new Date(data.agreement.slot.startsAt)));
    }
    button(t("Withdraw and close the shared room", "수락 철회하고 공동 참여 종료"), () => {
      if (window.confirm(t("Withdraw and close the shared room for both people?", "수락을 철회하고 양쪽의 공동 참여를 종료할까요?"))) {
        void post("withdraw", {revision});
      }
    });
    const ci = data.checkin;
    if (ci.ready && !ci.own) {
      element("h2", t("72-hour check-in", "72시간 체크인"));
      for (const [response, name] of Object.entries(roles)) {
        button(name, () => post("checkin", {revision, response, stopContact: false}));
      }
    } else if (ci.joint) {
      element("p", t("My check-in: ", "내 체크인: ") + roles[ci.joint.own]);
      element("p", t("Partner’s check-in: ", "상대 체크인: ") + roles[ci.joint.partner]);
    } else if (ci.own) {
      element("p", t("Your check-in is saved.", "내 체크인을 저장했어요."));
    } else {
      element("p", t("Check-in opens ", "체크인 시작 ") + time(ci.opensAt));
    }
    button(t("End shared contact here", "공동 참여 종료"), () => {
      if (window.confirm(t("End this agreement and close this shared room?", "이 합의를 종료하고 공동 참여를 닫을까요?"))) {
        void post("checkin", {revision, response: "skip", stopContact: true});
      }
    });
    return;
  }
  if (data.candidates.length) {
    element("h2", t("Shared options", "공동 후보"));
    const list = element("ul", "");
    for (const choice of data.candidates) {
      const item = element("li", title(choice) + " ", list);
      const held = data.ownVote === choice.id;
      button(held ? t("Accepted", "수락함") : t("Accept", "수락"), () => post("accept", {revision, candidateId: choice.id}), item).disabled = held;
    }
    if (data.ownVote) button(t("Withdraw acceptance", "수락 철회"), () => post("withdraw", {revision}));
  }

  if (data.sealed) return;
  const form = element("form", "");
  const selected = new Set(data.ownChoices.map(id));
  const available = slots.filter((slot) => Date.parse(slot.startsAt) > Date.parse(data.serverNow));
  const inputs = [];
  for (const slot of available) {
    const group = element("fieldset", "", form);
    element("legend", time(slot.startsAt) + " – " + time(slot.endsAt), group);
    for (const method of ["text", "call"]) {
      for (const duration of [5, 15, 30]) {
        const choice = {slotId: slot.id, channel: method, minutes: duration};
        const label = element("label", "", group);
        const input = element("input", "", label);
        input.type = "checkbox";
        input.checked = selected.has(id(choice));
        label.append(" " + channel(method) + " · " + minutes(duration));
        inputs.push({input, choice});
      }
    }
  }
  const bulk = element("details", "", form);
  element("summary", t("Select every combination", "모든 조합 선택"), bulk);
  function groupChoices(label, values) {
    const field = element("fieldset", "", bulk);
    element("legend", label, field);
    return values.map(([value, text]) => {
      const label = element("label", "", field);
      const input = element("input", "", label);
      input.type = "checkbox";
      label.append(" " + text);
      return {value, input};
    });
  }
  const bulkSlots = groupChoices(t("Times", "시간"), available.map((slot) => [slot.id, time(slot.startsAt)]));
  const bulkChannels = groupChoices(t("Channels", "방식"), ["text", "call"].map((method) => [method, channel(method)]));
  const bulkLengths = groupChoices(t("Durations", "길이"), [5, 15, 30].map((duration) => [duration, minutes(duration)]));
  button(t("Confirm all selected time, channel and duration combinations", "선택한 시간·방식·길이의 모든 조합이 가능해요"), () => {
    const chosen = (options) => new Set(options.filter(({input}) => input.checked).map(({value}) => value));
    const times = chosen(bulkSlots), channels = chosen(bulkChannels), durations = chosen(bulkLengths);
    if (!times.size || !channels.size || !durations.size) {
      status.textContent = t("Select at least one time, channel and duration.", "시간·방식·길이를 각각 하나 이상 선택해 주세요.");
      return;
    }
    for (const {input, choice} of inputs) {
      input.checked = times.has(choice.slotId) && channels.has(choice.channel) && durations.has(choice.minutes);
    }
    bulk.open = false;
    status.textContent = t("Combinations selected. You can change individual choices before saving.", "모든 조합을 선택했어요. 저장 전에 개별 조합을 바꿀 수 있어요.");
  }, bulk);
  const send = element("button", t("Save my choices", "내 선택 저장"), form);
  send.type = "submit";
  form.onsubmit = (event) => {
    event.preventDefault();
    void post("submit", {revision, choices: inputs.filter(({input}) => input.checked).map(({choice}) => choice)});
  };
}

async function refresh() {
  const id = ++refreshId;
  content.replaceChildren();
  try {
    const response = await fetch(path, {cache: "no-store"});
    const data = response.ok ? await response.json() : null;
    if (id !== refreshId) return;
    if (data) render(data);
    else if (response.status === 410) status.textContent = t("Shared access has ended.", "공동 이용이 종료됐어요.");
    else status.textContent = t("Open this room from your purchase or invite browser.", "구매하거나 초대를 받은 브라우저에서 방을 열어 주세요.");
  } catch {
    if (id === refreshId) status.textContent = t("Could not connect. Try again.", "연결하지 못했어요. 다시 시도해 주세요.");
  }
}
document.querySelector("#pair-refresh").onclick = refresh;
window.addEventListener("pageshow", (event) => { if (event.persisted) void refresh(); });
void refresh();
`;

export function servePair(req: HttpRequest, res: HttpResponse, path: string) {
  const js = path === scriptPath;
  if ((!js && path !== "/pair" && path !== "/api/b2c/pair") || !["GET", "HEAD"].includes(req.method ?? "")) return false;
  res.writeHead(200, {"Content-Type": js ? "text/javascript; charset=utf-8" : "text/html; charset=utf-8",
    "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex", "Content-Security-Policy":
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"});
  res.end(req.method === "HEAD" ? undefined : js ? script :
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
    <title>Plan your next conversation | UNSTANDARD</title><link rel="stylesheet" href="/styles.css"><script defer src="${scriptPath}"></script>
    <main class="shell card-screen pair-screen"><h1>Plan your next conversation</h1>
    <p role="status"></p><div id="pair-content"></div><button id="pair-refresh">Refresh status</button></main></html>`);
  return true;
}

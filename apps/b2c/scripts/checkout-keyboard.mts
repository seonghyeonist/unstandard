import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { Blocked } from "./sandbox-helpers.mts";

const eventNames = ["space_down", "space_up", "trusted_click", "native_submit", "form_invalid"] as const;
type PayEvent = typeof eventNames[number];

export async function prepareKeyboardPay(page: Page, button: Locator, providerOrigin: string) {
  const binding = "__b2cPay_" + randomUUID().replaceAll("-", "");
  const events = new Set<PayEvent>();
  let navigated = false;
  await page.exposeBinding(binding, ({frame}, kind: unknown) => {
    if (frame === page.mainFrame() && typeof kind === "string" && eventNames.includes(kind as PayEvent)) {
      events.add(kind as PayEvent);
    }
  });
  await page.bringToFront();
  await button.scrollIntoViewIfNeeded({timeout: 3_000});
  const control = await button.evaluateHandle((element, config) => {
    const win = element.ownerDocument.defaultView;
    if (!win || win !== win.top || win.location.origin !== config.origin || !(element instanceof HTMLButtonElement)) {
      throw new Error("wrong Pay frame or control");
    }
    const send = Reflect.get(win, config.binding);
    if (typeof send !== "function") throw new Error("missing Pay event binding");
    const doc = element.ownerDocument;
    const observed: Record<string, boolean> = {};
    const note = (name: string) => {
      observed[name] = true;
      void Promise.resolve(send(name)).catch(() => {});
    };
    const space = (event: Event) => event.isTrusted && event instanceof KeyboardEvent && event.code === "Space" &&
      event.composedPath().includes(element);
    const listeners: [string, EventListener][] = [
      ["keydown", (event) => { if (space(event)) note("space_down"); }],
      ["keyup", (event) => { if (space(event)) note("space_up"); }],
      ["click", (event) => { if (event.isTrusted && event.composedPath().includes(element)) note("trusted_click"); }],
      ["submit", (event) => {
        if (event.isTrusted && event instanceof SubmitEvent && event.submitter === element) note("native_submit");
      }],
      ["invalid", (event) => {
        if (event.isTrusted && element.form && event.target instanceof Element && element.form.contains(event.target)) {
          note("form_invalid");
        }
      }],
    ];
    for (const [name, listener] of listeners) doc.addEventListener(name, listener, true);
    element.focus({preventScroll: true});
    return {
      check() {
        const rect = element.getBoundingClientRect();
        const hit = doc.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
        return {
          same_document: element.isConnected && win.location.origin === config.origin,
          focused: doc.hasFocus() && doc.activeElement === element,
          enabled: !element.matches(":disabled") && !element.closest("[inert], [aria-disabled=true]"),
          unobscured: hit !== null && element.contains(hit),
        };
      },
      finish() {
        for (const [name, listener] of listeners) doc.removeEventListener(name, listener, true);
        return Object.keys(observed);
      },
    };
  }, {origin: providerOrigin, binding}, {timeout: 3_000});
  const moved = () => { navigated = true; };
  const onNavigation = (frame: ReturnType<Page["mainFrame"]>) => { if (frame === page.mainFrame()) moved(); };
  page.on("framenavigated", onNavigation);
  let attempted = false;
  return {
    async activateOnce() {
      if (attempted) throw new Error("sandbox_pay_activation_already_attempted");
      const ready = await control.evaluate((state) => state.check()).catch(() => null);
      if (!ready || navigated || !Object.values(ready).every(Boolean)) {
        throw new Blocked("sandbox_keyboard_pay_target_not_verified");
      }
      attempted = true;
      await page.keyboard.press("Space");
      return ready;
    },
    async finish() {
      page.off("framenavigated", onNavigation);
      const local = await control.evaluate((state) => state.finish()).catch(() => null);
      for (const name of eventNames) if (local?.includes(name)) events.add(name);
      await control.dispose().catch(() => {});
      const observed = Object.fromEntries(eventNames.map((name) => [name, events.has(name) ? true : local === null ? "unverified" : false])) as Record<PayEvent, boolean | "unverified">;
      return {
        attempted, main_document_navigated: navigated, original_document_readable: local !== null,
        ...observed,
      };
    },
  };
}

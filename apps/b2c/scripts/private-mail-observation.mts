import {privateGmailInbox} from "./private-resend-scope.mts";

// Independent observer only. No credentials, send, inbox body, live arm or file IO.
// Provider contract: https://resend.com/docs/api-reference/emails/list-emails
// Gmail query: https://support.google.com/mail/answer/7190
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
// Conservative subset of RFC Message-ID atoms; reject query syntax, whitespace,
// quoted literals or exotic provider formats rather than guessing/canonicalizing.
const rfcId = /^<([a-z0-9_+.-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+)>$/i;
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const empty = (v: unknown) => v === null || (Array.isArray(v) && v.length === 0);
const invalid = (): never => { throw Error("private_mail_delivery_unconfirmed"); };
type Scope = {providerReceiptId: string; inbox: string; start: number; end: number};
type GmailQuery = {query: string; max_results: 2};

// Accept the documented UTC SQL timestamp as well as UTC RFC3339. Do not
// accept JS's permissive Date.parse rollover of impossible calendar dates.
function providerTime(value: unknown): number {
  if (typeof value !== "string") return invalid();
  const parts = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(?:Z|\+00(?::00)?)$/.exec(value);
  if (!parts) return invalid();
  const canonical = parts[1] + "T" + parts[2] + "." + (parts[3] ?? "").padEnd(3, "0").slice(0,3) + "Z";
  const ms = Date.parse(canonical);
  if (!Number.isFinite(ms) || new Date(ms).toISOString() !== canonical) return invalid();
  return ms;
}

export async function observePrivateMailDelivery(scope: Scope, listMetadata: () => Promise<unknown>,
    searchGmailIds: (query: GmailQuery) => Promise<unknown>, now = Date.now()) {
  try {
    // Capture the pre-reviewed scope before yielding to the independent adapters.
    const {providerReceiptId, inbox, start, end} = structuredClone(scope);
    if (typeof providerReceiptId !== "string" || providerReceiptId.length !== 36 || !uuid.test(providerReceiptId) ||
        !privateGmailInbox(inbox) ||
        !Number.isSafeInteger(now) || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start <= 0 ||
        start >= end || end - start > 15 * 60_000 || start > now) return invalid();
    const page = await listMetadata();
    // A partial page cannot be treated as complete. Rehearsal account should
    // have a small inventory; no unbounded scans or body retrieval.
    if (!object(page) || page.object !== "list" || page.has_more !== false ||
        !Array.isArray(page.data) || page.data.length > 100) return invalid();
    if (!page.data.every(row => object(row) && !["html","text","body","attachments"].some(k => k in row)))
      return invalid();
    const matches = page.data.filter(row => row.id === providerReceiptId);
    if (matches.length !== 1) return invalid();
    const row = matches[0];
    const created = providerTime(row.created_at);
    if (created < start || created >= end || created > now ||
        row.from !== "rehearsal@unstandard.app" || row.subject !== "[UNSTANDARD TEST] 접근 복구" ||
        !Array.isArray(row.to) || row.to.length !== 1 || row.to[0] !== inbox ||
        !empty(row.cc) || !empty(row.bcc) || !empty(row.reply_to) || row.scheduled_at !== null ||
        row.last_event !== "delivered" ||
        typeof row.message_id !== "string" || row.message_id.length > 254) return invalid();
    // A matching UUID alone cannot distinguish a duplicate delivery under a
    // different UUID. Check the full metadata page before querying Gmail.
    for (const other of page.data) {
      if (other === row) continue;
      if (other.message_id === row.message_id) return invalid();
      if (typeof other.from !== "string") return invalid();
      if (other.from.toLowerCase().includes(row.from)) {
        const time = providerTime(other.created_at);
        if (time >= start && time < end) return invalid();
      }
    }
    const match = rfcId.exec(row.message_id);
    if (!match) return invalid();
    const [local,domain] = match[1].split("@");
    if (local.split(".").some(atom => !atom) ||
        domain.split(".").some(label => label.length > 63 || label.startsWith("-") || label.endsWith("-")))
      return invalid();
    // Never derive the RFC ID from the provider receipt UUID or return the
    // provider response. Search only the approved Gmail inbox, metadata IDs.
    const result = await searchGmailIds({
      query: "rfc822msgid:" + match[1] + " deliveredto:" + inbox +
        " after:" + Math.floor(start / 1000) + " before:" + Math.ceil(end / 1000) +
        " -in:spam -in:trash",
      max_results: 2,
    });
    if (!object(result) || Object.keys(result).some(k => k !== "message_ids" && k !== "next_page_token") ||
        !Array.isArray(result.message_ids) ||
        result.message_ids.length !== 1 ||
        typeof result.message_ids[0] !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(result.message_ids[0]) ||
        !(result.next_page_token === null || result.next_page_token === undefined)) return invalid();
    // No address, Message-ID, Gmail message ID, URL or message body leaves the
    // observer. This only certifies metadata correlation, never recovery claim.
    return Object.freeze({providerReceiptId, deliveryMetadataCorrelated:true as const});
  } catch { return invalid(); }
}

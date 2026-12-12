const hash = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export type WriteAdmission = () => Promise<"recovery_write_paused" | "recovery_authority_unavailable" | null>;

export function createWriteAdmission(env: NodeJS.ProcessEnv, disposableLoopback: boolean): WriteAdmission | undefined {
  const required = env.B2C_RECOVERY_ADMISSION_REQUIRED;
  if (required !== undefined && required !== "true" && required !== "false") {
    throw new Error("invalid_recovery_write_admission");
  }
  const {B2C_RECOVERY_ADMISSION_ORIGIN: origin, B2C_RECOVERY_ADMISSION_TOKEN: token,
    B2C_RECOVERY_ADMISSION_LINEAGE: lineage, B2C_RECOVERY_ADMISSION_GENERATION: generation,
    B2C_RECOVERY_ADMISSION_RECEIPT: receiptHash} = env;
  if (required !== "true" &&
      [origin, token, lineage, generation, receiptHash].every(value => value === undefined)) return;
  const number = Number(generation);
  if (!origin || !hash.test(token ?? "") || !uuid.test(lineage ?? "") || !hash.test(receiptHash ?? "") ||
      !Number.isSafeInteger(number) || number < 1 || String(number) !== generation) {
    throw new Error("invalid_recovery_write_admission");
  }
  const url = new URL(origin);
  const loopback = ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
  if (url.origin !== origin ||
      !(url.protocol === "https:" || (disposableLoopback && loopback && url.protocol === "http:"))) {
    throw new Error("invalid_recovery_write_admission_origin");
  }
  return async () => {
    try {
      const reply = await fetch(new URL("/write-admission", url), {
        headers: {Authorization: "Bearer " + token},
        redirect: "error", cache: "no-store", signal: AbortSignal.timeout(2500),
      });
      if (reply.status !== 200 && reply.status !== 409) {
        await reply.body?.cancel();
        return "recovery_authority_unavailable";
      }
      const data = await reply.json();
      if (reply.status === 409 && data?.error === "recovery_write_paused") return "recovery_write_paused";
      if (reply.status === 200 && data?.lineage === lineage && data?.generation === number &&
          data?.receiptHash === receiptHash) return null;
    } catch {
      // Timeouts, credential failures, redirects and malformed responses deny writes.
    }
    return "recovery_authority_unavailable";
  };
}

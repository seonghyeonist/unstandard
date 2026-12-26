import type {Readable} from "node:stream";

// Do not buffer an unbounded line or wait the full receipt window once input is gone.
export function readPrivateReceipt(input: Readable, signal = AbortSignal.timeout(8 * 60_000)): Promise<string> {
  return new Promise((resolve, reject) => {
    const limit = 512;
    const line = Buffer.alloc(limit);
    let size = 0;
    const finish = (accepted: boolean) => {
      input.off("data", data);
      input.off("end", unavailable);
      input.off("close", unavailable);
      input.off("error", unavailable);
      signal.removeEventListener("abort", unavailable);
      input.destroy();
      if (accepted) resolve(line.toString("utf8", 0, size).trim());
      else reject(new Error("private_recovery_mail_invalid_receipt"));
    };
    const unavailable = () => finish(false);
    const data = (chunk: Buffer | string) => {
      const bytes = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      const newline = bytes.indexOf(0x0a);
      const length = newline < 0 ? bytes.length : newline;
      if (size + length > limit) {
        unavailable();
        return;
      }
      bytes.copy(line, size, 0, length);
      size += length;
      if (newline >= 0) finish(size > 0);
    };
    if (signal.aborted || input.destroyed || input.readableEnded) {
      unavailable();
      return;
    }
    signal.addEventListener("abort", unavailable, {once: true});
    input.once("end", unavailable);
    input.once("close", unavailable);
    input.once("error", unavailable);
    input.on("data", data);
  });
}

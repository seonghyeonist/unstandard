import assert from "node:assert/strict";
import {PassThrough, Readable} from "node:stream";
import test from "node:test";
import {readPrivateReceipt} from "../scripts/private-recovery-receipt.mts";

test("private receipt reads only one bounded newline-terminated record", async () => {
  const input = new PassThrough();
  const receipt = readPrivateReceipt(input, new AbortController().signal);
  input.write("https://example.invalid/");
  input.end("recover?lang=ko#token=fixture\r\nignored\n");
  assert.equal(await receipt, "https://example.invalid/recover?lang=ko#token=fixture");
  assert.ok(input.destroyed);
});

test("closed and oversized private receipt inputs fail without waiting for timeout", async () => {
  const signal = new AbortController().signal;
  for (const value of ["", "incomplete", "x".repeat(513) + "\n"]) {
    const input = Readable.from([Buffer.from(value)]);
    await assert.rejects(readPrivateReceipt(input, signal), /invalid_receipt/);
    assert.ok(input.destroyed);
  }
});

test("waiting private receipt can be cancelled and closes the input", async () => {
  const abort = new AbortController();
  const input = new PassThrough();
  const receipt = readPrivateReceipt(input, abort.signal);
  abort.abort();
  await assert.rejects(receipt, /invalid_receipt/);
  assert.ok(input.destroyed);
});

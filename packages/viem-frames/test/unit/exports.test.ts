import { expect, test } from "bun:test";
import * as api from "../../src";

test("the public client has no legacy serializers, senders or networks", () => {
  for (const name of [
    "withFrames",
    "frameSerializer",
    "newFrameTransaction",
    "encodeFrameTransaction",
    "parseFrameTransaction",
    "altMempoolActions",
    "altMempoolDevnet",
    "hegotaDevnet",
    "formatFrameTransactionRequest",
    "sendFrameTransactionFromWallet",
    "sendFrameTransactionWithArbitrarySignature",
  ])
    expect(name in api).toBe(false);
  expect(api.ATOMIC_BATCH_FLAG).toBe(0x04);
});

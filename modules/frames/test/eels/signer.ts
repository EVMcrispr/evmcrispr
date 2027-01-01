import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import type { LeanSphincsSigner } from "@evmcrispr/viem-frames";

// Only public data crosses the boundary. The child has two built-in test identities.
export async function leanSphincsTestSigner(
  fixture: "primary" | "other" = "primary",
): Promise<LeanSphincsSigner> {
  const python = process.env.EELS_PYTHON;
  assert(python, "Set EELS_PYTHON to the pinned Python environment for --pq");
  const request = (op: string, inputs = {}, signal?: AbortSignal) => {
    signal?.throwIfAborted();
    return JSON.parse(
      execFileSync(python, [`${import.meta.dirname}/signer.py`], {
        encoding: "utf8",
        input: JSON.stringify({ fixture, op, ...inputs }),
      }),
    );
  };
  return {
    publicKey: request("publicKey"),
    sign: async (message, signal) => request("sign", { message }, signal),
    verify: async (publicKey, message, signature, signal) =>
      request("verify", { publicKey, message, signature }, signal),
  };
}

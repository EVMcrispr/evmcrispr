import type {
  FrameConfig,
  FrameContext,
  FramePreparation,
  FrameStatus,
} from "@evmcrispr/module-frames";
import type { ModuleAction } from "@evmcrispr/sdk";
import { createWalletClient, custom, http, type WalletClient } from "viem";
import { createStore } from "zustand/vanilla";

/** Disconnected runs can check the local chain, even if the RPC has unlocked accounts. */
export function chainReader({ rpcUrl }: FrameConfig): WalletClient {
  const rpc = http(rpcUrl, {
    retryCount: 0,
    fetchOptions: { redirect: "error", credentials: "omit", cache: "no-store" },
  })({});
  return createWalletClient({
    transport: custom(
      {
        async request({ method }: { method: string }) {
          if (method !== "eth_chainId") throw Error("Wallet access required");
          return rpc.request({ method });
        },
      },
      { retryCount: 0 },
    ),
  });
}

export function frameDisplay(
  action: ModuleAction,
  { description, estimate: e, digest }: FramePreparation,
): ModuleAction {
  // Only the display copy enters the gate. Its calls and estimate must
  // remain the same for the lifetime of the button that resumes it.
  const display = structuredClone(action);
  const checked = structuredClone(description);
  for (const step of checked.steps) {
    if (step.call) Object.freeze(step.call);
    Object.freeze(step);
  }
  Object.freeze(checked.steps);
  display.description = {
    ...checked,
    notes: [
      `Estimated gas ${e.gasUsed} at ${e.gasPrice} wei/gas (base ${e.baseFee}) · estimated fee ${e.fee} wei · maximum gas cost ${e.maxCost} wei`,
      ...e.frames.map(
        (f, i) =>
          `Frame ${i + 1} · ${f.rolledBack ? "rolled-back" : f.status} · gas ${f.gasUsed}, state gas ${f.stateGasUsed}`,
      ),
      ...description.notes,
      `Review digest ${digest}`,
      `Simulated · Unsigned rehearsal · ${e.execution}`,
      ...(e.execution === "reverted"
        ? ["Revert expected. Gas charges may apply."]
        : e.execution === "partial"
          ? ["Only some calls are expected to succeed."]
          : []),
    ],
  };
  Object.freeze(display.description.notes);
  Object.freeze(display.description);
  return Object.freeze(display);
}

type Lookup = (context: FrameContext) => Promise<FrameStatus>;

/** Keep the receipt lookup separate from shareable space records. Never
 * restore a gate or persist any part of the approval or receipt logs. */
export function frameHistory() {
  const store = createStore<Record<string, string[]>>(() => ({}));
  const history = new Map<string, Map<string, FrameContext>>();
  const key = (id: string) => `evmcrispr.frames.${id}`;
  const lines = new Map<string, Map<string, string[]>>();
  function setLines(id: string, entry: string, text: string[]) {
    const run = lines.get(id) ?? new Map<string, string[]>();
    run.set(entry, text);
    lines.set(id, run);
    store.setState({ [id]: [...run.values()].flat() });
  }
  function show(id: string, { state, context, frames }: FrameStatus) {
    setLines(id, context.txHash, [
      `Simulated Frames ${state} ${context.txHash}`,
      ...(frames ?? []).map((f) => `Frame ${f.index + 1} · ${f.outcome}`),
    ]);
  }
  return {
    store,
    record(id: string, status: FrameStatus) {
      show(id, status);
      const run = history.get(id) ?? new Map<string, FrameContext>();
      run.set(status.context.txHash, status.context);
      history.set(id, run);
      try {
        localStorage.setItem(key(id), JSON.stringify([...run.values()]));
      } catch {
        store.setState({
          [id]: [
            ...store.getState()[id],
            "Unable to save Frames status for reload",
          ],
        });
        if (status.state === "submitting" && "format" in status.context)
          throw Error(
            "Unable to save Devnet 0 receipt context before dispatch",
          );
      }
    },
    async recover(id: string, lookup: Lookup) {
      if (lines.has(id)) return;
      try {
        const saved = JSON.parse(localStorage.getItem(key(id)) ?? "null");
        if (!Array.isArray(saved)) return;
        for (const [index, context] of saved.entries()) {
          try {
            show(id, await lookup(context));
          } catch {
            // A failed lookup may have an invalid hash. Identify it by
            // saved position without displaying any unvalidated fields.
            setLines(id, `unavailable-${index}`, [
              `Local Frames status unavailable (transaction ${index + 1})`,
            ]);
          }
        }
      } catch {
        /* Missing or unreadable local storage. */
      }
    },
  };
}

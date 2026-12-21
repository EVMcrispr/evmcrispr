import type {
  NativeConfig,
  NativeContext,
  NativeHost,
  NativeReview,
  NativeStatus,
} from "@evmcrispr/module-accounts";
import type {
  FrameConfig,
  FrameContext,
  FrameHost,
  FramePreparation,
  FrameStatus,
} from "@evmcrispr/module-frames";
import type { ModuleAction } from "@evmcrispr/sdk";
import { createWalletClient, custom, http, type WalletClient } from "viem";
import { createStore } from "zustand/vanilla";

/** Disconnected runs can check the local chain, even if the RPC has unlocked accounts. */
export function chainReader(config: FrameConfig | NativeConfig): WalletClient {
  const rpc = http(config.rpcUrl, {
    onFetchResponse(response) {
      if (
        "sessionId" in config &&
        response.headers.get("X-Frames-Session") !== config.sessionId
      )
        throw Error("Local Frames session mismatch");
    },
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

export type SessionHost = FrameHost | NativeHost;
export type SessionStatus = FrameStatus | NativeStatus;
export type SessionContext = FrameContext | NativeContext;

export function isNativeHost(host?: SessionHost): host is NativeHost {
  return !!host?.config && "sessionId" in host.config;
}

function nativeDisplay({
  info,
  intent,
  signers,
  digest,
  gasLimits,
  execution,
  priorityFee,
}: NativeReview): ModuleAction["description"] {
  return {
    requireReview: true,
    title: `Local Frames ${info.sessionId.slice(0, 10)} · ${info.profile}`,
    detail: `Wallet ${info.account} · nonce ${info.nonce} · revision ${info.revision}`,
    meta: `Fee cap ${intent.maxFeeWei} wei`,
    steps: intent.calls.map(({ to, value }, index) => ({
      label: `Payment ${index + 1}`,
      call: { to, value: BigInt(value), data: "0x" },
    })),
    notes: [
      `Session ${info.sessionId}`,
      `Genesis ${info.genesisHash}`,
      ...signers.map((signer) => `Signer ${signer}`),
      ...(intent.validator ? [`Validator ${intent.validator}`] : []),
      ...gasLimits.map(
        (limit, index) =>
          `Frame ${index + 1} · gas limit ${limit.execution} · state gas limit ${limit.state}`,
      ),
      `Base fee 1 wei/gas + priority fee ${priorityFee} wei/gas · fee cap ${intent.maxFeeWei} wei`,
      `Review digest ${digest}`,
      `Unsigned rehearsal · ${execution}`,
    ],
    warning:
      execution === "reverted"
        ? "Predicted rollback. No payments transfer, but the session charges gas and advances the nonce."
        : undefined,
  };
}

function fixtureDisplay({
  description,
  estimate: e,
  digest,
}: FramePreparation): ModuleAction["description"] {
  return {
    ...description,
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
}

export function frameDisplay(
  action: ModuleAction,
  prepared: FramePreparation | NativeReview,
): ModuleAction {
  // Only the display copy enters the gate. Its calls and estimate must
  // remain the same for the lifetime of the button that resumes it.
  const display = structuredClone(action);
  const checked =
    "intent" in prepared
      ? nativeDisplay(prepared)
      : structuredClone(fixtureDisplay(prepared));
  for (const step of checked.steps) {
    if (step.call) Object.freeze(step.call);
    Object.freeze(step);
  }
  Object.freeze(checked.steps);
  display.description = checked;
  Object.freeze(display.description.notes);
  Object.freeze(display.description);
  return Object.freeze(display);
}

type Lookup = (context: SessionContext) => Promise<SessionStatus>;

/** Keep the receipt lookup separate from shareable space records. Never
 * restore a gate or persist any part of the approval or receipt logs. */
export function frameHistory() {
  const store = createStore<Record<string, string[]>>(() => ({}));
  const history = new Map<string, Map<string, SessionContext>>();
  const key = (id: string) => `evmcrispr.frames.${id}`;
  const lines = new Map<string, Map<string, string[]>>();
  const recovering = new Set<string>();
  const included = new Set<string>();
  function setLines(id: string, entry: string, text: string[]) {
    const run = lines.get(id) ?? new Map<string, string[]>();
    run.set(entry, text);
    lines.set(id, run);
    store.setState({ [id]: [...run.values()].flat() });
  }
  function show(id: string, status: SessionStatus) {
    const { state, context } = status;
    if (state === "included") included.add(`${id}/${context.txHash}`);
    if ("sessionId" in context) {
      const receipt = "receipt" in status ? status.receipt : undefined;
      setLines(id, context.txHash, [
        `Local Frames ${context.sessionId.slice(0, 10)} · ${state} ${context.txHash}`,
        ...(receipt
          ? [
              `Client receipt · ${receipt.status} · gas ${receipt.gasUsed} · charged ${receipt.fee} wei · revision ${receipt.revision}`,
            ]
          : []),
      ]);
      return;
    }
    const frames = "frames" in status ? status.frames : undefined;
    setLines(id, context.txHash, [
      `Simulated Frames ${state} ${context.txHash}`,
      ...(frames ?? []).map((f) => `Frame ${f.index + 1} · ${f.outcome}`),
    ]);
  }
  return {
    store,
    record(id: string, status: SessionStatus) {
      show(id, status);
      const run = history.get(id) ?? new Map<string, SessionContext>();
      // Definite refusal means no transaction remains to look up.
      if (status.state === "refused") run.delete(status.context.txHash);
      else run.set(status.context.txHash, status.context);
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
          throw Error("Unable to save Frames receipt context before dispatch");
      }
    },
    async recover(id: string, lookup: Lookup) {
      // A lookup can race inclusion. Revisit unresolved contexts on the
      // next adoption without restarting the action or its approval.
      if (recovering.has(id)) return;
      recovering.add(id);
      try {
        const saved = JSON.parse(localStorage.getItem(key(id)) ?? "null");
        if (!Array.isArray(saved)) return;
        for (const [index, context] of saved.entries()) {
          try {
            if (included.has(`${id}/${context?.txHash}`)) continue;
            const status = await lookup(context);
            lines.get(id)?.delete(`unavailable-${index}`);
            show(id, status);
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
      } finally {
        recovering.delete(id);
      }
    },
  };
}

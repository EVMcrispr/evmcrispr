import {
  type CommandReport,
  ControlFlowSignal,
  chainLabel,
  type EntryHandle,
  failureText,
  type Module,
  type PendingTask,
  type Step,
} from "@evmcrispr/sdk";
import type { SimMode } from "..";
import type { PendingDelivery } from "./relay";

const RAN_ON: Record<SimMode, string> = {
  anvil: "on the Anvil fork",
  hardhat: "on the Hardhat fork",
  tenderly: "on Tenderly",
  "tenderly-multichain": "on Tenderly",
  ethereumjs: "on the EthereumJS fork",
  revm: "on the Revm fork",
  rpc: "on the chain's own node",
};

const list = (items: string[], last: string) =>
  items.length < 2
    ? items.join("")
    : `${items.slice(0, -1).join(", ")} ${last} ${items.at(-1)}`;

/**
 * The entry of one `sim:fork`: a step per chain, with what goes on on
 * them in its detail. `targets` are the chains its block names; one it
 * only reaches while it runs gets its step then.
 */
export class ForkEntry {
  #entry: EntryHandle;
  #module: Module;
  #mode: SimMode;
  #chains: number[];
  #visited = new Set<number>();
  #current: number;
  #links: string[] = [];

  constructor(
    module: Module,
    report: Pick<CommandReport, "entry">,
    mode: SimMode,
    chainId: number,
    targets: number[],
  ) {
    this.#module = module;
    this.#mode = mode;
    this.#chains = [...new Set([chainId, ...targets])];
    this.#current = chainId;
    this.#entry = report.entry({
      title: `Simulate on ${list(this.#chains.map(chainLabel), "and")}`,
      detail: "Preparing the fork",
      simulated: true,
    });
    this.#draw();
  }

  /** The block goes on on `chainId`. `links` are the pages it can be
   *  watched on, when the backend has them. */
  running(chainId: number, links: string[] = []): void {
    this.#visited.add(chainId);
    this.#current = chainId;
    if (!this.#chains.includes(chainId)) this.#chains.push(chainId);
    const added = links.slice(this.#links.length);
    this.#links = [...links];
    this.#draw();
    const where = `Running on ${chainLabel(chainId)}`;
    this.#entry.update({
      // Where entries are only printed, the detail is what carries a link.
      detail: added.length
        ? `${where}: [watch on Tenderly](${added.at(-1)})`
        : where,
      links: Object.fromEntries(
        links.map((link, i) => [i ? `Watch ${i + 1}` : "Watch", link]),
      ),
    });
  }

  say(detail: string): void {
    this.#entry.update({ detail });
  }

  /** The block ended well. What is still on its way is no failure: it is
   *  for somebody else to do, or for a later script. */
  ended(pending: PendingDelivery[], open: PendingTask[] = []): void {
    const left = (claim: boolean) => pending.filter((d) => !!d.claim === claim);
    const undelivered = left(false);
    const waits = (transfers: PendingDelivery[], what: string) => {
      const n = transfers.length;
      const on = [...new Set(transfers.map((d) => chainLabel(d.dstChainId)))];
      return n
        ? [
            `${n} bridge transfer${n === 1 ? " is" : "s are"} ${what} on ${list(on, "and")}`,
          ]
        : [];
    };
    // Chains only a branch not taken would have gone to leave no step.
    this.#chains = [
      ...new Set([...this.#visited, ...undelivered.map((d) => d.dstChainId)]),
    ];
    this.#draw(true);
    this.#entry.done(
      [
        `All transactions succeeded ${RAN_ON[this.#mode]}`,
        ...waits(undelivered, "waiting to be delivered"),
        ...waits(left(true), "left to claim"),
        ...open.map(({ title }) => `Still pending: ${title}`),
      ].join(". "),
    );
  }

  /** The block stopped with `err`; `exit` and a loop's `break` are ways
   *  of ending well. */
  stopped(err: unknown, undelivered: PendingDelivery[]): void {
    if (err instanceof ControlFlowSignal) this.ended(undelivered);
    else if (this.#module.context.signal?.aborted)
      this.#entry.stop("Cancelled");
    else {
      const why = failureText(err);
      this.#entry.fail(why.charAt(0).toUpperCase() + why.slice(1));
    }
  }

  #draw(over = false): void {
    const done = (chainId: number) =>
      this.#visited.has(chainId) && (over || chainId !== this.#current);
    this.#entry.update({
      steps: this.#chains.map((chainId): Step => {
        if (done(chainId)) return { state: "done" };
        return {
          state: !over && chainId === this.#current ? "active" : "pending",
        };
      }),
    });
  }
}

import { defineModule } from "@evmcrispr/sdk";
import { commands, helpers } from "./_generated";
import { types } from "./argTypes";

type Sent = ReadonlyMap<string, readonly number[]>;
const SENT = "bridged transfers";
let transfers = 0;

export default class Bridges extends defineModule({
  name: "bridges",
  commands,
  helpers,
  types,
  relays: async () =>
    Object.values((await import("./adapters/registry")).ADAPTERS).map(
      (adapter) => adapter.relay,
    ),
}) {
  /** The transfers that each transaction of this run sent, by adapter. */
  #sent: Sent = new Map();

  /** Its number: they are counted in the order the script makes them, which
   *  is the order of a transaction's calls. */
  nextTransfer(): number {
    return transfers++;
  }

  /** The numbers of those the transaction holds. */
  sentWith({ name }: { name: string }, hash: string): readonly number[] {
    const key = `${hash}:${name}`;
    return (
      this.context.offchain.get<Sent>(SENT)?.get(key) ??
      this.#sent.get(key) ??
      []
    );
  }

  /** Says that the transaction sent that one: a fork's own transactions are
   *  forgotten with it, as another can give the same hash. */
  sendsWith(adapter: { name: string }, hash: string, number: number): void {
    const numbers = [...this.sentWith(adapter, hash), number];
    const add = (sent: Sent = new Map()): Sent =>
      new Map(sent).set(`${hash}:${adapter.name}`, numbers);
    if (this.context.simulation) this.context.offchain.update(SENT, add);
    else this.#sent = add(this.#sent);
  }
}

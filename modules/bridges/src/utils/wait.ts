import { ErrorException } from "@evmcrispr/sdk";
import type { TransferStage } from "../adapters/types";

/** A claim made before its time. With `wait`, the date is known: near
 *  enough, `bridges:claim` waits for it instead of failing. */
export class NotClaimableYet extends ErrorException {
  readonly wait?: TransferStage;
  /** What is claimed: "2.5 ETH". */
  readonly amount?: string;

  constructor(message: string, wait?: TransferStage, amount?: string) {
    super(message);
    this.wait = wait;
    this.amount = amount;
  }
}

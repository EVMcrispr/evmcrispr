import type { Action, SendOptions } from "../types";
import { asWritten, type Phrase, type Said } from "./phrase";

/** What an action does, as its step of a task. */
export interface Description {
  does: Phrase;
  /** As `SendOptions` says them, once checked to be literals there. */
  noun?: string;
  leaves?: string;
}

const descriptions = new WeakMap<object, Description>();

/** Says what an action does, for a helper that makes actions for several
 *  commands (an approval): `Task.send` takes these words before its own. */
export function described<
  A extends Action,
  T extends string,
  N extends string = never,
  L extends string = never,
>(action: A, does: Phrase | Said<T>, options: SendOptions<N, L> = {}): A {
  descriptions.set(action, {
    ...options,
    does: typeof does === "string" ? asWritten(does) : does,
  });
  return action;
}

export const descriptionOf = (action: object): Description | undefined =>
  descriptions.get(action);

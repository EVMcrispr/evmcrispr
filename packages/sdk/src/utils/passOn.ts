import type { Action } from "../types";

declare const passedOn: unique symbol;

/** Actions a command gives back without a word about them. */
export type PassedOn = Action[] & { readonly [passedOn]: true };

/** Gives back actions that are not this command's to say: those its block's
 *  commands made (`batch`, `if`, `loop`), or ones that send nothing (a
 *  change of chain, a line printed). A command that sends something of its
 *  own returns a task. */
export const passOn = (actions: Action[]): PassedOn => actions as PassedOn;

import type { ArgType } from "../utils/schema";

/** One of the values a command gives, which a script names with
 *  `=> [$name]`, in the order they are declared. */
export interface OutputDef {
  name: string;
  /** `task` for one a script can `wait for`. */
  type?: ArgType;
  description?: string;
  /** Any number of values, which depend on the arguments. */
  rest?: boolean;
  /** What its task gave: there is none with `--async true`. */
  waited?: boolean;
  /** In a smart block it is live when this argument is this word, so its name
   *  takes a `!`: the editor says so before the script runs. */
  live?: { arg: string; is: string };
}

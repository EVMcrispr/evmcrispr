import { outsideText } from "./format";

/** Why something failed, as an entry says it, whose title already names the
 *  work: without the "circom:prove: " it starts with. */
export function failureText(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return outsideText(message.replace(/^@?[a-z][\w.-]*(:[\w.-]+)?: /i, ""));
}

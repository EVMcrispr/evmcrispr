/**
 * Compile-time tests for the texts of an entry: one put together by hand
 * does not compile, as nothing cleaned it. `tsc` is the assertion.
 */
import type { Said } from "../../src/types";
import { type Words, words } from "../../src/utils/words";

declare function note<T extends string>(text: Words | Said<T>): void;
declare const symbol: string;
declare const either: "deposit" | "withdraw";

const CONSTANT = "Waiting for wallet…";

note("ok");
note(CONSTANT);
note(either);
note(`${either} it`);
note(words`${symbol} sent`);
note(words.or(symbol, "a token"));

// @ts-expect-error a string from somewhere
note(symbol);
// @ts-expect-error a string from somewhere, in a template
note(`${symbol} sent`);
// @ts-expect-error a number in a template
note(`${Math.random()} sent`);
// @ts-expect-error the stand-in is our own text too
words.or(undefined, symbol);

// The texts of a task: step titles, nouns, links and what a reading says.
declare const task: import("../../src/types").Task;
declare const action: import("../../src/types").Action;

task.plan([{ title: "sign" }, { title: words`send ${symbol}` }]);
// @ts-expect-error a step title from somewhere
task.plan([{ title: symbol }]);

task.send("approve", action, {
  noun: "approval",
  leaves: "The allowance stays",
});
// @ts-expect-error a noun from somewhere
task.send("approve", action, { noun: symbol });
// @ts-expect-error what stays, from somewhere
task.send("approve", action, { leaves: `${symbol} stays` });

task.link("Explorer", "https://example.com");
task.link(words`${symbol} on the explorer`, "https://example.com");
// @ts-expect-error a link label from somewhere
task.link(symbol, "https://example.com");

task.wait(["arrive"], { read: () => async () => ({ detail: "On its way" }) });
task.wait(1, {
  read: () => async () => ({ detail: words`On its way to ${symbol}` }),
});
// @ts-expect-error a step title of a wait, from somewhere
task.wait([symbol], { read: () => async () => ({ detail: "On its way" }) });
task.wait(1, {
  // @ts-expect-error what a reading says, put together by hand
  read: () => async () => ({ detail: `On its way to ${symbol}` }),
});

void task.until(["ready"], { read: () => async () => ({ detail: "Ready" }) });
// @ts-expect-error what a reading says, put together by hand
void task.until(1, { read: () => async () => ({ detail: `${symbol} ready` }) });

/** A reading written apart from the call says it with `words`. */
const apart = async (): Promise<import("../../src/types").Stage> => ({
  detail: words`Ready`,
});
const literal = async (): Promise<import("../../src/types").Stage> => ({
  // @ts-expect-error a literal needs the call to be known as one
  detail: "Ready",
});
task.wait(1, { read: () => apart });
void literal;

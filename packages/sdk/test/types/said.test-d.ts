/**
 * Compile-time tests for the texts of an entry: one put together by hand
 * does not compile, as nothing cleaned it. `tsc` is the assertion.
 */
import { type Phrase, phrase, type Said } from "../../src/utils/phrase";

declare function note<T extends string>(text: Phrase | Said<T>): void;
declare const symbol: string;
declare const either: "deposit" | "withdraw";

const CONSTANT = "Waiting for wallet…";

note("ok");
note(CONSTANT);
note(either);
note(`${either} it`);
note(phrase("$symbol sent", { symbol }));
note(phrase("Nothing to say"));
phrase("$first and $second_one.", { first: 1n, second_one: undefined });
phrase("A list: $items", { items: [symbol, phrase("ours")] });

// @ts-expect-error a string from somewhere
note(symbol);
// @ts-expect-error a string from somewhere, in a template
note(`${symbol} sent`);
// @ts-expect-error a number in a template
note(`${Math.random()} sent`);
// @ts-expect-error a value without a name in the text's list
note("$symbol sent");
// @ts-expect-error a value is missing
phrase("$symbol sent");
// @ts-expect-error a value is missing among others
phrase("$symbol sent to $account", { symbol });
// @ts-expect-error a name the text does not have
phrase("$symbol sent", { symbol, account: symbol });
// @ts-expect-error a name written wrong
phrase("$symbol sent", { symbl: symbol });
// @ts-expect-error a text put together by hand
phrase(`${symbol} sent to $account`, { account: symbol });
// @ts-expect-error a text from somewhere
phrase(symbol);
phrase("See `@bridges:status` (soon) and $5");
// @ts-expect-error a helper, which only a definition in EVML may call
phrase("Send @token:symbol($symbol)", { symbol });
// @ts-expect-error an object says nothing by itself
phrase("$symbol sent", { symbol: { symbol } });

// The texts of a task: step titles, nouns, links and what a reading says.
declare const task: import("../../src/types").Task;
declare const action: import("../../src/types").Action;

task.plan([{ title: "sign" }, { title: phrase("send $symbol", { symbol }) }]);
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
task.link(phrase("$symbol on the explorer", { symbol }), "https://example.com");
// @ts-expect-error a link label from somewhere
task.link(symbol, "https://example.com");

task.wait(["arrive"], { read: () => async () => ({ detail: "On its way" }) });
task.wait(1, {
  read: () => async () => ({
    detail: phrase("On its way to $symbol", { symbol }),
  }),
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

/** A reading written apart from the call says it with `phrase`. */
const apart = async (): Promise<import("../../src/types").Stage> => ({
  detail: phrase("Ready"),
});
const literal = async (): Promise<import("../../src/types").Stage> => ({
  // @ts-expect-error a literal needs the call to be known as one
  detail: "Ready",
});
task.wait(1, { read: () => apart });
void literal;

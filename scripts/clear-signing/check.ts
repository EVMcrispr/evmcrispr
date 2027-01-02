/**
 * Runs the tests of the registry of clear signing against our description of a
 * call. `bun scripts/clear-signing/check.ts <checkout of the registry>`
 */
import { readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { parseTransaction } from "viem";
import * as chains from "viem/chains";
import {
  AFTER,
  describeCall,
} from "../../packages/core/src/clear-signing/describe";
import type { CallFormat } from "../../packages/core/src/clear-signing/types";
import { compile } from "./compile";
import { readDescriptor } from "./registry";

const chainOf = (id: number) =>
  Object.values(chains).find((chain) => chain.id === id);

export interface Result {
  test: string;
  /** Why we do not describe it, by the format it uses. */
  unsupported?: string;
  /** What differs. */
  wrong?: string;
}

const UNSUPPORTED = new Set([
  "nftName",
  "calldata",
  "chainId",
  "interoperableAddressName",
]);

/** What we refuse on purpose, where the registry shows the plain number. */
const REFUSED: Record<string, string> = {
  "an unknown token": "unknown token",
  "a address is not a number": "an address as an amount",
};

/** What a format needs that we do not have. */
function lacking(
  format: CallFormat | undefined,
  definitions: any,
): string | undefined {
  const text = JSON.stringify(format);
  if (!format) return "no function";
  const all = (fields: any[]): any[] =>
    fields.flatMap((f) =>
      f.fields
        ? all(f.fields)
        : [f.$ref ? { ...definitions?.[f.$ref.split(".").at(-1)], ...f } : f],
    );
  const names = all(format.fields).flatMap((f) => [
    ...(UNSUPPORTED.has(f.format) ? [f.format] : []),
    ...(f.encryption ? ["encryption"] : []),
    ...(f.params?.encoding === "blockheight" ? ["blockheight"] : []),
    ...(f.params?.prefix ? ["prefix"] : []),
  ]);
  if (text.includes('"map"')) names.push("map");
  return names[0];
}

/** Without the address that we show with the symbol of a token. */
const bare = (text: string) => text.replace(/ \(0x[\da-fA-F]{40}\)/g, "");

export async function check(root: string): Promise<Result[]> {
  const results: Result[] = [];
  const files = readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter(
      (f) =>
        /testsv2\/calldata[^/]*\.json$/.test(f) && !f.includes("node_modules"),
    )
    .sort();
  for (const file of files) {
    const {
      descriptor,
      tests,
      dataProvider = {},
    } = JSON.parse(readFileSync(join(root, file), "utf8"));
    const compiled = compile(
      readDescriptor(
        root,
        relative(root, resolve(root, dirname(file), descriptor)),
      ),
    );
    const tokens = new Map(
      Object.entries<any>(dataProvider.tokens ?? {}).map(([address, token]) => [
        address.toLowerCase(),
        token,
      ]),
    );
    for (const { description, rawTx, from, expected } of tests) {
      const test = `${basename(file)}: ${description}`;
      const tx = parseTransaction(rawTx);
      const chainId = tx.chainId ?? 1;
      let reason = "";
      const got = await describeCall(
        compiled,
        { chainId, to: tx.to!, from, value: tx.value, data: tx.data ?? "0x" },
        {
          token: async (_, address) => tokens.get(address.toLowerCase()),
          native: (id) => chainOf(id)?.nativeCurrency,
        },
        (why) => {
          reason = why;
        },
      );
      if (!got) {
        const why =
          REFUSED[reason] ??
          lacking(
            compiled.formats[(tx.data ?? "0x").slice(0, 10)],
            compiled.definitions,
          );
        results.push(
          why
            ? { test, unsupported: why }
            : { test, wrong: `not described: ${reason}` },
        );
        continue;
      }
      // We show addresses where a wallet may show a name it has for them.
      const known = Object.fromEntries(
        Object.entries<string>({
          ...dataProvider.addressNames,
          ...dataProvider.ensNames,
        }).map(([address, name]) => [address.toLowerCase(), name]),
      );
      const nameless = (value: unknown, i: number) => {
        const ours = got.fields[i]?.value ?? "";
        return known[ours.toLowerCase()] === value ? ours : value;
      };
      const theirs = expected.fields.map(
        (f: any, i: number) => `${f.label}: ${nameless(f.value, i)}`,
      );
      const ours = got.fields
        .filter(({ label }) => label !== AFTER)
        .map((f) => `${f.label}: ${bare(f.value)}`);
      const wrong =
        got.intent !== expected.intent
          ? `${got.intent} / ${expected.intent}`
          : theirs.join("\n") !== ours.join("\n")
            ? `${ours.join(" | ")}\n   / ${theirs.join(" | ")}`
            : expected.interpolatedIntent !== undefined &&
                !Object.keys(known).length &&
                bare(got.sentence ?? got.intent) !== expected.interpolatedIntent
              ? `${got.sentence}\n   / ${expected.interpolatedIntent}`
              : undefined;
      results.push(wrong ? { test, wrong } : { test });
    }
  }
  return results;
}

if (import.meta.main) {
  const results = await check(resolve(process.argv[2]));
  const count = (of: (r: Result) => unknown) => results.filter(of).length;
  const why = new Map<string, number>();
  for (const { unsupported } of results)
    if (unsupported) why.set(unsupported, (why.get(unsupported) ?? 0) + 1);
  for (const { test, wrong } of results
    .filter((r) => r.wrong)
    .slice(0, Number(process.argv[3] ?? 40)))
    console.log(`${test}\n   ${wrong}`);
  console.log(
    `${count((r) => !r.wrong && !r.unsupported)} as expected, ${count((r) => r.unsupported)} not supported (${[...why].map(([k, n]) => `${k} ${n}`).join(", ")}), ${count((r) => r.wrong)} differ`,
  );
}

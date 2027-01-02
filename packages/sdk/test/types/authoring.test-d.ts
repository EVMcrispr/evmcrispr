import type { Live } from "../../src/onchain/smart-types";
import type { Node } from "../../src/types";
import { defineCommand } from "../../src/utils/defineCommand";
import { defineHelper } from "../../src/utils/defineHelper";
import type { Num } from "../../src/utils/Num";
import type { Address, Bytes, Data, Text } from "../../src/utils/value";

defineCommand({
  name: "sample",
  args: [
    { name: "to", type: "address" },
    { name: "amount", type: "number", runtime: true },
    { name: "tail", type: "any", rest: true },
  ],
  opts: [
    { name: "dry", type: "bool" },
    { name: "salt", type: "bytes32" },
  ],
  async run(_, args, { opts }) {
    const to: Address = args.to;
    const amount: Num | Text | Live<Num> = args.amount;
    const tail: Data[] = args.tail;
    const dry: boolean | undefined = opts.dry;
    const salt: Bytes | undefined = opts.salt;
    // @ts-expect-error Argument names come from declarations.
    void args.ammount;
    // @ts-expect-error Unknown options cannot be read.
    void opts.other;
    // @ts-expect-error The value might be live.
    const fixed: Num = args.amount;
    // @ts-expect-error Host addresses are primitives.
    const hex: import("viem").Address = to;
    void [amount, tail, dry, salt, fixed, hex];
  },
});

defineHelper({
  name: "choose",
  returnType: "any",
  args: [
    { name: "input", type: ["string", "bytes"] },
    { name: "callback", type: "helper" },
    { name: "fallback", type: "any", lazy: true, optional: true },
  ],
  async run(_, { input, callback, fallback }) {
    const value: Text | Bytes | Address | Num = input;
    const node: Node | undefined = fallback;
    // @ts-expect-error A union need not be text.
    const onlyText: Text = input;
    // @ts-expect-error Callbacks accept data.
    await callback("raw");
    void [node, onlyText];
    return callback(value);
  },
});

defineHelper({
  name: "bad",
  returnType: "number",
  args: [],
  // @ts-expect-error Number helpers return Num.
  async run() {
    return "17";
  },
});

import { defineReadHelper } from "../../src/onchain/read-helper";
import { defineValueHelper, type Expression } from "../../src/onchain/value";

defineValueHelper({
  name: "market",
  args: [
    { name: "contract", type: "address" },
    { name: "market", type: "string", optional: true },
  ],
  fixed: ["market"],
  value({ contract, market, ...rest }) {
    const target: Expression = contract;
    const choice: Text | undefined = market;
    // @ts-expect-error A misspelled field is not an argument.
    void rest.markte;
    // @ts-expect-error The value of the contract might only be known later.
    void contract.value;
    // @ts-expect-error Optional fixed arguments can be absent.
    void market.value;
    void choice;
    return target;
  },
  show(result) {
    // @ts-expect-error A computed value has to be narrowed.
    return result.unchecked;
  },
});
defineReadHelper({
  name: "balance",
  args: [{ name: "account", type: "address" }],
  read: {
    abi: [],
    function: "balanceOf",
    // @ts-expect-error A target must name a declared argument.
    on: "acount",
    // @ts-expect-error A read cannot take a nonexistent argument.
    args: ["owner"],
    // @ts-expect-error A default must be for a declared field.
    defaults: { owner: true },
    resolve: {
      account(value) {
        const address: string = value;
        // @ts-expect-error The resolver receives the native address.
        void value.kind;
        return address;
      },
      // @ts-expect-error A resolver cannot name a nonexistent field.
      owner: () => true,
    },
  },
});

defineValueHelper({
  name: "variadic",
  // @ts-expect-error A declarative helper binds exactly one node per field.
  args: [{ name: "items", type: "address", rest: true }],
  value: () => true,
});

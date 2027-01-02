import type { Action } from "@evmcrispr/sdk";
import { defineCommand, encodeAction, phrase, unwrap } from "@evmcrispr/sdk";
import type Ens from "..";
import { v2Name, v2Resolver } from "../ethRegistry";
import { dnsName, SET_TEXT } from "../permissionedResolver";
import { assertSupportedChain, getNode, getRegistryResolver } from "../utils";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "set-text",
  description: "Set a text record on an ENS name.",
  args: [
    { name: "name", type: "string", description: "ENS name (e.g. mydao.eth)" },
    {
      name: "key",
      runtime: true,
      type: "string",
      description: 'Text record key (e.g. "url", "com.twitter")',
    },
    {
      name: "value",
      runtime: true,
      type: "string",
      description: "Text record value",
    },
  ],
  async run(
    module: Ens,
    { name: { value: name }, key: keyArg, value: valueArg },
    { report },
  ) {
    const key = unwrap(keyArg);
    const value = unwrap(valueArg);

    const chainId = await module.getChainId();
    assertSupportedChain(chainId);
    const client = await module.getClient();
    const v2 = await v2Name(client, chainId, name);
    const send = (actions: Action | Action[]) =>
      report
        .task(
          phrase("Set the text record $record of $name", { record: key, name }),
        )
        .send("set the record", actions, { noun: "change" });

    if (v2) {
      const resolver = v2Resolver(name, v2);
      return send(
        encodeAction(resolver, SET_TEXT, [dnsName(name), key, value]),
      );
    }
    const node = getNode(name);
    const resolver = await getRegistryResolver(client, chainId, node, name);
    return send(
      encodeAction(resolver, "setText(bytes32,string,string)", [
        node,
        key,
        value,
      ]),
    );
  },
});

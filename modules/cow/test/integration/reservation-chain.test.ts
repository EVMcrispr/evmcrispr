import "../setup";
import { expect, it } from "bun:test";
import { getTransports } from "@evmcrispr/test-utils";
import { evml, Interpreter } from "@evmcrispr/test-utils/evml";
import { GNO, WXDAI } from "../fixtures";

const RELAYER = "0xC92E8bdf79f0507f65a392b0ab4667716BFE0110";

it("an order that ends while the script is on another chain frees its allowance", async () => {
  const printed: string[] = [];
  const evm = new Interpreter(evml.registry, {
    account: "0x1111111111111111111111111111111111111111",
    transports: getTransports(),
    onOutput: (line: string) => printed.push(line),
  });
  evm.switchChainId(100);
  const sell = (amount: string, name: string) =>
    `cow:sell ${amount} ${WXDAI} to ${GNO} --min 5e17 --allowance exact --async true => [${name}]`;
  await evm.interpret(`load sim
load cow
sim:fork --using revm (
  sim:set-balance @me 1000e18
  exec ${WXDAI} "deposit()" --value 500e18
  ${sell("100e18", "$a")}
  switch mainnet
  sim:trigger $a cancel
  switch gnosis
  ${sell("200e18", "$b")}
  print @get(${WXDAI} "allowance(address,address)(uint256)" @me ${RELAYER})
)`);
  expect(printed.at(-1)).toBe(String(200n * 10n ** 18n));
}, 120_000);

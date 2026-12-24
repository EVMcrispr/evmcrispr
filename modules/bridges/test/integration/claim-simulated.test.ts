import "../setup";
import { afterAll, beforeEach, describe, it } from "bun:test";
import { expect, getTransports, resetAnvil } from "@evmcrispr/test-utils";
import { evml, Interpreter } from "@evmcrispr/test-utils/evml";
import { type Hex, keccak256, numberToHex, slice } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base, mainnet } from "viem/chains";
import { addressToBytes32 } from "../../src/adapters/lib/cctpMessage";
import { CCTP_MESSAGE_TRANSMITTER, CCTP_TOKEN_MESSENGER } from "../fixtures";
import {
  ACCOUNT,
  AMOUNT,
  ATTESTED_MESSAGE,
  BURN_HASH,
  claimTransports,
} from "../fixtures/cctp-transfer";
import { irisState } from "../fixtures/msw-handlers";

const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const rejection = (run: Promise<unknown>): Promise<Error> =>
  run.then(
    () => {
      throw new Error("expected it to fail");
    },
    (err: Error) => err,
  );
/** Stands for Circle's: the fork is told to trust it. */
const attester = privateKeyToAccount(keccak256("0x1234"));

/** The burn's message between the real token messengers, with a nonce no
 *  transfer has, whose attestation expires at `expirationBlock`. */
const message = (expirationBlock = 0n): Hex => {
  const messenger = addressToBytes32(CCTP_TOKEN_MESSENGER).slice(2);
  const hex = [
    slice(ATTESTED_MESSAGE, 0, 12),
    keccak256("0x5678"),
    `0x${messenger}${messenger}`,
    slice(ATTESTED_MESSAGE, 108),
    numberToHex(expirationBlock, { size: 32 }),
  ];
  return `0x${hex.map((part) => part.slice(2)).join("")}`;
};

/**
 * A transfer that was really sent (its burn is on a stub of Ethereum) and is
 * claimed in a simulation: the real transmitter of a Base fork checks the
 * attestation and mints.
 */
describe("Bridges > claim inside sim:fork", () => {
  beforeEach(() => irisState.reset());
  afterAll(async () => {
    await resetAnvil();
  });

  const run = (script: string) => {
    const evm = new Interpreter(evml.registry, {
      account: ACCOUNT,
      transports: {
        ...getTransports(),
        [mainnet.id]: claimTransports(0n)[mainnet.id],
      },
    });
    evm.switchChainId(base.id);
    return evm.interpret(`load sim\nload bridges\n${script}`);
  };
  const attested = async (expirationBlock?: bigint) => {
    const signed = message(expirationBlock);
    irisState.messages = [
      {
        status: "complete",
        message: signed,
        attestation: await attester.sign({ hash: keccak256(signed) }),
      },
    ];
  };

  it("mints a transfer that was sent before the simulation", async () => {
    await attested();
    await run(`set $transmitter ${CCTP_MESSAGE_TRANSMITTER}
set $manager $transmitter::{attesterManager()(address)}
sim:fork --using anvil (
  sim:set-balance $manager 1e18
  sim:set-balance @me 1e18
  switch base --as $manager (
    exec $transmitter "enableAttester(address)" ${attester.address}
    exec $transmitter "setSignatureThreshold(uint256)" 1
  )
  set $before @get(${USDC_BASE} "balanceOf(address)(uint256)" ${ACCOUNT})
  set $expected @num($before + ${AMOUNT})
  bridges:claim ${BURN_HASH} --from-chain mainnet
  sim:expect @bool(@get(${USDC_BASE} "balanceOf(address)(uint256)" ${ACCOUNT}) == $expected)
)`);
  }, 120_000);

  it("does not ask Circle to sign an expired attestation again", async () => {
    await attested(1n);
    const asked: string[] = [];
    const { fetch } = globalThis;
    globalThis.fetch = Object.assign(
      (...args: Parameters<typeof fetch>) => {
        const [url] = args;
        if (String(url).includes("/reattest/")) asked.push(String(url));
        return fetch(...args);
      },
      { preconnect: fetch.preconnect },
    );
    try {
      const error = await rejection(
        run(`sim:fork --using anvil (
  bridges:claim ${BURN_HASH} --from-chain mainnet
)`),
      );
      expect(error.message).to.include("Claim it outside the simulation");
    } finally {
      globalThis.fetch = fetch;
    }
    expect(asked).to.eql([]);
  }, 120_000);
});

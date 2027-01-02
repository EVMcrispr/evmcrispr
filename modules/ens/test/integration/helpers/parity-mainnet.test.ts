import "../../setup";
import { afterAll, beforeAll } from "bun:test";
import { decode, getCodec } from "@ensdomains/content-hash";
import { address, Num } from "@evmcrispr/sdk";
import { expect, resetAnvil } from "@evmcrispr/test-utils";
import {
  describeParity,
  getMainnetForkTransports,
} from "@evmcrispr/test-utils/onchain";
import {
  createPublicClient,
  createTestClient,
  http,
  namehash,
  type PublicClient,
  parseAbi,
  walletActions,
  zeroAddress,
} from "viem";
import { mainnet } from "viem/chains";
import { anvilUrl } from "../../../../../scripts/anvil-config";
import { helpers } from "../../../src/_generated";
import { nameWrapperMap, registryMap } from "../../../src/addresses";
import { decodeFuses } from "../../../src/fuses";
import { getWrappedData } from "../../../src/utils";

/**
 * @ens by value, on a mainnet fork.
 *
 * The on-chain faces refuse anywhere but chain 1, so this is the only place
 * they can be compared at all — and it is worth comparing, because the plain
 * faces resolve through a dedicated mainnet client while the `!` faces
 * staticcall the registry, two genuinely different routes to the same answer.
 *
 * Both faces are pointed at the SAME node: without the transport override the
 * off-chain side would read DRPC at head while the on-chain side reads the
 * fork, and any name whose record changed between the two would look like a
 * parity bug.
 */

const NAME = "vitalik.eth";
/** A name registered on ENSv2 (with years left; its owner and records are
 *  read live by both faces, never pinned). */
const V2_LABEL = "opensystem";
const V2_NAME = `${V2_LABEL}.eth`;
/** A wrapped name that stays wrapped: CANNOT_UNWRAP is burned, it expires in
 *  2039, and the NameWrapper has no upgrade contract, so neither its owner nor
 *  a migration can take it out (jefflau.eth, which burned nothing, was). */
const WRAPPED = "dnaholdings.eth";
/** vitalik.eth's forward-consistent reverse record. */
const VITALIK_ADDR = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
/** Anvil account #0 — no reverse record on mainnet. */
const NO_REVERSE = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
/** Registered by nobody, so its resolver is the zero address. */
const UNREGISTERED = "this-name-is-not-registered-xyz.eth";
/** Every name under cb.id is answered by its server, also one nobody has. */
const ON_SERVER = "evmcrispr-test.cb.id";
const client = createPublicClient({
  chain: mainnet,
  transport: http(anvilUrl()),
}) as PublicClient;

beforeAll(async () => {
  // Point the shared anvil at mainnet; ENS lives nowhere else.
  await resetAnvil(1);
}, 60_000);

afterAll(async () => {
  // Restore the pinned gnosis fork for whatever runs next in this package.
  await resetAnvil();
}, 60_000);

describeParity("@ens", {
  module: "ens",
  helpers,
  chainId: mainnet.id,
  transports: getMainnetForkTransports(),
  client,
  cases: [
    {
      name: "owner of a registered name",
      run: `@ens:owner(${NAME})`,
      compile: `@ens:owner!(${NAME})`,
    },
    {
      name: "owner of an ENSv2 name, read on ENSv2 by both faces",
      run: `@ens:owner(${V2_NAME})`,
      compile: `@ens:owner!(${V2_NAME})`,
    },
    {
      name: "expiry of an ENSv2 name, read on ENSv2 by both faces",
      run: `@ens:expiry(${V2_NAME})`,
      compile: `@ens:expiry!(${V2_NAME})`,
    },
    {
      name: "resolver of an ENSv2 name, read on ENSv2 by both faces",
      run: `@ens:resolver(${V2_NAME})`,
      compile: `@ens:resolver!(${V2_NAME})`,
    },
    {
      name: "addr of an ENSv2 name, through the Universal Resolver",
      run: `@ens:addr(${V2_NAME})`,
      compile: `@ens:addr!(${V2_NAME})`,
    },
    {
      name: "resolver of a registered name",
      run: `@ens:resolver(${NAME})`,
      compile: `@ens:resolver!(${NAME})`,
    },
    {
      name: "addr resolves a name to an address",
      run: `@ens:addr(${NAME})`,
      compile: `@ens:addr!(${NAME})`,
    },
    {
      name: "expiry of a registered .eth name",
      run: `@ens:expiry(${NAME})`,
      compile: `@ens:expiry!(${NAME})`,
    },
    {
      name: "available is false for a registered name",
      run: `@ens:available(${NAME})`,
      compile: `@ens:available!(${NAME})`,
    },
    {
      name: "text record of a name that has it",
      run: `@ens:text(${NAME} url)`,
      compile: `@ens:text!(${NAME} url)`,
    },
    {
      // An unregistered name has no resolver: the plain face errors, the
      // on-chain cond falls back to the empty string.
      name: "text of an unresolvable name: plain errors, face reads empty",
      run: `@ens:text(${UNREGISTERED} url)`,
      compile: `@ens:text!(${UNREGISTERED} url)`,
      runThrows: /no text record/,
    },
    // Only .eth names are on ENSv2: another name of the same label is not it.
    ...[
      ["owner", /no owner found/],
      ["expiry", /not a second-level/],
      ["resolver", /no resolver found/],
    ].map(([helper, runThrows]) => ({
      name: `${helper} of a name that is not .eth`,
      run: `@ens:${helper}(${V2_LABEL}.com)`,
      compile: `@ens:${helper}!(${V2_LABEL}.com)`,
      runThrows: runThrows as RegExp,
      resolvesTo: helper === "expiry" ? Num(0) : address(zeroAddress),
    })),
    // A record kept on a server would read as if it were not set.
    ...[
      ["addr", ON_SERVER],
      ["text", `${ON_SERVER} url`],
      ["contenthash.of", ON_SERVER],
    ].map(([helper, args]) => ({
      name: `${helper} refuses a name whose records are on a server`,
      run: `@ens:${helper}(${args})`,
      compile: `@ens:${helper}!(${args})`,
      refuses: new RegExp(`on a server.*use @ens:${helper},`),
    })),
    {
      // vitalik.eth's reverse record forward-resolves consistently, so the
      // face's skipped forward check is invisible here.
      name: "name reverse-resolves a consistent primary name",
      run: `@ens:name(${VITALIK_ADDR})`,
      compile: `@ens:name!(${VITALIK_ADDR})`,
    },
    {
      name: "name of an address with no reverse record: plain errors, face reads empty",
      run: `@ens:name(${NO_REVERSE})`,
      compile: `@ens:name!(${NO_REVERSE})`,
      runThrows: /no primary ENS name/,
    },
    {
      name: "fuses.of reads the raw bitmap where plain decodes names",
      run: `@ens:fuses.of(${WRAPPED})`,
      compile: `@ens:fuses.of!(${WRAPPED})`,
      helper: "fuses.of",
      diverges: {
        reason: "raw uint32 bitmap vs decoded fuse names",
        expect: (run, chain) => {
          if (!(chain instanceof Num))
            throw new Error("expected a fuse bitmap");
          expect(run).to.deep.equal(
            decodeFuses(Number(chain.toBigInt())).map((value) => ({
              kind: "Text",
              value,
            })),
          );
        },
      },
    },
    {
      name: "fuses.of of an unwrapped name: plain errors, face reads 0",
      run: `@ens:fuses.of(${NAME})`,
      compile: `@ens:fuses.of!(${NAME})`,
      runThrows: /is not wrapped/,
      resolvesTo: Num(0),
    },
    {
      name: "fuses.of of an ENSv2 name: neither face reads the wrapper",
      run: `@ens:fuses.of(${V2_NAME})`,
      compile: `@ens:fuses.of!(${V2_NAME})`,
      refuses: /has roles, not fuses/,
    },
    {
      name: "contenthash.of reads raw multicodec bytes where plain decodes a URI",
      run: `@ens:contenthash.of(${NAME})`,
      compile: `@ens:contenthash.of!(${NAME})`,
      helper: "contenthash.of",
      diverges: {
        reason: "raw encoded content hash bytes vs decoded URI",
        expect: (run, chain) => {
          if (
            typeof chain !== "object" ||
            !("kind" in chain) ||
            chain.kind !== "Bytes"
          )
            throw new Error("expected encoded bytes");
          const encoded = chain.value.slice(2);
          expect(run).to.deep.equal({
            kind: "Text",
            value: `${getCodec(encoded)}://${decode(encoded)}`,
          });
        },
      },
    },
    {
      name: "contenthash of an unresolvable name: plain errors, face reads empty bytes",
      run: `@ens:contenthash.of(${UNREGISTERED})`,
      compile: `@ens:contenthash.of!(${UNREGISTERED})`,
      runThrows: /no content hash|no resolver/,
    },
  ],
});

const WRAPPER = nameWrapperMap.get(mainnet.id)!;
const node = namehash(WRAPPED);

// The wrapper clears the owner of a name that leaves it, and not its fuses.
describeParity("@ens:fuses.of after a name leaves the wrapper", {
  module: "ens",
  helpers,
  chainId: mainnet.id,
  transports: getMainnetForkTransports(),
  client,
  setup: async () => {
    const test = createTestClient({
      mode: "anvil",
      chain: mainnet,
      transport: http(anvilUrl()),
    }).extend(walletActions);
    await test.impersonateAccount({ address: WRAPPER });
    await test.setBalance({ address: WRAPPER, value: 10n ** 18n });
    const registry = registryMap.get(mainnet.id)!;
    const hash = await test.writeContract({
      account: WRAPPER,
      address: registry,
      abi: parseAbi(["function setOwner(bytes32 node, address owner)"]),
      functionName: "setOwner",
      args: [node, NO_REVERSE],
    });
    await client.waitForTransactionReceipt({ hash });
    const { fuses } = await getWrappedData(client, mainnet.id, node);
    expect(fuses).to.be.greaterThan(0);
  },
  cases: [
    {
      name: "plain errors, and the face reads 0",
      run: `@ens:fuses.of(${WRAPPED})`,
      compile: `@ens:fuses.of!(${WRAPPED})`,
      runThrows: /is not wrapped/,
      resolvesTo: Num(0),
    },
  ],
});

# What each transaction does: clear signing, or its ABI decoded

Status: built on `evml-v1`, 2026-12-30.

## What it is for

A box says what a command does: "Call repay on 0x8787…", or the comment above its `def`.
The registry of ERC-7730 has files, descriptors, that say how to show the calls of a
contract.

Each transaction gets a second box with what it does. **If there is clear signing for it,
that is shown. If not, its ABI is decoded.**

```
Call repay on 0x8787…
  1. make the call

Repay loan · Aave DAO, clear signing registry
  Amount to repay     997 USDC (0xA0b8…eB48)
  Interest rate mode  variable
  For debt holder     0x2c62…b672
```

```
Call setFee on 0x2222…
  1. make the call

setFee(uint256,address) on 0x2222…
  uint256  300
  address  0x3333…
```

The box is **optional and experimental**: off unless it is switched on, and while it is
off nothing is read or asked. The boxes of the commands are the same with it and
without it. It works for any script, whatever the language of its modules.

Not part of it: showing our own titles in the wallet (no way was found for an app to give
the wallet a descriptor), typed data to sign, and writing descriptors.

## What the registry has

Measured on its commit `7886370` (2026-12-30):

| | |
|---|---|
| Addresses described, for calls | 2,332, of which 838 on Ethereum |
| Files they use | 821, from 109 projects; 369 are of Morpho |
| Functions described | 5,462, of which 1,900 have a sentence; the rest have a name and a list |
| Files signed by an auditor | 29 of the 821, all by the same auditor |
| Size of what is needed | 3.3 MB, 225 kB compressed |
| Licence | CC0 |

Found: the pool of Aave v3, a router of Uniswap, Permit2, stETH, WETH, Safe 1.4.1. Not
found: USDC, the settlement of CoW, Comet, sDAI on Gnosis. Plain tokens are left out by
rule: wallets describe them by themselves.

## Where they come from

**A copy of the registry ships with EVMcrispr** (decided by the owner for the first
version).

- **CG1** `scripts/clear-signing-copy.ts` takes a checkout of the registry, joins each file
  with those it includes, keeps what is needed and writes
  `packages/core/src/clear-signing/_registry.ts`: one compressed file, with the commit and
  the version of its format in it. The same commit always gives the same file.
- **CG2** The script runs the tests of the registry first, and writes nothing if one
  differs that uses only what we support.
- **CG3** It is 237 kB, in a file of its own that is loaded the first time a transaction is
  described. Without the details switched on, it is not loaded.
- **CG4** A script never fails for this. If the copy cannot be read, the ABI is decoded.
- **CG5** Nobody learns which contracts a script calls: nothing is asked of a third party.
- **CG6** New descriptions come with a release of EVMcrispr. A person looks at what changed
  when the file is made again.

Considered, and left for later: the file on IPFS, where the `contenthash` of
`clearsigning.evmcrispr.eth` says, so that it changes without a release. Whoever controls
the name would control the words that every user reads.

## Rules

- **CL1** A descriptor is used for its exact chain and address, and for a function it has.
  Not for a proxy or a contract made by a factory that it does not list.
- **CL2** **It adds a box and changes no other.** The box of the command, with its title,
  its values and its steps, is as it would be without it. So are the warnings before
  signing: an approval without limit is warned of even if the descriptor calls it
  "Sign in".
- **CL3** It says who describes it: the registry checks form and does a basic review, and
  does not vouch for what a file says. The name is the one the file gives its owner.
- **CL4** All or nothing. If a value cannot be decoded (V22), a path does not exist, or a
  format is not one of CL5, the descriptor is not used and the ABI is decoded.
- **CL5** Formats: `raw`, `amount`, `tokenAmount`, `addressName`, `date`, `duration`,
  `unit`, `enum`, `tokenTicker`. Not yet `nftName`, `calldata`, `chainId` and the
  encrypted ones.
- **CL6** Texts of a descriptor and symbols of tokens are cleaned and shown as plain text.
  They cannot hold a link.
- **CL7** With a sentence, the sentence is the title of this box, and the fields it does
  not name are listed. Without one, the title is the name (`intent`) and all fields are
  listed. A field that the file marks as hidden is not listed.
- **CL8** One box for each transaction, below the box of the command that makes it, of
  `exec` or of another command. The runtime draws it: a command knows nothing of it. It
  has no steps and no state, as it only describes.
- **CL9** A call of a smart batch with a value known only when it runs, or to a contract
  known only then, has its ABI shown, and that value is "a value known when it runs".
- **CL10** Plain tokens have their ABI decoded: the registry leaves them out.
- **CL11** Reading the symbol and the decimals of a token is the only thing asked of the
  chain. The box is waited for three seconds at most, as titles are, so that it is there
  before the wallet asks. After that, the ABI is decoded.
- **CL12** Bytes after the arguments of a call, which many add to say who made it, are listed
  as "Data after the arguments". Data that is not the encoding of its arguments is not
  described.
- **CL13** The symbol of a token is what the token calls itself, so its address always goes
  with it.
- **CL14** What is sent with the call is always listed, also when the descriptor leaves it
  out or has a word for it.
- **CL15** A delegatecall is never described by the registry, and its box says that it is one.

### The ABI decoded

- **AB1** The function is the one the call was written with: the signature of an `exec`, or
  the one a command gives to `encodeAction`, which already keeps it. Nobody is asked.
- **AB2** What is shown is decoded from the data that is sent, with that function, and not
  copied from the arguments of the command. So it says what is signed.
- **AB3** Each argument has its name if the signature has names, and its type if not:
  `"setFee(uint256 fee, address to)"` shows "fee" and "to". Values are shown as they are:
  an address is a chip, a number is whole, and nothing is taken for an amount. Only what
  is longer than 2,000 characters is cut, and says how long it is.
- **AB4** A call that a command encodes in another way, or copies, has no known function. The box says
  so, with the selector and the data. It is not looked up by its selector, as the editor's
  preview does: two functions can share one, and it asks a third party.
- **AB5** The ether sent is listed when there is some. A transaction without data is
  "Send 1 ETH to 0x3333…", and one without a target is "Deploy a contract".

## Signatures of auditors

ERC-8176, a draft, says how an auditor signs a descriptor. All 34 signatures in the
registry are correct, and two of them were checked against the content of their files. We
could check them when the copy is made.

They are not required, and not shown, for now: with 29 files a "signed" mark would say
little, and its absence would look like a warning. CL2 is what protects the user. It is
looked at again when a good part of the registry is signed.

## Where it is

- `packages/core/src/clear-signing/`: `describe.ts` and `paths.ts` read a descriptor,
  `details.ts` gives what each call of an action does (`actionDetails`), `names.ts` reads
  tokens, `registry.ts` loads the copy.
- The interpreter draws the box when `EvmlConfig.details` is on. The review and a paused run
  of the terminal show the same below the call (`TransactionDetails.tsx`). An action that
  goes to another thread takes the signature it was written with (`written`), for review
  only.
- It is switched on in the menu of a script in the terminal, for every script of that
  browser, and with `evmcrispr run --details`.
- `scripts/clear-signing/check.ts` runs the 6,015 tests of the registry: 5,578 are as
  expected. The other 437 are not supported: `nftName` 232, `calldata` 119, tokens without
  known decimals 25, `chainId` 23, `map` 23, encrypted 12, an address shown as an amount 3.
  Where a wallet shows a name for an address, we show the address.

## Risks

- A wrong descriptor is a box with wrong words, and then the ABI is not shown. CL2 and CL3
  limit it, and do not remove it.
- A script with many calls has twice the boxes. It is one reason to have it optional.
- ERC-7730 is a draft and has changed its version already. The copy has one version, and a
  file of another is left out.
- 237 kB more to load, only for who switches it on.

## Decided

- For the first version the copy ships with EVMcrispr. The `contenthash` of
  `clearsigning.evmcrispr.eth` is not needed.
- The registry has a box of its own, optional and experimental. The comment above a `def`
  is still the title of the box of the command.
- With clear signing for a transaction, that is shown. Without it, its ABI is decoded.
- Unsigned descriptors are used, with the name of who describes the call.

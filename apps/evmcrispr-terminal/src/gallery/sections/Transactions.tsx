import {
  Console,
  type ConsoleItem,
  EntryCard,
  EntryLine,
} from "@evmcrispr/editor";
import type { Step } from "@evmcrispr/sdk";
import type { Entry, EntryState } from "@evmcrispr/sdk/host";
import { Badge, Button, Card, Time } from "@repo/ui";
import { useState } from "react";
import { Both, Example, Section } from "../kit";

const NOW_MS = Date.now();
const NOW = Math.floor(NOW_MS / 1000);
const TX = "https://gnosisscan.io/tx/0x8f3c";
const ORDER = "https://explorer.cow.fi/gc/orders/0x51d2";

const box = (
  id: string,
  state: EntryState,
  title: string,
  detail: string | undefined,
  more: Partial<Entry> = {},
): Entry => ({
  id,
  state,
  severity: state === "failed" ? "error" : "info",
  permanent: true,
  title,
  detail,
  ...more,
});

/** An entry with nothing but its text: a line. */
const line = (id: string, title: string, more: Partial<Entry> = {}): Entry => ({
  id,
  title,
  state: "done",
  severity: "info",
  permanent: true,
  ...more,
});

const TRANSFER = "Transfer 2,500 WXDAI to grants.eth";

const PENDING = box("pending", "active", TRANSFER, "Waiting for wallet…");
const DECLINED = box("declined", "active", TRANSFER, "Declined in wallet");
const PAUSED = box("paused", "active", TRANSFER, "Paused");
const EXECUTED = box("executed", "done", TRANSFER, "Confirmed", {
  links: { Transaction: TX },
  history: ["Waiting for wallet…"],
});
const FAILED = box("failed", "failed", "Swap 250 WXDAI for GNO", "Reverted", {
  links: { Transaction: TX },
  history: ["Waiting for wallet…"],
});
const UNKNOWN = box(
  "unknown",
  "stopped",
  "Approve 250 WXDAI to the router",
  "Sent; outcome unknown",
  { links: { Transaction: TX } },
);
const SIMULATED = box("simulated", "done", TRANSFER, "Confirmed", {
  simulated: true,
});

const SWAP = "Swap 100 USDC → WETH";
const SAFE = "0x59c2b4f0a6d1e83c7f95a0b2d4e6f8091a2b7ba9";
const HASH =
  "0x7c1e5a90b3d2f4c6e8091a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d09ab";

const STEPS = [
  box(
    "step-1",
    "active",
    SWAP,
    "1 of 2, approve 100 USDC: waiting for wallet…",
    {
      steps: [{ state: "active" }, { state: "pending" }],
    },
  ),
  box("step-2", "active", SWAP, "2 of 2, swap: waiting for wallet…", {
    steps: [{ state: "done", href: TX }, { state: "active" }],
    links: { Approval: TX },
  }),
  box("step-done", "done", SWAP, "Confirmed in block 24031877", {
    steps: [
      { state: "done", href: TX },
      { state: "done", href: TX },
    ],
    links: { Approval: TX, Swap: TX },
  }),
  box("step-failed", "failed", SWAP, "The swap reverted. The allowance stays", {
    steps: [{ state: "done", href: TX }, { state: "pending" }],
    links: { Approval: TX, Swap: TX },
  }),
];

const HEXES = [
  box("hex-title", "active", `Deploy Safe ${SAFE}`, "Waiting for wallet…"),
  box("hex-sent", "active", `Transaction to ${SAFE}`, `Sent ${HASH}`),
];

const PROVE = "Prove transfer with Circom";
const PROOFS = [
  box("prove-1", "active", PROVE, "Fetching the circuit artifacts", {
    steps: [{ state: "active", fill: 0.45 }, { state: "pending" }],
  }),
  box(
    "prove-2",
    "active",
    PROVE,
    "Generating the proof. Large circuits take a while",
    {
      steps: [{ state: "done" }, { state: "active" }],
    },
  ),
  box("prove-done", "done", PROVE, "Proof generated with 3 public signals", {
    steps: [{ state: "done" }, { state: "done" }],
  }),
  box(
    "prove-failed",
    "failed",
    "Prove transfer with Noir",
    "The inputs do not satisfy the circuit",
    {
      steps: [{ state: "done" }, { state: "active" }],
    },
  ),
];

const ASSERTS = [
  "@token:balance!(USDC grants.eth) >= 600",
  "$safe::!{getThreshold()(uint256)} == 3",
  `@acl:owner!(${SAFE}) == @me`,
];
const passed = (titles: string[]) =>
  titles.map((title): Step => ({ state: "done", title, code: true }));
const ASSERTIONS = [
  box("assert-live", "active", "Assertions", "Checking", {
    listed: true,
    steps: [
      ...passed(ASSERTS.slice(0, 2)),
      { state: "active", title: ASSERTS[2], code: true },
    ],
  }),
  box("assert-done", "done", "Assertions", "3 passed", {
    listed: true,
    steps: passed(ASSERTS),
  }),
  box("assert-one", "done", "Assertions", "1 passed", {
    listed: true,
    steps: passed(ASSERTS.slice(0, 1)),
  }),
  box("assert-failed", "failed", "Assertions", "The threshold must stay at 3", {
    listed: true,
    steps: [
      ...passed(ASSERTS.slice(0, 1)),
      { state: "failed", title: ASSERTS[1], code: true },
    ],
  }),
  box("assert-many", "done", "Assertions", "24 passed", {
    listed: true,
    steps: passed(
      Array.from(
        { length: 24 },
        (_, i) => `@token:balance!(USDC $recipients[${i}]) >= 100`,
      ),
    ),
  }),
];

const CONTRACT = "0x2222222222222222222222222222222222222222";
const OWNER = "0x3333333333333333333333333333333333333333";
const DEFINED = [
  box(
    "defined-live",
    "active",
    `Transfer the ownership of ${CONTRACT} to ${OWNER}`,
    "Waiting for wallet…",
    {
      listed: true,
      fields: [
        ["note", "agreed in the call of Monday"],
        ["admin", OWNER],
      ],
      steps: [
        { state: "done", title: `call pause on ${CONTRACT}` },
        { state: "active", title: `call transferOwnership on ${CONTRACT}` },
      ],
    },
  ),
  box("defined-done", "done", "Transfer 100 USDC to grants.eth", "Confirmed", {
    listed: true,
    links: { Call: TX },
    steps: [{ state: "done", title: `call transfer on ${CONTRACT}` }],
  }),
  box("defined-failed", "failed", "Claim the rewards", "The call reverted", {
    listed: true,
    fields: [["written in", "the module rewards, ipfs://bafkreiexample"]],
    steps: [
      { state: "done", title: `call update on ${CONTRACT}` },
      { state: "failed", title: `call claim on ${CONTRACT}` },
    ],
  }),
];

const GIVETH = "Save the donation on Giveth";
const SAVES = [
  box("save-live", "active", GIVETH, "Saving", {
    listed: true,
    steps: [
      { state: "done", title: "Donation to evmcrispr" },
      { state: "active", title: "Donation to giveth-matching" },
      { state: "pending", title: "Tip to Giveth" },
    ],
  }),
  box(
    "save-failed",
    "failed",
    GIVETH,
    "1 of 3 not saved: the project is not active. The donation was sent",
    {
      listed: true,
      steps: [
        { state: "failed", title: "Donation to evmcrispr" },
        { state: "done", title: "Donation to giveth-matching" },
        { state: "done", title: "Tip to Giveth" },
      ],
    },
  ),
  box("save-boost", "done", "Set your boosts on Giveth", "Saved", {
    listed: true,
    steps: [
      { state: "done", title: "evmcrispr: 60%" },
      { state: "done", title: "giveth-matching: 40%" },
    ],
  }),
];

const COMMITMENT = `1893${"5021746".repeat(10)}4407`;
const IDENTITY = [
  box("identity-1", "active", "Semaphore identity", "Waiting for wallet…"),
  box(
    "identity-2",
    "done",
    "Semaphore identity",
    `Ready, commitment \`${COMMITMENT}\``,
  ),
];

const PROPOSAL = "Proposal: raise the grants budget";
const VOTES = [
  box("vote-1", "active", PROPOSAL, "For 1.2M, against 310K, quorum reached", {
    steps: [
      { state: "done" },
      { state: "done" },
      { state: "active" },
      { state: "pending" },
      { state: "pending" },
    ],
    eta: {
      label: "Voting ends in",
      due: "Voting ending now",
      from: NOW - 2400,
      until: NOW + 1200,
      step: 2,
    },
  }),
  box(
    "vote-2",
    "done",
    PROPOSAL,
    "Proposed. Voting opens 19 Dec 2026, 10:00 UTC",
    {
      steps: [
        { state: "done" },
        { state: "pending" },
        { state: "pending" },
        { state: "pending" },
        { state: "pending" },
      ],
    },
  ),
  box("vote-3", "active", PROPOSAL, "31% of the 50% support needed", {
    amount: { done: 62, total: 100 },
    eta: {
      label: "Vote ends in",
      due: "Vote ending now",
      from: NOW - 600,
      until: NOW + 2823,
    },
  }),
  box("vote-4", "active", PROPOSAL, "2 of 3 approvals", {
    steps: [{ state: "done" }, { state: "done" }, { state: "pending" }],
  }),
  box("vote-5", "failed", PROPOSAL, "Rejected with 31% support", {
    amount: { done: 62, total: 100 },
  }),
];

const TWAP = "TWAP 4 USDC → WETH";

const TWAP_WAITING = box("twap-0", "active", TWAP, "Waiting for execution", {
  steps: [
    { state: "pending" },
    { state: "pending" },
    { state: "pending" },
    { state: "pending" },
  ],
  eta: {
    label: "First segment starts in",
    due: "First segment opening now",
    from: NOW - 60,
    until: NOW + 240,
    step: 0,
  },
  links: { Order: ORDER },
});
const TWAP_RUNNING = box(
  "twap-1",
  "active",
  TWAP,
  "Executed 1/4 (avg 2,709 USDC/WETH)",
  {
    steps: [
      { state: "done", href: TX },
      { state: "active" },
      { state: "pending" },
      { state: "pending" },
    ],
    eta: {
      label: "Segment closes in",
      due: "Segment closing now",
      from: NOW - 500,
      until: NOW + 400,
      step: 1,
    },
    links: { Order: ORDER },
  },
);
const TWAP_MISSED = box(
  "twap-2",
  "active",
  TWAP,
  "Executed 2/4 (avg 2,712 USDC/WETH)",
  {
    steps: [
      { state: "done", href: TX },
      { state: "skipped" },
      { state: "done", href: TX },
      { state: "pending" },
    ],
    eta: {
      label: "Next segment starts in",
      due: "Next segment opening now",
      from: NOW - 700,
      until: NOW + 200,
      step: 2,
    },
    links: { Order: ORDER },
  },
);
const TWAP_DONE = box(
  "twap-3",
  "done",
  TWAP,
  "Executed 4/4 (avg 2,714 USDC/WETH)",
  {
    steps: [
      { state: "done", href: TX },
      { state: "done", href: TX },
      { state: "done", href: TX },
      { state: "done", href: TX },
    ],
    links: { Order: ORDER },
  },
);
const TWAP_CANCELLED = box(
  "twap-4",
  "stopped",
  TWAP,
  "Cancelled after executing 1/4 (avg 2,709 USDC/WETH)",
  {
    steps: [
      { state: "done", href: TX },
      { state: "skipped" },
      { state: "pending" },
      { state: "pending" },
    ],
    links: { Order: ORDER },
  },
);

const SIGNATURES = [
  box(
    "sign-1",
    "active",
    `Safe transaction ${HASH}`,
    `As an owner of Safe \`${SAFE}\`. Waiting for wallet…\n\nDomain hash \`${HASH}\`\n\nMessage hash \`${HASH}\``,
  ),
  box("sign-2", "done", "Sign Permit", "Signed", {
    history: ["Waiting for wallet…"],
  }),
  box("sign-3", "stopped", "Sign in to Giveth", "Declined in wallet"),
];

const RUN_WORK = [
  box(
    "install",
    "active",
    "Install the Safe v1.5.0 contracts on Chiado",
    "Deploying SafeL2, 5 of 9",
    {
      steps: Array.from({ length: 9 }, (_, i) =>
        i < 4
          ? { state: "done" as const, href: i > 1 ? TX : undefined }
          : i === 4
            ? { state: "active" as const }
            : { state: "pending" as const },
      ),
    },
  ),
  box("wait", "active", "Wait 1m", "Before the next action", {
    steps: [{ state: "active" }],
    eta: {
      label: "Goes on in",
      due: "Going on",
      from: NOW - 18,
      until: NOW + 42,
    },
  }),
  box(
    "faucet",
    "done",
    `Faucet 1 ETH to ${SAFE}`,
    `${SAFE} now holds 3.5 ETH`,
    {
      links: { Transaction: TX },
    },
  ),
];

const FORK = box(
  "fork",
  "done",
  "Simulate on Ethereum and Base",
  "All transactions succeeded on the Revm fork",
  {
    simulated: true,
    steps: [{ state: "done" }, { state: "done" }],
    history: [
      "Running on Ethereum",
      "Delivering the CCTP transfer from Ethereum to Base",
    ],
  },
);
const FORK_FAILED = box(
  "fork-failed",
  "failed",
  "Simulate on Ethereum and Base",
  "1 bridge transfer was never delivered: the script did not switch to Base",
  {
    simulated: true,
    steps: [{ state: "done" }, { state: "pending" }],
  },
);

/** What a simulated run printed, in order: lines, boxes, expectations. */
const OUTPUT: ConsoleItem[] = [
  { kind: "output", text: "Balance before: 3,120.5 WXDAI" },
  {
    kind: "entry",
    entry: { ...EXECUTED, id: "out-1", simulated: true },
  },
  { kind: "entry", entry: line("out-3", "Assertion passed") },
  {
    kind: "entry",
    entry: line("out-4", "Assertion failed", {
      state: "failed",
      severity: "error",
    }),
  },
  {
    kind: "entry",
    entry: box(
      "out-2",
      "failed",
      "Simulate on Gnosis",
      "expected 620.5 to equal 600",
      { simulated: true },
    ),
  },
];

const MESSAGE = `Safe:          ${SAFE}
Chain:         Gnosis
Text:          "I agree to the terms of [example.org](https://example.org)"
Domain hash:   ${HASH}
Message hash:  ${HASH}`;

/** What a transaction does: by clear signing, and by its ABI. */
const DETAILS: Entry[] = [
  box(
    "clear",
    "done",
    "Repay loan",
    "Described by Aave DAO in the clear signing registry",
    {
      describes: true,
      fields: [
        ["Amount to repay", `997 USDC (${SAFE})`],
        ["Interest rate mode", "variable"],
        ["For debt holder", SAFE],
      ],
    },
  ),
  box("abi", "done", `setFee(uint256,address) on ${SAFE}`, undefined, {
    describes: true,
    fields: [
      ["value", "0.1 ETH"],
      ["fee", "300"],
      ["address", SAFE],
    ],
  }),
  box(
    "unknown",
    "done",
    `Call a function that is not known on ${SAFE}`,
    undefined,
    {
      describes: true,
      fields: [
        ["function", "0x69fe0e2d"],
        ["data", `0x69fe0e2d${"0".repeat(61)}12c`],
      ],
    },
  ),
];

/** What is said without a box: a note, a warning, a text to the letter. */
const LINES: Entry[] = [
  line("note", `Safe ${SAFE} is already on v1.5.0`),
  line(
    "warning",
    "The account holds 12 USDC of the 100 it sends; unless earlier actions fund it, the bridge will revert",
    { severity: "warning" },
  ),
  line("exact", "Safe message about to be signed", { exact: MESSAGE }),
];
const WARNED = box(
  "warned",
  "done",
  `Safe transaction ${HASH}`,
  "Proposed. 1 owner Safe signature is still incomplete",
  { severity: "warning" },
);

// The boxes here are the fixtures above, so they are drawn the way a
// run of this page is: with their links.
function Boxes({ boxes }: { boxes: Entry[] }) {
  return (
    <div className="flex w-full flex-col gap-2">
      {boxes.map((entry) => (
        <EntryCard key={entry.id} entry={entry} markdown />
      ))}
    </div>
  );
}

export function Transactions() {
  const [open, setOpen] = useState(false);
  return (
    <Section
      id="transactions"
      title="Transactions"
      note="The status box of a step of a run: the console's own component, drawn from the data a run produces. Blue while it is going on, green once confirmed, pink when it failed, grey when it was stopped."
    >
      <Both>
        <Example label="pending: waiting for the wallet, declined, paused">
          <Boxes boxes={[PENDING, DECLINED, PAUSED]} />
        </Example>
        <Example label="executed, with its link and its history">
          <Boxes boxes={[EXECUTED]} />
        </Example>
        <Example label="failed">
          <Boxes boxes={[FAILED]} />
        </Example>
        <Example label="stopped before its outcome was known; simulated">
          <Boxes boxes={[UNKNOWN, SIMULATED]} />
        </Example>
        <Example label="TWAP: before its first segment">
          <Boxes boxes={[TWAP_WAITING]} />
        </Example>
        <Example label="a command of two transactions: one box, a step each">
          <Boxes boxes={STEPS} />
        </Example>
        <Example label="addresses and hashes: short, whole in the tooltip and when copied">
          <Boxes boxes={HEXES} />
        </Example>
        <Example label="work of the run itself: a step fills as its download arrives">
          <Boxes boxes={PROOFS} />
        </Example>
        <Example label="assertions in a row: one box, each as the script writes it">
          <Boxes boxes={ASSERTIONS} />
        </Example>
        <Example label="a command written in EVML: its comment, the other values and its calls">
          <Boxes boxes={DEFINED} />
        </Example>
        <Example label="what a transaction does: by clear signing, by its ABI, and when neither is known">
          <Boxes boxes={DETAILS} />
        </Example>
        <Example label="what a server is told after the transaction: a line per record">
          <Boxes boxes={SAVES} />
        </Example>
        <Example label="a signature, and the long number it leaves">
          <Boxes boxes={IDENTITY} />
        </Example>
        <Example label="signatures: what the wallet is asked for, with the hashes it shows">
          <Boxes boxes={SIGNATURES} />
        </Example>
        <Example label="the run's own steps: contracts to install, a pause, a faucet">
          <Boxes boxes={RUN_WORK} />
        </Example>
        <Example label="a simulation: a segment per chain">
          <Boxes boxes={[FORK, FORK_FAILED]} />
        </Example>
        <Example label="votes: a segment per step, one bar for support, a segment per approval">
          <Boxes boxes={VOTES} />
        </Example>
        <Example label="TWAP: a segment open, one executed">
          <Boxes boxes={[TWAP_RUNNING]} />
        </Example>
        <Example label="TWAP: a segment expired without executing">
          <Boxes boxes={[TWAP_MISSED]} />
        </Example>
        <Example label="TWAP: finished, cancelled">
          <Boxes boxes={[TWAP_DONE, TWAP_CANCELLED]} />
        </Example>
        <Example label="what a run printed: plain lines, a transaction, an expectation that passed and one that failed, an error">
          <div className="w-full">
            <Card aria-label="Simulation, failed" tone="danger">
              <Card.Header
                title="Simulation"
                status={<Badge tone="danger">failed</Badge>}
                time={
                  <Time at={NOW_MS - 240_000} now={NOW_MS} format="clock" />
                }
              />
              <div className="border-t-2 border-line">
                <Console
                  items={OUTPUT}
                  errors={["ExpectError: expected 620.5 to equal 600"]}
                />
              </div>
            </Card>
          </div>
        </Example>
        <Example label="said without a box: a note, a warning, a text to be read or copied to the letter">
          <div className="flex w-full flex-col gap-2">
            {LINES.map((entry) => (
              <EntryLine key={entry.id} entry={entry} markdown />
            ))}
          </div>
        </Example>
        <Example label="a box that ended well, with a warning">
          <Boxes boxes={[WARNED]} />
        </Example>
        <Example label="inside a run: folded, the latest line beside Stop opens it">
          <div className="w-full">
            <Card aria-label="Run, running" open={open} onOpenChange={setOpen}>
              <Card.Header
                title="Run"
                status={
                  <Badge tone="success" dot>
                    running
                  </Badge>
                }
                time={<Time at={NOW_MS - 60_000} now={NOW_MS} format="clock" />}
              />
              <Card.Body>
                <Boxes boxes={[EXECUTED, PENDING]} />
              </Card.Body>
              <Card.Footer summary={`${PENDING.title}: ${PENDING.detail}`}>
                <Button variant="neutral" size="sm">
                  Stop
                </Button>
              </Card.Footer>
            </Card>
          </div>
        </Example>
        <Example label="a run that only follows a TWAP">
          <div className="w-full">
            <Card aria-label="Run, watching" open onOpenChange={() => {}}>
              <Card.Header
                title="Run"
                status={
                  <Badge tone="info" dot>
                    watching
                  </Badge>
                }
                time={
                  <Time at={NOW_MS - 1_500_000} now={NOW_MS} format="clock" />
                }
              />
              <Card.Body>
                <Boxes boxes={[TWAP_RUNNING]} />
              </Card.Body>
              <Card.Footer summary={TWAP_RUNNING.detail}>
                <Button variant="neutral" size="sm">
                  Stop following
                </Button>
              </Card.Footer>
            </Card>
          </div>
        </Example>
      </Both>
    </Section>
  );
}

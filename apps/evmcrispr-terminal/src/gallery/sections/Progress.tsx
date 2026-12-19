import {
  Console,
  type ConsoleItem,
  EntryCard,
  ProgressLine,
  ProgressSummary,
} from "@evmcrispr/editor";
import type { Entry, ProgressAmount } from "@evmcrispr/sdk/host";
import { Badge, Button, Card, Time } from "@repo/ui";
import { useEffect, useState } from "react";
import { Both, Example, Section } from "../kit";

const NOW_MS = Date.now();

const busy = (title: string, amount?: ProgressAmount): Entry => ({
  id: "busy",
  title,
  state: "active",
  severity: "info",
  permanent: false,
  ...(amount ? { amount } : {}),
});

const COMPILING = busy("Compiling Counter.sol with solc 0.8.30");
const FETCHING = busy("Fetching the circuit artifacts", {
  done: 3_200_000,
  total: 12_000_000,
  unit: "bytes",
});
const DOWNLOADING = busy("Downloading solc 0.8.30", {
  done: 3_200_000,
  unit: "bytes",
});
const SCANNING = busy("Scanning the members of group 42", {
  done: 340,
  total: 1_200,
});
const LONG = busy(
  "Generating the proof for withdraw-with-merkle-membership.circom: this can take a while for large circuits",
  {
    done: 7,
    total: 10,
  },
);

const DEPLOYED: Entry = {
  id: "deploy",
  state: "done",
  title: "Deploy Counter",
  detail: "Confirmed in block 42,118,512.",
  severity: "info",
  permanent: true,
};

const BEFORE: ConsoleItem[] = [
  { kind: "output", text: "Counter: 0x5FbD…0aa3" },
  { kind: "entry", entry: DEPLOYED },
];

/** Fetching that moves, as a run shows it: it fills, then is gone when
 *  the call returns, and starts again. */
function useFilling(): Entry | undefined {
  const [done, setDone] = useState(0);
  useEffect(() => {
    const id = setInterval(
      () => setDone((d) => (d >= 14_000_000 ? 0 : d + 400_000)),
      150,
    );
    return () => clearInterval(id);
  }, []);
  const { total = 0 } = FETCHING.amount!;
  return done > total
    ? undefined
    : busy(FETCHING.title, {
        ...FETCHING.amount!,
        done: Math.min(done, total),
      });
}

function RunCard({
  busy: now,
  open,
  onOpenChange,
}: {
  busy?: Entry;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <div className="w-full">
      <Card aria-label="Run, running" open={open} onOpenChange={onOpenChange}>
        <Card.Header
          title="Run"
          status={
            <Badge tone="success" dot>
              running
            </Badge>
          }
          time={<Time at={NOW_MS - 20_000} now={NOW_MS} format="clock" />}
        />
        <Card.Body>
          <Console items={BEFORE} errors={[]} busy={now} />
        </Card.Body>
        <Card.Footer
          summary={
            now ? (
              <ProgressSummary entry={now} />
            ) : (
              `${DEPLOYED.title}: ${DEPLOYED.detail}`
            )
          }
        >
          <Button variant="neutral" size="sm">
            Stop
          </Button>
        </Card.Footer>
      </Card>
    </div>
  );
}

export function Progress() {
  const [open, setOpen] = useState(true);
  const [folded, setFolded] = useState(false);
  const filling = useFilling();
  return (
    <Section
      id="progress"
      title="Progress"
      note="What the running line is busy with: compiling, fetching, proving. It is drawn while the call runs and gone when it returns, so a console never keeps it. The arrow turns while the work goes on; a bar only when the work reports how far along it is."
    >
      <Both>
        <Example label="busy, with nothing to count">
          <div className="w-full">
            <ProgressLine entry={COMPILING} />
          </div>
        </Example>
        <Example label="with an amount: bytes, a count, and bytes of an unknown total">
          <div className="flex w-full flex-col gap-2">
            <ProgressLine entry={FETCHING} />
            <ProgressLine entry={SCANNING} />
            <ProgressLine entry={DOWNLOADING} />
          </div>
        </Example>
        <Example label="a long description wraps">
          <div className="w-full">
            <ProgressLine entry={LONG} />
          </div>
        </Example>
        <Example label="beside a box: the last row of the console">
          <div className="flex w-full flex-col gap-2">
            <EntryCard entry={DEPLOYED} />
            <ProgressLine entry={COMPILING} />
          </div>
        </Example>
        <Example label="in a run, open: the console's last row, and the footer says it too">
          <RunCard busy={filling} open={open} onOpenChange={setOpen} />
        </Example>
        <Example label="in a run, folded: the footer beside Stop">
          <RunCard busy={COMPILING} open={folded} onOpenChange={setFolded} />
        </Example>
        <Example label="in a run, folded: with an amount">
          <RunCard busy={FETCHING} open={false} onOpenChange={() => {}} />
        </Example>
      </Both>
    </Section>
  );
}

import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { launch } from "./launch";
import { openSession } from "./operator";
import type { Qualified } from "./qualification";
import { nethermind } from "./transition";

const [file, directory, port = "18743", origin, ...rest] =
  process.argv.slice(2);
assert(
  file &&
    directory &&
    !rest.length &&
    /^[1-9]\d{0,4}$/.test(port) &&
    Number(port) <= 65535,
  "Usage: bun scripts/session/run.ts SEED.json DIRECTORY [PORT [TERMINAL_ORIGIN]]",
);
const qualified: Qualified = await Bun.file(file).json();

const dir = resolve(directory);
mkdirSync(dir, { recursive: true, mode: 0o700 });
const session = await openSession(
  join(dir, "session.sqlite"),
  qualified,
  await nethermind(),
);
launch(session, dir, Number(port), origin);

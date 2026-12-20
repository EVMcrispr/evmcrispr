/** A node of a test's own, apart from the suite's shared one. */
export interface LocalNode {
  url: string;
  port: number;
  kill(): void;
  exited: Promise<number>;
}

/** A port nothing listens on now; something may before it is used. */
function freePort(): number {
  const server = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: { data() {} },
  });
  const { port } = server;
  server.stop(true);
  return port;
}

async function chainIdAt(url: string): Promise<number | undefined> {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}',
      signal: AbortSignal.timeout(2_000),
    });
    return Number(((await res.json()) as { result?: string }).result);
  } catch {
    return undefined;
  }
}

/**
 * Start an anvil of a test's own and wait until it answers: long on a machine
 * busy with other suites, and no longer than it takes. Its port may be taken
 * between being found free and being used (an outgoing connection is enough),
 * and anvil then exits: it is started again on another.
 */
export async function startNode(
  args: readonly string[] = [],
  timeoutMs = 60_000,
): Promise<LocalNode> {
  const deadline = Date.now() + timeoutMs;
  const wanted = args.indexOf("--chain-id");
  for (let tries = 1; ; tries++) {
    const port = freePort();
    const proc = Bun.spawn(
      ["anvil", "--port", String(port), "--silent", ...args],
      { stdout: "ignore", stderr: "ignore" },
    );
    const url = `http://127.0.0.1:${port}`;
    while (proc.exitCode === null) {
      const id = await chainIdAt(url);
      // Another program may answer on the port while this one gives up.
      if (id && (wanted < 0 || id === Number(args[wanted + 1])))
        return { url, port, kill: () => proc.kill(), exited: proc.exited };
      if (Date.now() > deadline) {
        proc.kill();
        throw new Error(`the test's own node did not answer on ${url}`);
      }
      await Bun.sleep(25);
    }
    if (tries === 5)
      throw new Error(
        // Not its arguments: the URL it forks can hold an API key.
        `the test's own node exits as it starts (code ${proc.exitCode})`,
      );
  }
}

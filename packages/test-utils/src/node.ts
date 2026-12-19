/** Wait until a node a test has just started answers: long on a machine
 *  busy with other suites, and no longer than it takes. */
export async function nodeReady(
  client: { getBlockNumber(): Promise<unknown> },
  timeoutMs = 30_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      await client.getBlockNumber();
      return;
    } catch (err) {
      if (Date.now() > deadline)
        throw new Error("the test's own node did not start", { cause: err });
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
}

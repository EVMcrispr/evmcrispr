import { appendFile } from "node:fs/promises";
import { leanSphincsTestSigner } from "../../eels/signer";
import { localAdapter } from "./adapter";
export default async function () {
  const dir = process.env.FRAMES_RECEIPTS!;
  const signer = await leanSphincsTestSigner();
  const record = (event: string) => appendFile(`${dir}/events`, `${event}\n`);
  const scenario = process.env.FRAMES_SCENARIO;
  const adapter = localAdapter(
    JSON.stringify({
      ...JSON.parse(process.env.FRAMES_EXAMPLE!),
      retry: scenario === "confirmed drop",
    }),
    {
      ...signer,
      async sign(message, signal) {
        await record("sign");
        return signer.sign(message, signal);
      },
    },
    async (hash, receipt) => {
      await record("submit");
      await Bun.write(`${dir}/${hash}`, receipt);
      if (scenario === "lost acknowledgement") {
        process.kill(process.pid, "SIGINT");
        await Bun.sleep(5000);
      }
    },
    async (hash) => {
      await record("read");
      return Bun.file(`${dir}/${hash}`).text();
    },
  );
  if (scenario === "cancel") {
    // Interrupt the approved run during its pre-signing recheck.
    let rehearsed = false;
    const { openFork } = adapter;
    adapter.openFork = async (signal, action) => {
      if (rehearsed) {
        process.kill(process.pid, "SIGINT");
        await Bun.sleep(100);
      }
      rehearsed = true;
      return openFork(signal, action);
    };
  }
  return adapter;
}

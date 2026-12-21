import { appendFile } from "node:fs/promises";
import { leanSphincsTestSigner } from "../../eels/signer";
import { localAdapter } from "./adapter";
export default async function () {
  const dir = process.env.FRAMES_RECEIPTS!;
  const signer = await leanSphincsTestSigner();
  const record = (event: string) => appendFile(`${dir}/events`, `${event}\n`);
  return localAdapter(
    process.env.FRAMES_EXAMPLE!,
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
      if (process.env.FRAMES_INTERRUPT === "1") {
        process.kill(process.pid, "SIGINT");
        await Bun.sleep(5000);
      }
    },
    async (hash) => {
      await record("read");
      return Bun.file(`${dir}/${hash}`).text();
    },
  );
}

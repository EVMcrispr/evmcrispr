import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Session } from "./operator";
import { serveSession } from "./server";
export function launch(
  session: Session,
  dir: string,
  port: number,
  origin?: string,
) {
  function publish(name: string, contents: string) {
    const stage = join(dir, `.${name}.${process.pid}`);
    writeFileSync(stage, contents, { mode: 0o600, flag: "wx" });
    renameSync(stage, join(dir, name));
  }
  try {
    const { server, adapter } = serveSession(session, port, origin);
    publish("operator.json", JSON.stringify(adapter));
    publish(
      "adapter.mjs",
      `import {readFile} from "node:fs/promises";
export const account = "${session.info().account}";
export default async () => JSON.parse(await readFile(new URL("./operator.json", import.meta.url), "utf8"));
`,
    );
    console.log(
      "Local Frames",
      JSON.stringify(session.info()),
      adapter.config.rpcUrl,
    );
    const stop = async () => {
      await server.stop();
      await session.stop();
      process.off("SIGTERM", stop);
      process.off("SIGINT", stop);
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    return stop;
  } catch (e) {
    session.close();
    throw e;
  }
}

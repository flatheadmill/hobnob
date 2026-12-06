/** Only the reviewed DLS operation invokes this entry point. No token flags or
 * environment variables are accepted. Its foreground parent owns attention if
 * this process exits unexpectedly; service managers are optional deployment. */
import { readAdmission } from "./credentials.js";
import { start } from "./runtime.js";
import { requireThat, Refusal, object } from "./model.js";
async function main(): Promise<void> {
  const [fd, directory, reviewedSource, ledgerUrl] = process.argv.slice(2);
  requireThat(
    fd && directory && reviewedSource && /^[a-f0-9]{64}$/.test(reviewedSource),
    "reviewed_startup_required",
  );
  const credentials = readAdmission(Number(fd));
  let fail: (() => void) | undefined;
  let outputClosed = false;
  let running = true;
  process.stderr.on("error", () => {
    process.exitCode = 1;
  });
  process.stdout.on("error", (error) => {
    if (object(error).code === "EPIPE") {
      outputClosed = true;
      if (running) fail?.();
    } else {
      process.exitCode = 1;
      if (running) fail?.();
    }
  });
  const runtime = await start(
    {
      directory,
      reviewedSource,
      ledgerUrl,
      terminate: (failed) => process.exit(failed ? 1 : 0),
    },
    credentials,
  );
  fail = runtime.fail;
  if (outputClosed) fail();
  process.once("SIGTERM", () => {
    void runtime.stop();
  });
  process.once("SIGINT", () => {
    void runtime.stop();
  });
  process.once("SIGHUP", () => {
    void runtime.stop();
  });
  // A silent process would discover a departed DLS foreground reader only at
  // its eventual stop. Blank pipe liveness writes carry no ledger fact. Losing
  // the owner is an unexpected exit: drain safely, then let the wrapper tap its
  // attention route. An explicit operator stop remains a successful exit.
  const parentProbe = setInterval(() => {
    if (!outputClosed) process.stdout.write("\n");
  }, 10_000);
  if (!outputClosed)
    process.stdout.write(
      JSON.stringify({ service: "hobnob", state: "started", reviewedSource }) +
        "\n",
    );
  process.exitCode = (await runtime.stopped) ? 1 : 0;
  running = false;
  clearInterval(parentProbe);
  if (!outputClosed)
    process.stdout.write(
      JSON.stringify({
        service: "hobnob",
        state: process.exitCode ? "failed" : "stopped",
      }) + "\n",
    );
}
void main().catch((error) => {
  process.stderr.write(
    `hobnob: ${error instanceof Refusal ? error.code : "startup_failed"}\n`,
  );
  process.exitCode = 1;
});

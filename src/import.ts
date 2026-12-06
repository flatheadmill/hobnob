/** Foreground DLS import helper: stdin and stdout are confidential pipes owned
 * by the shell extension. Nothing here contacts Slack or reads a credential store. */
import { randomUUID } from "node:crypto";
import { credential } from "./credentials.js";
import { requireThat, string } from "./model.js";
try {
  const [resident, engine] = process.argv.slice(2);
  let text = "";
  for await (const chunk of process.stdin) {
    text += String(chunk);
    requireThat(Buffer.byteLength(text) <= 16384, "import_too_large");
  }
  const lines = text.split("\n");
  requireThat(
    lines.length === 3 && lines[2] === "",
    "two_token_lines_required",
  );
  const record = credential({
    version: 1,
    resident,
    engine,
    generation: randomUUID(),
    appToken: string(lines[0]),
    botToken: string(lines[1]),
  });
  process.stdout.write(JSON.stringify(record));
} catch {
  process.stderr.write("hobnob: invalid confidential credential input\n");
  process.exitCode = 1;
}

/** Unconditional executable entry. A symlinked build must not skip main and
 * silently exit successfully because import.meta.url and argv spell it differently.
 */
import { identity } from "./identity.js";
import { readAdmission } from "./credentials.js";
import { name, Refusal, requireThat } from "./model.js";

async function main(): Promise<void> {
  const [fd, resident, engine, ...extra] = process.argv.slice(2);
  requireThat(
    fd === "3" && resident && engine && !extra.length,
    "invalid_identity_arguments",
  );
  name(resident);
  name(engine);
  // readAdmission closes fd 3 before even constructing the selected WebClient.
  const record = await identity(readAdmission(3), resident, engine);
  const output = JSON.stringify(record) + "\n";
  requireThat(Buffer.byteLength(output) <= 1024, "identity_output_too_large");
  process.stdout.write(output);
}
process.stdout.on("error", () => {
  process.exitCode = 1;
});
void main().catch((error) => {
  process.stderr.write(
    `hobnob identity: ${error instanceof Refusal ? error.code : "identity_failed"}\n`,
  );
  process.exitCode = 1;
});

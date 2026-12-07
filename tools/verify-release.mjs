// This standalone verifier uses only Node builtins and is itself hash-pinned by
// the reviewed shell before execution. Inventory equality detects added files as
// well as modified/missing bytes; any symlink or special file refuses admission.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, lstatSync } from "node:fs";
import { join } from "node:path";
function inventory(root) {
  if (!lstatSync(root).isDirectory() || lstatSync(root).isSymbolicLink())
    throw Error("unsafe release");
  const files = [];
  function walk(relative) {
    for (const entry of readdirSync(join(root, relative), {
      withFileTypes: true,
    })) {
      const path = relative ? `${relative}/${entry.name}` : entry.name;
      if (/[\r\n\\]/.test(path)) throw Error("unsupported filename");
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) files.push(path);
      else throw Error("release contains symlink or special file");
    }
  }
  walk("");
  return files
    .sort()
    .map(
      (file) =>
        `${createHash("sha256")
          .update(readFileSync(join(root, file)))
          .digest("hex")}  ${file}\n`,
    )
    .join("");
}
try {
  if (process.argv.length !== 4) throw Error("two paths required");
  if (inventory(process.argv[2]) !== readFileSync(process.argv[3], "utf8"))
    process.exitCode = 69;
} catch {
  process.exitCode = 69;
}

// TypeScript does not remove output for deleted sources. Rebuild the disposable
// output tree so a normal rebuild cannot retain a retired credential entry.
import { rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
const root = fileURLToPath(new URL("../", import.meta.url));
rmSync(new URL("../dist/", import.meta.url), { recursive: true, force: true });
const result = spawnSync("tsc", [], { cwd: root, stdio: "inherit" });
if (result.error || result.status !== 0)
  rmSync(new URL("../dist/", import.meta.url), {
    recursive: true,
    force: true,
  });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;

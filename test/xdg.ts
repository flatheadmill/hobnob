import { join } from "node:path";

/** Shared independent expectations for the shell handoff and Node client. */
export function xdgCases(home: string, kind: "config" | "state") {
  const fallback = join(
    home,
    kind === "config" ? ".config" : ".local/state",
    "hobnob",
  );
  const custom = join(home, `${kind} space`);
  return [
    ...[undefined, "", "relative", "./relative", "~/literal"].map((value) => ({
      value,
      directory: fallback,
    })),
    { value: custom, directory: join(custom, "hobnob") },
    { value: `${custom}/`, directory: join(custom, "hobnob") },
  ];
}

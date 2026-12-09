/** The stable DLS operation writes its complete predeclared static secret
 * map as a counted Hobnob-specific frame with shell builtins. No DLS custody
 * or snapshot API is involved. The inherited pipe closes before any child can
 * inherit it. Ordinary sockets carry addresses and operation IDs, never tokens.
 * Keys are resident/engine/app and resident/engine/bot. All pairs are validated
 * before any client starts; truncation, duplicates and unrelated keys refuse
 * the whole frame. DLS sources the XDG Hobnob config.zsh as the secret inventory;
 * neither this module nor the credentialless client loads configuration. */
import { closeSync, readSync } from "node:fs";
import { name, object, requireThat, string } from "./model.js";
export interface Credential {
  version: 1;
  resident: string;
  engine: string;
  appToken: string;
  botToken: string;
}
export function credential(value: unknown): Credential {
  const record = object(value);
  requireThat(
    record.version === 1 &&
      Object.keys(record).sort().join(",") ===
        "appToken,botToken,engine,resident,version",
    "invalid_credential_record",
  );
  const result: Credential = {
    version: 1,
    resident: name(string(record.resident)),
    engine: name(string(record.engine)),
    appToken: string(record.appToken),
    botToken: string(record.botToken),
  };
  requireThat(
    /^xapp-[A-Za-z0-9-]{8,4096}$/.test(result.appToken) &&
      /^xoxb-[A-Za-z0-9-]{8,4096}$/.test(result.botToken),
    "invalid_credential_record",
  );
  return result;
}
export function parseAdmission(frame: Buffer): Credential[] {
  requireThat(frame.length <= 1048576, "admission_too_large");
  const text = frame.toString("utf8");
  const end = text.indexOf("\n");
  const header = /^HOBNOB-CREDENTIALS 1 (0|[1-9][0-9]{0,2})$/.exec(
    text.slice(0, end),
  );
  requireThat(
    header && text.endsWith("\n") && Buffer.from(text).equals(frame),
    "invalid_admission",
  );
  const count = Number(header[1]);
  requireThat(count <= 128, "admission_too_large");
  const body = text.slice(end + 1);
  const rows = body === "" ? [] : body.slice(0, -1).split("\n");
  requireThat(rows.length === count, "incomplete_admission");
  const keys = new Set<string>();
  const pairs = new Map<string, Partial<Credential>>();
  for (const row of rows) {
    const fields = row.split("\t");
    requireThat(fields.length === 2, "invalid_admission");
    const key = fields[0]!,
      value = fields[1]!;
    requireThat(!keys.has(key), "duplicate_secret_key");
    keys.add(key);
    const [resident, engine, kind, extra] = key.split("/");
    requireThat(
      resident &&
        engine &&
        !extra &&
        key.split("/").length === 3 &&
        (kind === "app" || kind === "bot"),
      "invalid_static_secret_key",
    );
    name(resident);
    name(engine);
    const identity = `${resident}/${engine}`;
    const pair = pairs.get(identity) ?? { version: 1, resident, engine };
    pair[kind === "app" ? "appToken" : "botToken"] = value;
    pairs.set(identity, pair);
  }
  return [...pairs.values()].map((pair) => {
    requireThat(pair.appToken && pair.botToken, "incomplete_credential_pair");
    return credential(pair);
  });
}
export function readAdmission(fd: number): Credential[] {
  requireThat(fd >= 3 && Number.isInteger(fd), "startup_pipe_required");
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    while (true) {
      const buffer = Buffer.alloc(8192);
      const read = readSync(fd, buffer);
      if (!read) break;
      size += read;
      requireThat(size <= 1048576, "admission_too_large");
      chunks.push(buffer.subarray(0, read));
    }
  } finally {
    closeSync(fd);
  }
  const frame = Buffer.concat(chunks);
  try {
    return parseAdmission(frame);
  } finally {
    frame.fill(0);
    for (const chunk of chunks) chunk.fill(0);
  }
}

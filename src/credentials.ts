/** Credentials exist only in this startup admission and the Slack clients it
 * creates. The inherited pipe closes before any child can inherit it. Ordinary
 * sockets carry resident addresses and operation IDs, never bearer tokens. */
import { closeSync, readSync } from "node:fs";
import { name, object, requireThat, string } from "./model.js";
export interface Credential {
  version: 1;
  resident: string;
  engine: string;
  generation: string;
  appToken: string;
  botToken: string;
}
function decode(value: string): string {
  requireThat(
    value.length > 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(value),
    "invalid_admission",
  );
  const bytes = Buffer.from(value, "base64");
  requireThat(bytes.toString("base64") === value, "invalid_admission");
  const text = bytes.toString("utf8");
  requireThat(
    Buffer.from(text).equals(bytes) && !text.includes("\0"),
    "invalid_admission",
  );
  return text;
}
export function credential(value: unknown): Credential {
  const record = object(value);
  requireThat(
    record.version === 1 &&
      Object.keys(record).sort().join(",") ===
        "appToken,botToken,engine,generation,resident,version",
    "invalid_credential_record",
  );
  const result: Credential = {
    version: 1,
    resident: name(string(record.resident)),
    engine: name(string(record.engine)),
    generation: name(string(record.generation)),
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
  requireThat(
    text.startsWith("DLS-ADMISSION 1\n") && text.endsWith("\n"),
    "invalid_admission",
  );
  const body = text.slice("DLS-ADMISSION 1\n".length);
  const rows = body === "" ? [] : body.slice(0, -1).split("\n");
  requireThat(rows.length <= 64, "admission_too_large");
  const identities = new Set<string>();
  return rows.map((row) => {
    const fields = row.split("\t");
    requireThat(
      fields.length === 3 && decode(fields[0]!) === "hobnob",
      "invalid_admission",
    );
    const identity = decode(fields[1]!);
    requireThat(!identities.has(identity), "duplicate_credential");
    identities.add(identity);
    let value: unknown;
    try {
      value = JSON.parse(decode(fields[2]!));
    } catch {
      throw Error("invalid_credential_record");
    }
    const record = credential(value);
    requireThat(
      identity === `${record.resident}/${record.engine}`,
      "credential_identity_mismatch",
    );
    return record;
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

/**
 * Upload is allocation -> streaming bytes -> completion. Known file IDs and the
 * current phase commit before the next irreversible step. Only completion's
 * exact returned ID set confirms sharing. A crash never blindly restarts it.
 *
 * Fetch uses an adjacent private staging file and a no-clobber hard link. Keep
 * that inode until the receipt commits: startup can then prove that publication
 * happened even if the process died between link() and saving its receipt.
 */
import {
  constants,
  openSync,
  closeSync,
  fstatSync,
  statSync,
  lstatSync,
  realpathSync,
  fsyncSync,
  linkSync,
  unlinkSync,
  writeSync,
  read,
} from "node:fs";
import { dirname, basename, isAbsolute, join } from "node:path";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { finished } from "node:stream/promises";
import { promisify } from "node:util";
import { Store } from "./store.js";
import { Slack, classify } from "./slack.js";
import {
  digest,
  object,
  requireThat,
  string,
  type Operation,
  type Route,
  StorageFailure,
  Refusal,
} from "./model.js";
import type { RemoteResult } from "./operations.js";
const byteLimit = 50 * 1024 * 1024;
// A bounded 50 MiB file is allowed five minutes on a slow link. Control calls
// retain the SDK's shorter deadline; a transport deadline never implies failure.
export const transferTimeoutMs = 300_000;
const readBytes = promisify(read);
interface Input {
  path: string;
  name: string;
  bytes: number;
  sha256: string;
}
function input(path: string): number {
  requireThat(isAbsolute(path), "absolute_file_path_required");
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = fstatSync(fd);
    requireThat(
      stat.isFile() && stat.size <= byteLimit,
      "invalid_or_oversized_file",
    );
    return fd;
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}
async function hash(fd: number): Promise<string> {
  const hash = createHash("sha256");
  let bytes = 0;
  while (true) {
    const buffer = Buffer.alloc(64 * 1024);
    const { bytesRead } = await readBytes(fd, buffer, 0, buffer.length, bytes);
    if (!bytesRead) break;
    bytes += bytesRead;
    requireThat(bytes <= byteLimit, "input_grew_past_limit");
    hash.update(buffer.subarray(0, bytesRead));
  }
  return hash.digest("hex");
}
function flushDirectory(path: string): void {
  const fd = openSync(path, constants.O_RDONLY);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
export async function inputs(paths: string[]): Promise<Input[]> {
  requireThat(
    paths.length > 0 && paths.length <= 4,
    "one_to_four_files_required",
  );
  const opened: number[] = [];
  try {
    for (const path of paths) opened.push(input(path));
    return await Promise.all(
      opened.map(async (fd, i) => ({
        path: paths[i]!,
        name: basename(paths[i]!),
        bytes: fstatSync(fd).size,
        sha256: await hash(fd),
      })),
    );
  } finally {
    for (const fd of opened) closeSync(fd);
  }
}
export function destination(path: string): string {
  requireThat(
    isAbsolute(path) && basename(path) !== "." && basename(path) !== "..",
    "absolute_destination_required",
  );
  const parent = realpathSync(dirname(path));
  requireThat(parent === dirname(path), "symlink_destination_parent");
  requireThat(statSync(parent).isDirectory(), "existing_parent_required");
  try {
    lstatSync(path);
    requireThat(false, "destination_exists");
  } catch (error) {
    if (object(error).code !== "ENOENT") throw error;
  }
  return path;
}
export class Files {
  constructor(
    private store: Store,
    private slack: Slack,
    private upload: typeof fetch = fetch,
  ) {}
  async perform(route: Route, op: Operation): Promise<RemoteResult> {
    return op.intent.action === "upload"
      ? this.send(route, op)
      : this.fetch(route, op);
  }
  private async send(route: Route, op: Operation): Promise<RemoteResult> {
    const expected = op.intent.args.files as unknown as Input[];
    const opened: number[] = [],
      ids: string[] = [];
    const abandoned = [
      ...(Array.isArray(op.receipt?.abandoned) ? op.receipt.abandoned : []),
      ...(Array.isArray(op.receipt?.files) ? op.receipt.files : []),
    ];
    let phase = "opening";
    try {
      requireThat(abandoned.length <= 64, "allocation_retry_limit");
      for (const file of expected) opened.push(input(file.path));
      for (let i = 0; i < expected.length; i++)
        requireThat(
          fstatSync(opened[i]!).size === expected[i]!.bytes &&
            (await hash(opened[i]!)) === expected[i]!.sha256,
          "input_changed",
        );
      for (let i = 0; i < expected.length; i++) {
        const file = expected[i]!;
        phase = "allocating";
        this.store.checkpoint(
          op.resident,
          op.key,
          { phase, files: ids, abandoned },
          Date.now(),
        );
        const allocation = await this.slack.call(route, "upload-allocate", {
          filename: file.name,
          length: file.bytes,
        });
        const id = string(allocation.file_id),
          address = new URL(string(allocation.upload_url));
        requireThat(
          /^F[A-Z0-9]+$/.test(id) && !ids.includes(id),
          "invalid_allocation",
        );
        ids.push(id);
        this.store.checkpoint(
          op.resident,
          op.key,
          { phase, files: ids, abandoned },
          Date.now(),
        );
        requireThat(
          address.protocol === "https:" &&
            address.hostname === "files.slack.com" &&
            !address.username &&
            !address.password &&
            !address.port,
          "untrusted_upload_host",
        );
        phase = "streaming";
        const digest = createHash("sha256");
        let bytes = 0;
        const fd = opened[i]!;
        // The generator borrows the descriptor. Destroying a fs.ReadStream can
        // close even an autoClose:false descriptor; that would let final cleanup
        // close a subsequently reused fd. Keep one explicit descriptor owner.
        const stream = Readable.from(
          (async function* () {
            let position = 0;
            while (true) {
              const buffer = Buffer.alloc(64 * 1024);
              const { bytesRead } = await readBytes(
                fd,
                buffer,
                0,
                buffer.length,
                position,
              );
              if (!bytesRead) break;
              const chunk = buffer.subarray(0, bytesRead);
              position += bytesRead;
              requireThat(position <= file.bytes, "input_grew_during_upload");
              bytes += bytesRead;
              digest.update(chunk);
              yield chunk;
            }
          })(),
        );
        const body = Readable.toWeb(stream) as ReadableStream<Uint8Array>;
        const options: RequestInit & { duplex: "half" } = {
          method: "POST",
          body,
          duplex: "half",
          redirect: "error",
          signal: AbortSignal.timeout(transferTimeoutMs),
          headers: {
            "Content-Type": "application/octet-stream",
            "Content-Length": String(file.bytes),
          },
        };
        try {
          const response = await this.upload(address, options);
          requireThat(
            response.ok &&
              bytes === file.bytes &&
              digest.digest("hex") === file.sha256,
            "upload_bytes_not_verified",
          );
          await response.body?.cancel();
        } finally {
          stream.destroy();
          await finished(stream).catch(() => {});
        }
      }
      phase = "completing";
      this.store.checkpoint(
        op.resident,
        op.key,
        { phase, files: ids, abandoned },
        Date.now(),
      );
      const response = await this.slack.call(route, "upload-complete", {
        files: ids.map((id, index) => ({ id, title: expected[index]!.name })),
        channel_id: op.intent.args.channel,
        ...(op.intent.args.thread_ts
          ? { thread_ts: op.intent.args.thread_ts }
          : {}),
      });
      const returned = Array.isArray(response.files)
        ? response.files.map((f) => string(object(f).id)).sort()
        : [];
      requireThat(
        JSON.stringify(returned) === JSON.stringify([...ids].sort()),
        "incomplete_completion",
      );
      return {
        kind: "confirmed",
        receipt: {
          files: ids,
          channel: op.intent.args.channel!,
          phase: "shared",
          abandoned,
        },
      };
    } catch (error) {
      if (error instanceof StorageFailure) throw error;
      if (phase === "opening")
        return { kind: "rejected", reason: "input-not-verified" };
      // Even when sharing was not attempted, retain allocation IDs for inspection.
      // A possibly accepted completion is never reissued under another key.
      const classified = classify(error);
      if (classified.kind === "rate-limited" || classified.kind === "rejected")
        return classified;
      if (phase !== "completing")
        return {
          kind: error instanceof Refusal ? "rejected" : "known-not-submitted",
          reason: `${phase}-not-shared`,
          evidence: { phase, files: ids, abandoned },
        };
      return {
        kind: "unknown",
        reason: `${phase}-outcome-unknown`,
        evidence: { phase, files: ids, abandoned },
      };
    } finally {
      for (const fd of opened) closeSync(fd);
    }
  }
  private async fetch(route: Route, op: Operation): Promise<RemoteResult> {
    const output = string(op.intent.args.output);
    let fd: number | undefined,
      stage = "",
      publicationAttempted = false;
    try {
      destination(output);
      const info = object(
        (
          await this.slack.call(route, "file-info", {
            file: op.intent.args.file,
          })
        ).file,
      );
      requireThat(
        info.id === op.intent.args.file &&
          typeof info.size === "number" &&
          info.size >= 0 &&
          info.size <= byteLimit,
        "invalid_file_metadata",
      );
      const response = await this.slack.download(
        route,
        string(info.url_private_download) || string(info.url_private),
      );
      requireThat(response.ok && response.body, "download_failed");
      stage = join(
        dirname(output),
        `.hobnob-${digest([op.resident, op.key])}.tmp`,
      );
      fd = openSync(
        stage,
        constants.O_CREAT |
          constants.O_EXCL |
          constants.O_WRONLY |
          constants.O_NOFOLLOW,
        0o600,
      );
      const staging = fstatSync(fd);
      this.store.checkpoint(
        op.resident,
        op.key,
        {
          phase: "downloading",
          stage,
          path: output,
          device: staging.dev,
          inode: staging.ino,
        },
        Date.now(),
      );
      let bytes = 0;
      const sha = createHash("sha256");
      const reader = response.body.getReader();
      try {
        while (true) {
          const part = await reader.read();
          if (part.done) break;
          bytes += part.value.length;
          requireThat(
            bytes <= byteLimit && bytes <= info.size,
            "download_size_mismatch",
          );
          sha.update(part.value);
          let offset = 0;
          while (offset < part.value.length)
            offset += writeSync(fd, part.value, offset);
        }
      } finally {
        await reader.cancel();
        reader.releaseLock();
      }
      requireThat(bytes === info.size, "download_size_mismatch");
      fsyncSync(fd);
      flushDirectory(dirname(output));
      const stat = fstatSync(fd),
        receipt = {
          path: output,
          bytes,
          sha256: sha.digest("hex"),
          stage,
          device: stat.dev,
          inode: stat.ino,
        };
      this.store.checkpoint(
        op.resident,
        op.key,
        { ...receipt, phase: "ready-to-publish" },
        Date.now(),
      );
      publicationAttempted = true;
      linkSync(stage, output);
      const linked = lstatSync(output);
      requireThat(
        linked.isFile() && linked.dev === stat.dev && linked.ino === stat.ino,
        "publication_identity_unknown",
      );
      flushDirectory(dirname(output));
      return { kind: "confirmed", receipt: { ...receipt, phase: "stored" } };
    } catch (error) {
      if (error instanceof StorageFailure) throw error;
      if (!publicationAttempted || object(error).code === "EEXIST") {
        if (stage && fd !== undefined) {
          try {
            unlinkSync(stage);
          } catch {
            /* No artifact was published. */
          }
        }
        const classified = classify(error);
        if (
          classified.kind === "rate-limited" ||
          classified.kind === "known-not-submitted"
        )
          return classified;
        return { kind: "rejected", reason: "fetch-not-published" };
      }
      // Keep the stage link when publication is possible. The store checkpoint
      // carries its identity even if directory sync or receipt persistence failed.
      return { kind: "unknown", reason: "local-publication-unresolved" };
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }
  cleanup(op: Operation): void {
    if (op.state !== "confirmed" || op.intent.action !== "fetch" || !op.receipt)
      return;
    const stage = string(op.receipt.stage);
    if (!stage) return;
    try {
      const stat = lstatSync(stage);
      if (
        stat.isFile() &&
        stat.dev === op.receipt.device &&
        stat.ino === op.receipt.inode
      )
        unlinkSync(stage);
    } catch {
      /* Receipt remains authoritative; a leftover private link is cleanup. */
    }
  }
  async reconcile(): Promise<void> {
    for (const person of this.store.residents())
      for (const op of this.store.operations(person.slug)) {
        if (op.intent.action !== "fetch") continue;
        if (op.state === "confirmed") {
          this.cleanup(op);
          continue;
        }
        if (
          op.state !== "unknown" ||
          !op.receipt ||
          op.receipt.phase !== "ready-to-publish"
        ) {
          // link() is forbidden until the ready checkpoint is durable. Even a
          // crash between create and the downloading checkpoint can leave only
          // an unpublished private inode at this operation-specific name.
          if (op.state === "unknown") {
            const output = string(op.intent.args.output);
            const stage = join(
              dirname(output),
              `.hobnob-${digest([op.resident, op.key])}.tmp`,
            );
            try {
              const stat = lstatSync(stage);
              if (
                stat.isFile() &&
                stat.nlink === 1 &&
                stat.uid === process.getuid?.() &&
                (stat.mode & 0o777) === 0o600 &&
                realpathSync(dirname(stage)) === dirname(stage)
              )
                unlinkSync(stage);
            } catch {
              /* No owned partial stage to clean. */
            }
          }
          continue;
        }
        let fd: number | undefined;
        try {
          const stage = lstatSync(string(op.receipt.stage)),
            output = lstatSync(string(op.receipt.path));
          if (
            !stage.isFile() ||
            !output.isFile() ||
            stage.dev !== output.dev ||
            stage.ino !== output.ino ||
            stage.dev !== op.receipt.device ||
            stage.ino !== op.receipt.inode ||
            stage.size !== op.receipt.bytes
          )
            continue;
          fd = input(string(op.receipt.path));
          if ((await hash(fd)) !== op.receipt.sha256) continue;
          flushDirectory(dirname(string(op.receipt.path)));
          const confirmed = this.store.finish(
            op.resident,
            op.key,
            "confirmed",
            { ...op.receipt, phase: "stored" },
            null,
            Date.now(),
          );
          this.cleanup(confirmed);
        } catch (error) {
          if (error instanceof StorageFailure) throw error;
          /* Missing or changed evidence remains unknown, never failure. */
        } finally {
          if (fd !== undefined) closeSync(fd);
        }
      }
  }
}

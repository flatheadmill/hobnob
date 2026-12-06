/** One bounded JSON request per connection; NDJSON responses allow a generated
 * operation key to be published before submission. A mode-0600 Unix socket is
 * local-user access control, not isolation between processes of that same user.
 * Operator commands have a separate socket and dispatch function. */
import {
  createServer,
  createConnection,
  type Server,
  type Socket,
} from "node:net";
import { chmodSync, lstatSync, unlinkSync } from "node:fs";
import {
  limits,
  object,
  Refusal,
  StorageFailure,
  requireThat,
} from "./model.js";
export type Emit = (value: unknown) => Promise<void>;
export type Handle = (request: unknown, emit: Emit) => Promise<void>;
async function emit(socket: Socket, value: unknown): Promise<void> {
  const text = JSON.stringify(value) + "\n";
  requireThat(Buffer.byteLength(text) <= 4 * 1024 * 1024, "response_too_large");
  if (socket.destroyed) return;
  if (!socket.write(text))
    await new Promise<void>((resolve, reject) => {
      socket.once("drain", resolve);
      socket.once("error", reject);
      socket.once("close", resolve);
    });
}
export async function listen(
  file: string,
  handler: Handle,
  fatal: () => void,
): Promise<{ quiesce(): void; close(): Promise<void> }> {
  // Caller has already acquired the lifetime owner lock. Only then is a socket
  // left by a dead generation safe to remove; connection refusal alone is not.
  try {
    const info = lstatSync(file);
    requireThat(
      info.isSocket() && info.uid === process.getuid?.(),
      "unsafe_socket_path",
    );
    unlinkSync(file);
  } catch (error) {
    if (object(error).code !== "ENOENT") throw error;
  }
  const peers = new Set<Socket>();
  let closing = false;
  const server: Server = createServer((socket) => {
    if (closing || peers.size >= 64) {
      socket.destroy();
      return;
    }
    peers.add(socket);
    socket.once("close", () => peers.delete(socket));
    socket.on("error", () => {});
    socket.setTimeout(60_000, () => socket.destroy());
    let bytes = Buffer.alloc(0),
      dispatched = false;
    socket.on("data", (chunk) => {
      if (dispatched || closing) {
        socket.destroy();
        return;
      }
      bytes = Buffer.concat([bytes, chunk]);
      if (bytes.length > limits.frameBytes) {
        socket.destroy();
        return;
      }
      if (!bytes.includes(10)) return;
      dispatched = true;
      let request: unknown;
      try {
        requireThat(bytes.indexOf(10) === bytes.length - 1, "invalid_frame");
        request = JSON.parse(bytes.toString("utf8"));
      } catch {
        void emit(socket, { error: "invalid_frame" })
          .finally(() => socket.end())
          .catch(() => socket.destroy());
        return;
      }
      let prepared = false;
      const heartbeat = setInterval(() => {
        void emit(socket, { type: "keepalive" }).catch(() => socket.destroy());
      }, 10_000);
      heartbeat.unref();
      void handler(request, (value) => {
        if (object(value).type === "prepared") prepared = true;
        return emit(socket, value);
      })
        .catch(async (error) => {
          if (error instanceof Refusal)
            await emit(socket, {
              error: error.code,
              ...(prepared ? { state: "unknown" } : {}),
            });
          else {
            if (
              error instanceof StorageFailure ||
              object(error).code === "ERR_SQLITE_ERROR"
            )
              fatal();
            await emit(socket, {
              error: "daemon_fault",
              ...(prepared ? { state: "unknown" } : {}),
            });
          }
        })
        .finally(() => {
          clearInterval(heartbeat);
          socket.end();
        })
        .catch(() => socket.destroy());
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(file, resolve);
  });
  chmodSync(file, 0o600);
  let closed: Promise<void> | undefined;
  const quiesce = () => {
    closing = true;
    closed ??= new Promise<void>((resolve) => server.close(() => resolve()));
  };
  return {
    quiesce,
    close: async () => {
      quiesce();
      for (const socket of peers) socket.destroy();
      await closed;
      try {
        unlinkSync(file);
      } catch {
        /* Already removed on shutdown. */
      }
    },
  };
}
export async function call(
  file: string,
  request: unknown,
  receive: (record: unknown) => void,
): Promise<void> {
  const frame = JSON.stringify(request) + "\n";
  requireThat(
    Buffer.byteLength(frame) <= limits.frameBytes,
    "request_too_large",
  );
  await new Promise<void>((resolve, reject) => {
    const socket = createConnection(file);
    let terminal = false;
    let buffer = Buffer.alloc(0),
      ended = false;
    socket.setTimeout(65_000, () =>
      socket.destroy(new Refusal("local_result_unknown")),
    );
    socket.on("connect", () => socket.write(frame));
    socket.on("error", () => reject(new Refusal("local_result_unknown")));
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length > 4 * 1024 * 1024) {
        socket.destroy(new Refusal("response_too_large"));
        return;
      }
      let end: number;
      while ((end = buffer.indexOf(10)) >= 0) {
        try {
          const value = JSON.parse(buffer.subarray(0, end).toString("utf8"));
          if (
            object(value).type !== "prepared" &&
            object(value).type !== "keepalive"
          )
            terminal = true;
          if (object(value).type !== "keepalive") receive(value);
        } catch {
          socket.destroy(new Refusal("invalid_response"));
          return;
        }
        buffer = buffer.subarray(end + 1);
      }
    });
    socket.on("end", () => {
      ended = true;
      buffer.length || !terminal
        ? reject(new Refusal("local_result_unknown"))
        : resolve();
    });
    socket.on("close", () => {
      if (!ended) reject(new Refusal("local_result_unknown"));
    });
  });
}

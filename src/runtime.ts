/**
 * Lifetime order: own -> open -> recover -> verify credentials -> connect ->
 * bind private sockets. No launchd dependency: the reviewed foreground caller
 * waits for this process and owns reporting unexpected exit. Planned stop does
 * not restart any resident. All filesystem state stays in one local directory.
 */
import { join } from "node:path";
import { mkdirSync, lstatSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { own } from "./owner.js";
import { Store } from "./store.js";
import { Intake } from "./intake.js";
import { Operations } from "./operations.js";
import { Slack } from "./slack.js";
import { Commands, mutations, request } from "./commands.js";
import { Connections, type ConnectionFactories } from "./connections.js";
import { Delivery, type SendDocument } from "./delivery.js";
import { Recovery } from "./recovery.js";
import { listen } from "./ipc.js";
import { name, object, requireThat, string, digest } from "./model.js";
import type { Credential } from "./credentials.js";
import { Files } from "./files.js";
import { Ledger } from "./ledger.js";
export interface RuntimeOptions {
  directory: string;
  reviewedSource: string;
  factories?: ConnectionFactories;
  send?: SendDocument;
  ledgerUrl?: string;
  drainMs?: number;
  // The executable supplies immediate process termination after a bounded drain.
  // An embedding must not keep using this generation after stopped resolves.
  terminate?: (failed: boolean) => void;
}
export function privateDirectory(directory: string): void {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = lstatSync(directory);
  requireThat(
    stat.isDirectory() &&
      !stat.isSymbolicLink() &&
      stat.uid === process.getuid?.() &&
      (stat.mode & 0o077) === 0,
    "unsafe_state_directory",
  );
}
export async function start(
  options: RuntimeOptions,
  credentials: Credential[],
): Promise<{ stopped: Promise<boolean>; stop(): Promise<void>; fail(): void }> {
  privateDirectory(options.directory);
  const release = own(join(options.directory, "owner.sqlite"));
  let store: Store;
  try {
    store = new Store(join(options.directory, "state.sqlite"));
    store.recover(Date.now());
    store.expire(Date.now());
  } catch (error) {
    release();
    throw error;
  }
  const generation = randomUUID();
  const slack = new Slack(
    Date.now,
    (op, evidence) =>
      store.checkpoint(op.resident, op.key, evidence, Date.now()),
    (route, channel, ts) =>
      store
        .operations(route.resident)
        .some(
          (op) =>
            op.state === "confirmed" &&
            op.intent.route === route.id &&
            ["say", "dm", "share"].includes(op.intent.action) &&
            op.receipt?.channel === channel &&
            op.receipt?.ts === ts &&
            op.receipt?.author === route.botUser,
        ),
  );
  const files = new Files(store, slack);
  const ledger = options.ledgerUrl
    ? new Ledger(store, options.ledgerUrl)
    : undefined;
  try {
    await files.reconcile();
  } catch (error) {
    store.close();
    release();
    throw error;
  }
  const operations = new Operations(store, {
    perform: (route, op) =>
      ["upload", "fetch"].includes(op.intent.action)
        ? files.perform(route, op)
        : slack.perform(route, op),
  });
  const intake = new Intake(store, Date.now, (route, event) =>
    operations.observe(route, event),
  );
  let failed = false,
    started = false,
    stopping: Promise<void> | undefined;
  let resolveStopped: (failed: boolean) => void;
  const stopped = new Promise<boolean>((resolve) => {
    resolveStopped = resolve;
  });
  const fatal = () => {
    failed = true;
    if (started) void stop();
  };
  const active = new Set<Promise<unknown>>();
  function track<T>(promise: Promise<T>): Promise<T> {
    active.add(promise);
    void promise.then(
      () => active.delete(promise),
      () => active.delete(promise),
    );
    return promise;
  }
  const connections = new Connections(
    store,
    slack,
    intake,
    fatal,
    options.factories,
  );
  const delivery = new Delivery(store, options.send),
    recovery = new Recovery(store, intake, slack);
  const commands = new Commands(store, operations, slack);
  let participant: Awaited<ReturnType<typeof listen>> | undefined,
    operator: Awaited<ReturnType<typeof listen>> | undefined;
  let timer: NodeJS.Timeout | undefined;
  const status = () => ({
    generation,
    reviewedSource: options.reviewedSource,
    pid: process.pid,
    socket: join(options.directory, "participant.socket"),
    failed,
    ledger: ledger?.status ?? { configured: false },
    apps: connections.apps,
    engines: store.bindings().map((binding) => {
      const active = connections.engines.find(
        (engine) =>
          engine.route === binding.route && engine.engine === binding.engine,
      );
      let importedGeneration: string | null = null;
      try {
        importedGeneration = string(
          JSON.parse(
            readFileSync(
              join(
                options.directory,
                `credential-${digest([binding.resident, binding.engine])}.json`,
              ),
              "utf8",
            ),
          ).generation,
        );
      } catch {
        /* No public import marker yet. */
      }
      return {
        ...binding,
        ...active,
        importedGeneration,
        status:
          !active ||
          (importedGeneration && importedGeneration !== active.generation)
            ? "pending-restart"
            : active.status,
      };
    }),
    recovery: recovery.coverage,
    residents: store.residents().map((person) => ({
      ...person,
      open: store.items(person.slug).filter((i) => i.status === "open").length,
      delivery: store
        .items(person.slug)
        .reduce<Record<string, number>>((counts, item) => {
          counts[item.delivery] = (counts[item.delivery] ?? 0) + 1;
          return counts;
        }, {}),
    })),
  });
  async function stop(): Promise<void> {
    return (stopping ??= (async () => {
      clearInterval(timer);
      participant?.quiesce();
      operator?.quiesce();
      recovery.stop();
      const disconnecting = connections.stop();
      let deadline: NodeJS.Timeout | undefined;
      const drained = await Promise.race([
        Promise.allSettled([disconnecting, ...active]).then(() => true),
        new Promise<false>((resolve) => {
          deadline = setTimeout(
            () => resolve(false),
            options.drainMs ?? 30_000,
          );
        }),
      ]);
      clearTimeout(deadline);
      await Promise.all([participant?.close(), operator?.close()]);
      try {
        store.serviceEvent(
          generation,
          failed ? "failure" : "stop",
          options.reviewedSource,
          Date.now(),
        );
        ledger?.tick();
      } catch {
        failed = true;
      } finally {
        ledger?.close();
        store.close();
        release();
        resolveStopped(failed);
        if (!drained) options.terminate?.(failed);
      }
    })());
  }
  try {
    await connections.start(credentials);
    requireThat(!failed, "startup_failed");
    participant = await listen(
      join(options.directory, "participant.socket"),
      (value, emit) =>
        track(
          (async () => {
            const req = request(value);
            if (req.command === "status") {
              await emit(status());
              return;
            }
            requireThat(req.command !== "stop", "operator_command_required");
            requireThat(req.resident, "resident_required");
            if (req.command === "hold") {
              const person = store.resident(req.resident);
              requireThat(
                !req.args.lineage || req.args.lineage === person.lineage,
                "lineage_mismatch",
              );
              await emit({
                held: person.lineage,
                inFlight: store.hold(
                  person.lineage,
                  string(req.args.reason),
                  Date.now(),
                ),
              });
              return;
            }
            if (mutations.has(req.command)) {
              const op = await commands.prepare(req);
              await emit({
                type: "prepared",
                resident: op.resident,
                operation: op.key,
                route: op.intent.route,
                state: op.state,
              });
              const outcome = await commands.submit(op);
              files.cleanup(outcome);
              await emit(outcome);
            } else await emit(await commands.inspect(req));
          })(),
        ),
      fatal,
    );
    operator = await listen(
      join(options.directory, "operator.socket"),
      async (value, emit) => {
        const req = object(value);
        // This socket is separate from participant dispatch. Same-UID software can
        // still open it; the terminal ceremony is an accident guard, not a sandbox.
        if (req.command === "stop") {
          await emit({ stopping: true });
          setImmediate(() => {
            void stop();
          });
          return;
        }
        requireThat(req.command === "reopen", "unsupported_operator_command");
        requireThat(
          Array.isArray(req.selected) &&
            req.selected.every((id) => typeof id === "string"),
          "selection_required",
        );
        store.reopen(
          name(string(req.lineage)),
          string(req.reason),
          req.selected as string[],
          Date.now(),
        );
        await emit({ reopened: req.lineage, selected: req.selected });
      },
      fatal,
    );
    store.serviceEvent(generation, "start", options.reviewedSource, Date.now());
    started = true;
    // Recovery and delivery run independently per engine/resident. Their network
    // calls never occupy a SQLite transaction or a sibling resident's send slot.
    const recovered = new Map<string, number>(),
      sweeping = new Set<string>();
    const recoverReady = () => {
      for (const engine of connections.engines) {
        if (
          engine.status !== "ready" ||
          recovered.get(engine.route) === engine.readyEpoch ||
          sweeping.has(engine.route)
        )
          continue;
        recovered.set(engine.route, engine.readyEpoch ?? 0);
        sweeping.add(engine.route);
        void track(recovery.sweep(store.route(engine.route)))
          .catch(fatal)
          .finally(() => sweeping.delete(engine.route));
      }
    };
    recoverReady();
    let maintenance = Date.now();
    timer = setInterval(() => {
      recoverReady();
      if (Date.now() - maintenance >= 60_000) {
        maintenance = Date.now();
        try {
          store.expire(maintenance);
        } catch {
          fatal();
          return;
        }
      }
      try {
        ledger?.tick();
      } catch {
        fatal();
        return;
      }
      void track(delivery.tick()).catch(fatal);
    }, 1000);
    return { stopped, stop, fail: fatal };
  } catch (error) {
    await stop();
    throw error;
  }
}

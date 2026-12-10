import type {
  ConnectionTestRequest,
  EngineId,
  TargetId,
  TargetsResponse,
  TestResult,
} from "@dpilot/shared";
import type { ConnectionConfig } from "../connections/types.ts";
import type { AdapterContext, DataAdapter, ExplorerAdapter } from "../engines/types.ts";
import type { SchemaAdapter } from "../schema/types.ts";

export interface Explorer {
  /** Dpilot servers and saved connections, with whether each can be browsed now. */
  targets(): Promise<TargetsResponse>;
  /** Runs `use` with the target's cached adapter; throws TargetError on failure. */
  run<T>(target: TargetId, use: (adapter: ExplorerAdapter) => Promise<T>): Promise<T>;
  /** Like `run`, with the target's cached data adapter and its context. */
  data<T>(
    target: TargetId,
    use: (adapter: DataAdapter, ctx: AdapterContext) => Promise<T>,
  ): Promise<T>;
  /** Like `run`, with the target's cached schema adapter, its context and its engine. */
  schema<T>(
    target: TargetId,
    use: (adapter: SchemaAdapter, ctx: AdapterContext, engine: EngineId) => Promise<T>,
  ): Promise<T>;
  /** Drops cached table metadata for `db` after its structure changed, and tells listeners. */
  invalidate(target: TargetId, db: string): void;
  /** Called by `invalidate`, so other caches of `db` (the overview) are dropped too. */
  onInvalidate(listener: (target: TargetId, db: string) => void): void;
  /** Connects once with unsaved settings and reports the outcome; never caches. */
  test(request: ConnectionTestRequest): Promise<TestResult>;
  /** Closes and drops the target's cached adapters, if any. */
  forget(target: TargetId): Promise<void>;
  /** The target's connection settings and context, for sessions that manage their own client. */
  resolve(target: TargetId): Promise<{ config: ConnectionConfig; ctx: AdapterContext }>;
  /** Closes only db's clients in the target's cached adapters, and awaits the listeners. */
  forgetDatabase(target: TargetId, db: string): Promise<void>;
  /** Called whenever a target's cached adapters are dropped: forgotten, or its config changed. */
  onForget(listener: (target: TargetId) => void): void;
  /** Called by orgetDatabase, before that database's clients close, and awaited. */
  onForgetDatabase(listener: (target: TargetId, db: string) => Promise<void>): void;
}

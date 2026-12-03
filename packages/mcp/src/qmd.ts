/**
 * Default QMD client resolution for the read tools.
 *
 * Mirrors `resolveWriteApiClient` laziness: a client is built per invocation
 * only when none was injected, so a misconfigured URL never breaks server
 * startup.
 */
import { type Logger, QmdClient } from "@ams/shared";

/** Collaborators a read tool needs to reach QMD. */
export interface QmdDeps {
  /** Pre-built client. When omitted, one is built from `qmdUrl` per invocation. */
  qmdClient?: QmdClient;
  /** QMD base URL used to build the default client. */
  qmdUrl: string;
  /** Structured logger for the per-invocation `tool:invoke:*` events. */
  logger: Logger;
}

/** Returns the injected client or constructs one from the configured QMD URL. */
export function resolveQmdClient(deps: QmdDeps): QmdClient {
  return deps.qmdClient ?? new QmdClient({ url: deps.qmdUrl });
}

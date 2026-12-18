import { defineCommand } from "citty";
import * as p from "@clack/prompts";
import { formatDatabaseCheckResult, runDatabaseCheck, type DatabaseCheckResult } from "@amber/adapters";

export interface DbCheckDeps {
  check?: () => Promise<DatabaseCheckResult>;
  log?: (message: string) => void;
}

export async function runAmberDbCheck(deps: DbCheckDeps = {}): Promise<boolean> {
  const check = deps.check ?? (() => runDatabaseCheck());
  const log = deps.log ?? ((message: string) => p.log.message(message));
  const result = await check();
  log(formatDatabaseCheckResult(result));
  return result.ok;
}

export const dbCheckCommand = defineCommand({
  meta: {
    name: "check",
    description: "Check the configured PostgreSQL database",
  },
  async run() {
    const ok = await runAmberDbCheck();
    if (!ok) process.exitCode = 1;
  },
});

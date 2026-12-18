import { describe, expect, it } from "vitest";
import { formatDatabaseCheckResult, runDatabaseCheck, type DatabaseClient } from "./database-check.js";

function fakeClient(responses: unknown[], disconnected: { value: boolean }): DatabaseClient {
  return {
    $queryRaw: async <T>() => responses.shift() as T,
    $disconnect: async () => { disconnected.value = true; },
  };
}

const databaseUrl = "postgresql://user:secret@example.com:5432/amber";

describe("runDatabaseCheck", () => {
  it("checks connection, schema, required columns, and row count without writes", async () => {
    const disconnected = { value: false };
    const result = await runDatabaseCheck(databaseUrl, {
      createClient: () => fakeClient([
        [{ ok: 1 }],
        [{ exists: true }],
        [{ column_name: "id" }, { column_name: "title" }, { column_name: "content" },
          { column_name: "sourceUrl" }, { column_name: "sourceType" }, { column_name: "author" },
          { column_name: "capturedAt" }, { column_name: "publishedAt" }, { column_name: "coverImage" },
          { column_name: "excerpt" }, { column_name: "wordCount" }, { column_name: "hasCode" },
          { column_name: "tags" }, { column_name: "readProgress" }, { column_name: "readAt" },
          { column_name: "lastOpenedAt" }, { column_name: "readCount" }, { column_name: "inboxAt" }],
        [{ count: BigInt(3) }],
      ], disconnected),
    });

    expect(result.ok).toBe(true);
    expect(result.checks.at(-1)?.message).toBe("Capture 记录数：3");
    expect(disconnected.value).toBe(true);
  });

  it("reports a missing schema without trying to count rows", async () => {
    let calls = 0;
    const result = await runDatabaseCheck(databaseUrl, {
      createClient: () => ({
        $queryRaw: async <T>() => {
          calls++;
          return (calls === 1 ? [{ ok: 1 }] : [{ exists: false }]) as T;
        },
        $disconnect: async () => {},
      }),
    });

    expect(result.ok).toBe(false);
    expect(result.checks.at(-1)?.message).toContain("pnpm db:push");
    expect(calls).toBe(2);
  });

  it("does not expose the database password in connection errors", async () => {
    const result = await runDatabaseCheck(databaseUrl, {
      createClient: () => ({
        $queryRaw: async () => { throw new Error("Can't reach database server"); },
        $disconnect: async () => {},
      }),
    });

    expect(result.ok).toBe(false);
    expect(formatDatabaseCheckResult(result)).not.toContain("secret");
  });
});

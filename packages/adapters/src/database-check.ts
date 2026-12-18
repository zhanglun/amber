import { Prisma, PrismaClient } from "@prisma/client";

const REQUIRED_CAPTURE_COLUMNS = [
  "id", "title", "content", "sourceUrl", "sourceType", "author",
  "capturedAt", "publishedAt", "coverImage", "excerpt", "wordCount",
  "hasCode", "tags", "readProgress", "readAt", "lastOpenedAt", "readCount",
  "inboxAt",
];

export interface DatabaseCheck {
  name: string;
  ok: boolean;
  message: string;
}

export interface DatabaseCheckResult {
  ok: boolean;
  checks: DatabaseCheck[];
}

export interface DatabaseClient {
  $queryRaw<T = unknown>(query: Prisma.Sql): Promise<T>;
  $disconnect(): Promise<void>;
}

export interface DatabaseCheckDeps {
  createClient?: (url: string) => DatabaseClient;
}

function defaultCreateClient(url: string): DatabaseClient {
  return new PrismaClient({ datasources: { db: { url } } });
}

function safeError(error: unknown, databaseUrl: string): string {
  const message = error instanceof Error ? error.message : String(error);
  try {
    const parsed = new URL(databaseUrl);
    parsed.password = "***";
    return message.replaceAll(databaseUrl, parsed.toString());
  } catch {
    return "数据库连接失败";
  }
}

/** 无写入地检查 PostgreSQL 连接、Amber 表结构和记录数。 */
export async function runDatabaseCheck(
  databaseUrl = process.env.DATABASE_URL,
  deps: DatabaseCheckDeps = {},
): Promise<DatabaseCheckResult> {
  if (!databaseUrl) {
    return { ok: false, checks: [{ name: "配置", ok: false, message: "未设置 DATABASE_URL" }] };
  }

  try {
    const parsed = new URL(databaseUrl);
    if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
      return {
        ok: false,
        checks: [{ name: "配置", ok: false, message: "DATABASE_URL 必须是 PostgreSQL 连接串" }],
      };
    }
  } catch {
    return { ok: false, checks: [{ name: "配置", ok: false, message: "DATABASE_URL 不是有效的连接串" }] };
  }

  const createClient = deps.createClient ?? defaultCreateClient;
  const client = createClient(databaseUrl);
  const checks: DatabaseCheck[] = [];

  try {
    await client.$queryRaw<{ ok: number }[]>(Prisma.sql`SELECT 1 AS ok`);
    checks.push({ name: "连接", ok: true, message: "数据库连接正常" });

    const tables = await client.$queryRaw<{ exists: boolean }[]>(Prisma.sql`
      SELECT EXISTS (
        SELECT 1
        FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'Capture'
      ) AS exists
    `);
    if (!tables[0]?.exists) {
      checks.push({ name: "Schema", ok: false, message: '缺少 public."Capture" 表，请运行 pnpm db:push' });
      return { ok: false, checks };
    }
    checks.push({ name: "Schema", ok: true, message: 'public."Capture" 表存在' });

    const columns = await client.$queryRaw<{ column_name: string }[]>(Prisma.sql`
      SELECT column_name
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'Capture'
    `);
    const actualColumns = new Set(columns.map(({ column_name }) => column_name));
    const missing = REQUIRED_CAPTURE_COLUMNS.filter((column) => !actualColumns.has(column));
    if (missing.length > 0) {
      checks.push({ name: "字段", ok: false, message: `缺少字段：${missing.join(", ")}` });
      return { ok: false, checks };
    }
    checks.push({ name: "字段", ok: true, message: `必需字段完整（${REQUIRED_CAPTURE_COLUMNS.length} 个）` });

    const rows = await client.$queryRaw<{ count: number | bigint }[]>(Prisma.sql`SELECT COUNT(*) AS count FROM "Capture"`);
    checks.push({ name: "数据", ok: true, message: `Capture 记录数：${String(rows[0]?.count ?? 0)}` });
    return { ok: true, checks };
  } catch (error) {
    checks.push({ name: "连接", ok: false, message: safeError(error, databaseUrl) });
    return { ok: false, checks };
  } finally {
    await client.$disconnect().catch(() => {});
  }
}

export function formatDatabaseCheckResult(result: DatabaseCheckResult): string {
  return result.checks
    .map((check) => `${check.ok ? "✓" : "✗"} ${check.name}: ${check.message}`)
    .join("\n");
}

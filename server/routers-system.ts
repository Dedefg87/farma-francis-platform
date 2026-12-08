import {
  router,
  publicProcedure,
  protectedProcedure,
  adminProcedure,
} from "./_core/trpc";
import { z } from "zod";
import { getDb } from "./db";
import { sql } from "drizzle-orm";

function normalizeRows(rawResult: unknown): any[] {
  let rows = rawResult;
  if (rawResult && typeof rawResult === "object") {
    if ("rows" in rawResult) {
      rows = (rawResult as any).rows;
    } else if (
      Array.isArray(rawResult) &&
      Array.isArray((rawResult as any)[0])
    ) {
      rows = (rawResult as any)[0];
    }
  }
  return Array.isArray(rows) ? rows : [];
}

function normalizeRow(row: any): any {
  if (Array.isArray(row)) {
    return {
      table_name: row[0],
      size_mb: row[1],
      table_rows: row[2],
    };
  }
  return row;
}

async function tableExists(db: any, tableName: string): Promise<boolean> {
  try {
    const rawResult = await db.execute(
      sql`SELECT table_name FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ${tableName}`
    );
    const rows = normalizeRows(rawResult);
    return rows.length > 0;
  } catch {
    return false;
  }
}

async function countRows(db: any, tableName: string): Promise<number> {
  try {
    const rawResult = await db.execute(
      sql`SELECT COUNT(*) as cnt FROM ${sql.identifier(tableName)}`
    );
    const rows = normalizeRows(rawResult);
    const normalized = normalizeRow(rows[0]);
    return Number(normalized?.cnt || 0);
  } catch {
    return 0;
  }
}

async function deleteOld(
  db: any,
  tableName: string,
  cutoff: Date
): Promise<number> {
  try {
    const result = await db.execute(
      sql`DELETE FROM ${sql.identifier(tableName)} WHERE created_at < ${sql.raw(cutoff.toISOString().slice(0, 19).replace("T", " "))}`
    );
    return (result as any).affectedRows || 0;
  } catch (error: any) {
    if (
      error.message?.includes("Unknown column") ||
      error.message?.includes("no such column")
    ) {
      return 0;
    }
    throw error;
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(2)} KB`;
  if (bytes < 1024 * 1024 * 1024)
    return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export const systemRouter = router({
  getStorage: publicProcedure.query(async () => {
    try {
      const db = await getDb();
      if (!db)
        return { success: true, source: "mock", disk: {}, appSize: "N/A" };

      const rawResult = await db.execute(sql`
        SELECT 
          ROUND(SUM(data_length + index_length) / 1024 / 1024, 2) as db_size_mb,
          SUM(table_rows) as total_rows
        FROM information_schema.tables 
        WHERE table_schema = DATABASE()
      `);
      const rows = normalizeRows(rawResult);
      const row = normalizeRow(rows[0]);
      const dbSizeMb = Number(row?.db_size_mb || 0);
      const totalRows = Number(row?.total_rows || 0);

      return {
        success: true,
        source: "database",
        disk: {
          filesystem: "mysql",
          size: `${dbSizeMb} MB`,
          used: `${dbSizeMb} MB`,
          available: "N/A",
          usePct: "0%",
          mounted: "/var/lib/mysql",
        },
        appSize: `${dbSizeMb} MB`,
        totalRows,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  }),

  getDatabaseSize: adminProcedure.query(async () => {
    const db = await getDb();
    if (!db) throw new Error("Database unavailable");

    const rawResult = await db.execute(sql`
      SELECT ROUND(SUM(data_length + index_length) / 1024 / 1024, 2) as size_mb 
      FROM information_schema.tables 
      WHERE table_schema = DATABASE()
    `);
    const rows = normalizeRows(rawResult);
    const row = normalizeRow(rows[0]);
    const size_mb = Number(row?.size_mb || 0);

    return { success: true, size_mb, timestamp: new Date().toISOString() };
  }),

  getTableStats: adminProcedure.query(async () => {
    const db = await getDb();
    if (!db) throw new Error("Database unavailable");

    try {
      const rawResult = await db.execute(sql`
        SELECT 
          table_name, 
          ROUND((data_length + index_length) / 1024 / 1024, 2) as size_mb, 
          table_rows 
        FROM information_schema.tables 
        WHERE table_schema = DATABASE() 
          AND table_name NOT LIKE '\_%' 
          AND table_name NOT IN ('schema_migrations', 'migrations', '_migrations_applied')
        ORDER BY (data_length + index_length) DESC
      `);

      const rows = normalizeRows(rawResult);
      console.log("[getTableStats] raw rows count:", rows.length);

      const tables = rows.map((row: any) => {
        const normalized = normalizeRow(row);
        return {
          table_name: normalized.table_name || "unknown",
          size_mb: Number(normalized.size_mb || 0),
          table_rows: Number(normalized.table_rows || 0),
        };
      });

      return { success: true, tables, timestamp: new Date().toISOString() };
    } catch (error: unknown) {
      console.error("[getTableStats] Error:", error);
      // Fallback: try a simpler query without size info
      try {
        const fallbackResult = await db.execute(sql`
          SHOW TABLES
        `);
        const rows = normalizeRows(fallbackResult);
        const tables = rows.map((row: any, idx: number) => ({
          table_name: String(Object.values(row)[0] || `table_${idx}`),
          size_mb: 0,
          table_rows: 0,
        }));
        return {
          success: true,
          tables,
          timestamp: new Date().toISOString(),
          fallback: true,
        };
      } catch (fallbackError) {
        console.error("[getTableStats] Fallback also failed:", fallbackError);
        throw new Error(`Failed to fetch table stats: ${String(error)}`);
      }
    }
  }),

  clean: adminProcedure
    .input(
      z.object({
        types: z
          .array(
            z.enum([
              "logs",
              "sessions",
              "messages",
              "executions",
              "broadcast",
              "notifications",
            ])
          )
          .optional(),
      })
    )
    .mutation(async ({ input }) => {
      const { types } = input;
      const results: any[] = [];
      const db = await getDb();
      if (!db) throw new Error("Database unavailable");

      // Clean logs
      if (!types || types.includes("logs")) {
        const cutoffDate = new Date();
        cutoffDate.setDate(cutoffDate.getDate() - 30);
        const logTables = [
          "system_logs",
          "audit_logs",
          "crm_audit_logs",
          "workflow_executions",
          "execution_data",
        ];
        let totalDeleted = 0,
          tablesFound = 0;

        for (const tableName of logTables) {
          try {
            if (await tableExists(db, tableName)) {
              const deleted = await deleteOld(db, tableName, cutoffDate);
              tablesFound++;
              totalDeleted += deleted;
            }
          } catch (e: any) {
            if (!e.message?.includes("does not exist")) {
              console.log(`[System/Clean] Error ${tableName}: ${e.message}`);
            }
          }
        }
        results.push({
          type: "logs",
          deleted: totalDeleted,
          message: `Removed ${totalDeleted} log entries from ${tablesFound} table${tablesFound !== 1 ? "s" : ""}`,
        });
      }

      // Clean sessions
      if (!types || types.includes("sessions")) {
        const exists = await tableExists(db, "sessions");
        if (exists) {
          const cutoffDate = new Date();
          cutoffDate.setDate(cutoffDate.getDate() - 7);
          try {
            const deleted = await deleteOld(db, "sessions", cutoffDate);
            results.push({
              type: "sessions",
              deleted,
              message: `Removed ${deleted} expired sessions`,
            });
          } catch (e) {
            try {
              await db.execute(
                sql`DELETE FROM sessions WHERE expires_at < ${sql.raw(cutoffDate.toISOString().slice(0, 19).replace("T", " "))}`
              );
              results.push({
                type: "sessions",
                deleted: 0,
                message: `Removed sessions (via DELETE)`,
              });
            } catch (e2) {
              results.push({
                type: "sessions",
                deleted: 0,
                message: `Error: ${e2.message}`,
              });
            }
          }
        } else {
          results.push({
            type: "sessions",
            deleted: 0,
            message: "Sessions table not found",
          });
        }
      }

      // Clean old messages
      if (!types || types.includes("messages")) {
        const cutoffDate = new Date();
        cutoffDate.setDate(cutoffDate.getDate() - 90);
        try {
          const deleted = await deleteOld(
            db,
            "conversation_messages",
            cutoffDate
          );
          results.push({
            type: "messages",
            deleted,
            message: `Removed ${deleted} old messages (older than 90 days)`,
          });
        } catch (e: any) {
          results.push({
            type: "messages",
            deleted: 0,
            message: `Error: ${e.message}`,
          });
        }
      }

      // Clean executions
      if (!types || types.includes("executions")) {
        const cutoffDate = new Date();
        cutoffDate.setDate(cutoffDate.getDate() - 30);
        const execTables = ["flow_executions", "execution_logs"];
        let totalDeleted = 0,
          tablesFound = 0;
        for (const tableName of execTables) {
          try {
            if (await tableExists(db, tableName)) {
              const deleted = await deleteOld(db, tableName, cutoffDate);
              tablesFound++;
              totalDeleted += deleted;
            }
          } catch {}
        }
        results.push({
          type: "executions",
          deleted: totalDeleted,
          message: `Removed ${totalDeleted} execution logs`,
        });
      }

      // Clean broadcast
      if (!types || types.includes("broadcast")) {
        const cutoffDate = new Date();
        cutoffDate.setDate(cutoffDate.getDate() - 30);
        const broadcastTables = [
          "broadcast_messages",
          "broadcast_members_sent",
        ];
        let totalDeleted = 0,
          tablesFound = 0;
        for (const tableName of broadcastTables) {
          try {
            if (await tableExists(db, tableName)) {
              const deleted = await deleteOld(db, tableName, cutoffDate);
              tablesFound++;
              totalDeleted += deleted;
            }
          } catch {}
        }
        results.push({
          type: "broadcast",
          deleted: totalDeleted,
          message: `Removed ${totalDeleted} broadcast entries`,
        });
      }

      // Clean notifications
      if (!types || types.includes("notifications")) {
        const cutoffDate = new Date();
        cutoffDate.setDate(cutoffDate.getDate() - 30);
        try {
          const deleted = await deleteOld(db, "notifications", cutoffDate);
          results.push({
            type: "notifications",
            deleted,
            message: `Removed ${deleted} old notifications`,
          });
        } catch {}
      }

      return { success: true, results, timestamp: new Date().toISOString() };
    }),

  cleanDatabase: adminProcedure
    .input(
      z.object({ confirm: z.boolean(), tables: z.array(z.string()).optional() })
    )
    .mutation(async ({ input }) => {
      const { confirm, tables: customTables } = input;
      if (!confirm) throw new Error("Confirmation required");

      const db = await getDb();
      if (!db) throw new Error("Database unavailable");

      const defaultTables = [
        "system_logs",
        "audit_logs",
        "crm_audit_logs",
        "workflow_executions",
        "execution_data",
        "execution_logs",
        "flow_executions",
        "notifications",
        "sessions",
        "broadcast_messages",
        "broadcast_members_sent",
        "webhook_logs",
        "quick_replies_cache",
        "processed_webhook_messages",
        "received_messages",
      ];

      const tables = customTables?.length ? customTables : defaultTables;
      const results: any[] = [];

      for (const tableName of tables) {
        try {
          const exists = await tableExists(db, tableName);
          if (!exists) {
            results.push({
              table: tableName,
              success: false,
              rows: 0,
              message: "Table not found",
            });
            continue;
          }
          const beforeCount = await countRows(db, tableName);

          // Skip tables with foreign key constraints that shouldn't be truncated
          const skipTruncate = [
            "conversation_messages",
            "conversations",
            "customers",
            "users",
            "employees",
            "tickets",
            "leads",
          ];
          let truncated = false;

          if (!skipTruncate.includes(tableName)) {
            try {
              await db.execute(sql.raw(`TRUNCATE TABLE ${tableName}`));
              truncated = true;
            } catch (e) {
              // fallback to DELETE
            }
          }

          if (!truncated) {
            await db.execute(sql.raw(`DELETE FROM ${tableName}`));
          }

          results.push({
            table: tableName,
            success: true,
            rows: beforeCount,
            message: `Table ${tableName}: ${beforeCount} row${beforeCount !== 1 ? "s" : ""} removed`,
          });
        } catch (e: any) {
          results.push({
            table: tableName,
            success: false,
            rows: 0,
            error: e.message,
          });
        }
      }

      // Optimize tables
      for (const tableName of tables) {
        try {
          if (await tableExists(db, tableName)) {
            await db.execute(sql.raw(`OPTIMIZE TABLE ${tableName}`));
          }
        } catch (e) {
          console.warn(`[System/Optimize] ${tableName}: ${e.message}`);
        }
      }

      return {
        success: true,
        results,
        message: "Database cleanup completed",
        timestamp: new Date().toISOString(),
      };
    }),

  getHealth: publicProcedure.query(async () => {
    try {
      const db = await getDb();
      if (!db) return { success: true, db: "unavailable" };

      await db.execute(sql`SELECT 1 as ok`);
      return { success: true, db: "ok", timestamp: new Date().toISOString() };
    } catch {
      return {
        success: true,
        db: "unavailable",
        timestamp: new Date().toISOString(),
      };
    }
  }),

  getSystemInfo: adminProcedure.query(async () => {
    const db = await getDb();
    const dbSizeResult = await db?.execute(sql`
      SELECT ROUND(SUM(data_length + index_length) / 1024 / 1024, 2) as size_mb 
      FROM information_schema.tables 
      WHERE table_schema = DATABASE()
    `);
    const rows = normalizeRows(dbSizeResult!);
    const row = normalizeRow(rows[0]);
    const dbSizeMb = Number(row?.size_mb || 0);

    return {
      success: true,
      environment: process.env.NODE_ENV || "development",
      nodeVersion: process.version,
      platform: process.platform,
      uptime: process.uptime(),
      memoryUsage: process.memoryUsage(),
      database: {
        size_mb: dbSizeMb,
        status: db ? "connected" : "disconnected",
      },
      timestamp: new Date().toISOString(),
    };
  }),

  debugDb: publicProcedure.query(async () => {
    const dbUrl = process.env.DATABASE_URL || "";
    const db = await getDb();
    return {
      hasDb: !!db,
      hasDatabaseUrl: !!dbUrl,
      urlLength: dbUrl.length,
      urlPreview: dbUrl.substring(0, 60) + "...",
    };
  }),
});

import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../common/database.service';
import { ModelRouterService } from '../models/model-router.service';

interface DbStatsRow {
  documents_count: string;
  chunks_count: string;
  audit_logs_count: string;
  db_size: string;
  pgvector_version: string | null;
}

@Injectable()
export class OperationsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly modelRouter: ModelRouterService,
  ) {}

  async getHealthReport() {
    const aiConfig = this.modelRouter.getConfigSummary();
    const aiReachability = await this.modelRouter.checkReachability();

    try {
      await this.db.ping();
      const statsResult = await this.db.query<DbStatsRow>(
        `SELECT
           (SELECT COUNT(*) FROM documents)::text AS documents_count,
           (SELECT COUNT(*) FROM document_chunks)::text AS chunks_count,
           (SELECT COUNT(*) FROM query_audit_logs)::text AS audit_logs_count,
           pg_size_pretty(pg_database_size(current_database())) AS db_size,
           (SELECT extversion FROM pg_extension WHERE extname = 'vector') AS pgvector_version`,
      );
      const stats = statsResult.rows[0];
      const pgvectorEnabled = Boolean(stats?.pgvector_version);
      const isHealthy = pgvectorEnabled && aiReachability.reachable;

      return {
        httpStatus: pgvectorEnabled ? 200 : 503,
        body: {
          status: !pgvectorEnabled ? 'unhealthy' : isHealthy ? 'ok' : 'degraded',
          timestamp: new Date().toISOString(),
          database: {
            connected: true,
            pgvector: pgvectorEnabled,
            pgvectorVersion: stats?.pgvector_version ?? null,
            databaseSize: stats?.db_size ?? null,
            counts: {
              documents: Number(stats?.documents_count ?? 0),
              documentChunks: Number(stats?.chunks_count ?? 0),
              queryAuditLogs: Number(stats?.audit_logs_count ?? 0),
            },
          },
          ai: {
            ...aiConfig,
            ...aiReachability,
          },
        },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        httpStatus: 503,
        body: {
          status: 'unhealthy',
          timestamp: new Date().toISOString(),
          database: {
            connected: false,
            pgvector: false,
            error: message,
          },
          ai: {
            ...aiConfig,
            ...aiReachability,
          },
        },
      };
    }
  }
}


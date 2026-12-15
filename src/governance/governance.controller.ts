import { Controller, Get, Query, Res, UseGuards } from '@nestjs/common';
import { Response } from 'express';
import { DatabaseService } from '../common/database.service';
import { GovernanceGuard, Roles } from './governance.guard';

interface DocumentExportRow {
  id: string;
  title: string;
  filename: string;
  mime_type: string;
  department: string;
  min_role: string;
  checksum_sha256: string;
  uploaded_by: string;
  created_at: Date;
}

interface ChunkExportRow {
  id: string;
  document_id: string;
  chunk_index: number;
  page_number: number | null;
  content: string;
  embedding_text?: string;
  created_at: Date;
}

interface AuditExportRow {
  id: string;
  actor_id: string;
  actor_role: string;
  actor_department: string;
  query_text: string;
  cited_document_ids: string[];
  model_provider: string;
  latency_ms: number;
  created_at: Date;
}

@Controller('api/v1/governance')
@UseGuards(GovernanceGuard)
export class GovernanceController {
  constructor(private readonly db: DatabaseService) {}

  @Get('export')
  @Roles('admin')
  async exportInstitutionalData(
    @Query('includeEmbeddings') includeEmbeddings: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const withVectors = includeEmbeddings?.toLowerCase() === 'true';

    const documentsResult = await this.db.query<DocumentExportRow>(
      `SELECT id, title, filename, mime_type, department, min_role, checksum_sha256, uploaded_by, created_at
       FROM documents
       ORDER BY created_at ASC`,
    );

    const chunkColumns = withVectors
      ? 'id, document_id, chunk_index, page_number, content, embedding::text AS embedding_text, created_at'
      : 'id, document_id, chunk_index, page_number, content, created_at';

    const chunksResult = await this.db.query<ChunkExportRow>(
      `SELECT ${chunkColumns}
       FROM document_chunks
       ORDER BY document_id ASC, chunk_index ASC`,
    );

    const auditResult = await this.db.query<AuditExportRow>(
      `SELECT id, actor_id, actor_role, actor_department, query_text, cited_document_ids, model_provider, latency_ms, created_at
       FROM query_audit_logs
       ORDER BY created_at ASC`,
    );

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const payload = {
      schemaVersion: '0.1.0',
      exportedAt: new Date().toISOString(),
      includeEmbeddings: withVectors,
      counts: {
        documents: documentsResult.rowCount ?? documentsResult.rows.length,
        documentChunks: chunksResult.rowCount ?? chunksResult.rows.length,
        queryAuditLogs: auditResult.rowCount ?? auditResult.rows.length,
      },
      documents: documentsResult.rows,
      documentChunks: chunksResult.rows,
      queryAuditLogs: auditResult.rows,
    };

    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="pbb-export-${timestamp}.json"`);
    res.status(200).send(JSON.stringify(payload, null, 2));
  }
}


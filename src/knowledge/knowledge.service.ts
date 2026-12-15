import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { createHash } from 'crypto';
import * as path from 'path';
import { DatabaseService, formatPgVector } from '../common/database.service';
import {
  ActorContext,
  canActorAccessDepartment,
  canActorAssignRole,
  getAllowedMinRoles,
  normalizeDepartment,
  normalizeRole,
} from '../governance/roles.util';
import { ModelRouterService } from '../models/model-router.service';
import {
  PageSegment,
  chunkSegmentsWithOverlap,
  extractPdfPages,
  normalizeText,
  parseCsvToStructuredText,
} from './chunker.util';
import { IngestDocumentDto } from './dto/ingest-document.dto';
import { QueryKnowledgeDto } from './dto/query-knowledge.dto';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

interface DocumentRow {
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

interface DocumentListRow extends DocumentRow {
  chunk_count: string;
}

interface HybridChunkRow {
  chunk_id: string;
  document_id: string;
  title: string;
  filename: string;
  department: string;
  min_role: string;
  chunk_index: number;
  page_number: number | null;
  content: string;
  vector_score: number;
  raw_fts_score: number;
  hybrid_score: number;
}

@Injectable()
export class KnowledgeService {
  constructor(
    private readonly db: DatabaseService,
    private readonly modelRouter: ModelRouterService,
  ) {}

  async ingestDocument(
    actor: ActorContext,
    file: Express.Multer.File | undefined,
    body: IngestDocumentDto,
  ) {
    const department = normalizeDepartment(body.department || 'general');
    if (!department) {
      throw new BadRequestException('Department cannot be empty');
    }

    const rawMinRole = body.min_role || 'staff';
    const minRole = normalizeRole(rawMinRole);
    if (!minRole) {
      throw new BadRequestException(
        `Invalid min_role "${rawMinRole}". Expected one of: staff, manager, admin`,
      );
    }

    if (!canActorAccessDepartment(actor.role, actor.department, department)) {
      throw new ForbiddenException(
        `Role "${actor.role}" in department "${actor.department}" cannot ingest documents into department "${department}"`,
      );
    }

    if (!canActorAssignRole(actor.role, minRole)) {
      throw new ForbiddenException(
        `Role "${actor.role}" cannot assign min_role "${minRole}" higher than its own rank`,
      );
    }

    const extracted = await this.extractSegments(file, body);
    const combinedNormalized = normalizeText(extracted.segments.map((s) => s.text).join('\n\n'));

    if (!combinedNormalized) {
      throw new UnprocessableEntityException(
        'Document yielded no extractable text (empty file or scanned-only PDF)',
      );
    }

    const checksumSha256 = createHash('sha256').update(combinedNormalized, 'utf8').digest('hex');

    const existing = await this.db.query<{ id: string; title: string }>(
      'SELECT id, title FROM documents WHERE checksum_sha256 = $1',
      [checksumSha256],
    );
    if (existing.rows.length > 0) {
      throw new ConflictException({
        message: 'Identical document content is already indexed',
        existingDocumentId: existing.rows[0].id,
        checksumSha256,
      });
    }

    const chunks = chunkSegmentsWithOverlap(extracted.segments, 800, 150);
    if (chunks.length === 0) {
      throw new UnprocessableEntityException('Document produced zero indexable chunks');
    }

    const embeddings = await this.modelRouter.generateEmbeddings(chunks.map((c) => c.content));

    try {
      const inserted = await this.db.withTransaction(async (client) => {
        const docResult = await client.query<DocumentRow>(
          `INSERT INTO documents (
             title, filename, mime_type, department, min_role, checksum_sha256, uploaded_by
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING id, title, filename, mime_type, department, min_role, checksum_sha256, uploaded_by, created_at`,
          [
            extracted.title,
            extracted.filename,
            extracted.mimeType,
            department,
            minRole,
            checksumSha256,
            actor.id,
          ],
        );
        const doc = docResult.rows[0];

        for (let i = 0; i < chunks.length; i++) {
          const chunk = chunks[i];
          const vectorLiteral = formatPgVector(embeddings[i]);
          await client.query(
            `INSERT INTO document_chunks (
               document_id, chunk_index, page_number, content, embedding
             )
             VALUES ($1, $2, $3, $4, $5::vector)`,
            [doc.id, chunk.chunkIndex, chunk.pageNumber, chunk.content, vectorLiteral],
          );
        }

        return doc;
      });

      return {
        documentId: inserted.id,
        title: inserted.title,
        filename: inserted.filename,
        mimeType: inserted.mime_type,
        department: inserted.department,
        minRole: inserted.min_role,
        checksumSha256: inserted.checksum_sha256,
        uploadedBy: inserted.uploaded_by,
        chunkCount: chunks.length,
        createdAt: inserted.created_at,
      };
    } catch (error: unknown) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        (error as { code: string }).code === '23505'
      ) {
        throw new ConflictException('Identical document content is already indexed');
      }
      throw error;
    }
  }

  async listDocuments(actor: ActorContext) {
    const allowedRoles = getAllowedMinRoles(actor.role);
    const isAdmin = actor.role === 'admin';

    const result = await this.db.query<DocumentListRow>(
      `SELECT
         d.id,
         d.title,
         d.filename,
         d.mime_type,
         d.department,
         d.min_role,
         d.checksum_sha256,
         d.uploaded_by,
         d.created_at,
         COUNT(dc.id)::text AS chunk_count
       FROM documents d
       LEFT JOIN document_chunks dc ON dc.document_id = d.id
       WHERE d.min_role = ANY($1::text[])
         AND ($2::boolean = TRUE OR d.department = 'general' OR d.department = $3)
       GROUP BY d.id
       ORDER BY d.created_at DESC`,
      [allowedRoles, isAdmin, actor.department],
    );

    return result.rows.map((row) => ({
      id: row.id,
      title: row.title,
      filename: row.filename,
      mimeType: row.mime_type,
      department: row.department,
      minRole: row.min_role,
      checksumSha256: row.checksum_sha256,
      uploadedBy: row.uploaded_by,
      chunkCount: Number(row.chunk_count),
      createdAt: row.created_at,
    }));
  }

  async deleteDocument(id: string) {
    if (!UUID_REGEX.test(id)) {
      throw new BadRequestException(`Invalid document UUID: "${id}"`);
    }

    const result = await this.db.query<{ id: string; title: string }>(
      'DELETE FROM documents WHERE id = $1 RETURNING id, title',
      [id],
    );

    if (result.rows.length === 0) {
      throw new NotFoundException(`Document "${id}" not found`);
    }

    return {
      deleted: true,
      documentId: result.rows[0].id,
      title: result.rows[0].title,
    };
  }

  async queryKnowledge(actor: ActorContext, dto: QueryKnowledgeDto) {
    const startMs = Date.now();
    const topK = dto.topK ?? 5;
    const question = dto.question.trim();

    const [queryEmbedding] = await this.modelRouter.generateEmbeddings([question]);
    const vectorLiteral = formatPgVector(queryEmbedding);
    const allowedRoles = getAllowedMinRoles(actor.role);
    const isAdmin = actor.role === 'admin';

    const chunksResult = await this.db.query<HybridChunkRow>(
      `WITH authorized_chunks AS (
         SELECT
           dc.id AS chunk_id,
           dc.document_id,
           d.title,
           d.filename,
           d.department,
           d.min_role,
           dc.chunk_index,
           dc.page_number,
           dc.content,
           (1 - (dc.embedding <=> $1::vector)) AS vector_score,
           ts_rank_cd(dc.search_tsv, plainto_tsquery('english', $2)) AS raw_fts_score
         FROM document_chunks dc
         INNER JOIN documents d ON d.id = dc.document_id
         WHERE d.min_role = ANY($3::text[])
           AND (
             $4::boolean = TRUE
             OR d.department = 'general'
             OR d.department = $5
           )
       )
       SELECT
         chunk_id,
         document_id,
         title,
         filename,
         department,
         min_role,
         chunk_index,
         page_number,
         content,
         vector_score,
         raw_fts_score,
         (0.7 * GREATEST(vector_score, 0) + 0.3 * (raw_fts_score / (1.0 + raw_fts_score))) AS hybrid_score
       FROM authorized_chunks
       ORDER BY hybrid_score DESC
       LIMIT $6`,
      [vectorLiteral, question, allowedRoles, isAdmin, actor.department, topK],
    );

    const rows = chunksResult.rows;
    if (rows.length === 0) {
      const latencyMs = Date.now() - startMs;
      await this.recordAuditLog(actor, question, [], 'policy-refusal', latencyMs);

      return {
        answer:
          'I cannot answer this question because no authorized records matching your role and department permissions are currently indexed.',
        citations: [],
        model: null,
        latencyMs,
      };
    }

    const systemPrompt = [
      'You are Private Business Brain, an institutional knowledge assistant.',
      'Answer strictly and exclusively using the provided authorized context chunks.',
      'Cite every factual statement inline using the exact format [Title | Chunk #N].',
      'If the authorized context does not contain enough information to answer the question, explicitly state that the authorized records do not contain that information and do not speculate or extrapolate.',
    ].join(' ');

    const contextBlock = rows
      .map(
        (row) =>
          `[${row.title} | Chunk #${row.chunk_index}]` +
          (row.page_number ? ` (Page ${row.page_number})` : '') +
          `\n${row.content}`,
      )
      .join('\n\n---\n\n');

    const userPrompt = `Authorized Context:\n${contextBlock}\n\nQuestion:\n${question}`;
    const completion = await this.modelRouter.generateCompletion(systemPrompt, userPrompt);

    const citedDocumentIds = Array.from(new Set(rows.map((r) => r.document_id)));
    const latencyMs = Date.now() - startMs;

    await this.recordAuditLog(actor, question, citedDocumentIds, completion.provider, latencyMs);

    return {
      answer: completion.text,
      citations: rows.map((row) => ({
        documentId: row.document_id,
        title: row.title,
        filename: row.filename,
        department: row.department,
        chunkIndex: row.chunk_index,
        pageNumber: row.page_number,
        score: Number(Number(row.hybrid_score).toFixed(4)),
        excerpt: row.content.slice(0, 240),
      })),
      model: completion.model,
      latencyMs,
    };
  }

  private async recordAuditLog(
    actor: ActorContext,
    queryText: string,
    citedDocumentIds: string[],
    modelProvider: string,
    latencyMs: number,
  ): Promise<void> {
    await this.db.query(
      `INSERT INTO query_audit_logs (
         actor_id, actor_role, actor_department, query_text, cited_document_ids, model_provider, latency_ms
       )
       VALUES ($1, $2, $3, $4, $5::uuid[], $6, $7)`,
      [
        actor.id,
        actor.role,
        actor.department,
        queryText,
        citedDocumentIds,
        modelProvider,
        latencyMs,
      ],
    );
  }

  private async extractSegments(
    file: Express.Multer.File | undefined,
    body: IngestDocumentDto,
  ): Promise<{
    title: string;
    filename: string;
    mimeType: string;
    segments: PageSegment[];
  }> {
    if (file) {
      if (!file.buffer || file.buffer.length === 0) {
        throw new BadRequestException('Uploaded file is empty');
      }

      const filename = path.basename(file.originalname || 'upload.txt');
      const ext = path.extname(filename).toLowerCase();
      const title = body.title?.trim() || path.basename(filename, ext) || filename;

      if (ext === '.pdf' || file.mimetype === 'application/pdf') {
        const segments = await extractPdfPages(file.buffer);
        return {
          title,
          filename,
          mimeType: 'application/pdf',
          segments,
        };
      }

      if (ext === '.csv' || file.mimetype === 'text/csv') {
        const text = parseCsvToStructuredText(file.buffer.toString('utf8'));
        return {
          title,
          filename,
          mimeType: 'text/csv',
          segments: [{ pageNumber: null, text }],
        };
      }

      if (ext === '.md' || ext === '.markdown' || file.mimetype === 'text/markdown') {
        const text = normalizeText(file.buffer.toString('utf8'));
        return {
          title,
          filename,
          mimeType: 'text/markdown',
          segments: [{ pageNumber: null, text }],
        };
      }

      if (ext === '.txt' || !ext || file.mimetype.startsWith('text/')) {
        const text = normalizeText(file.buffer.toString('utf8'));
        return {
          title,
          filename,
          mimeType: 'text/plain',
          segments: [{ pageNumber: null, text }],
        };
      }

      throw new BadRequestException(
        `Unsupported file type "${ext || file.mimetype}". Supported formats: .txt, .md, .csv, .pdf`,
      );
    }

    if (body.content && body.content.trim().length > 0) {
      const title = body.title?.trim();
      if (!title) {
        throw new BadRequestException('Field "title" is required for JSON document ingestion');
      }
      const slug = title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');
      return {
        title,
        filename: `${slug || 'document'}.txt`,
        mimeType: 'text/plain',
        segments: [{ pageNumber: null, text: normalizeText(body.content) }],
      };
    }

    throw new BadRequestException(
      'Provide either a multipart "file" upload or JSON "title" and "content" fields',
    );
  }
}


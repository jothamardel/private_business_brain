import { ConflictException, ForbiddenException } from '@nestjs/common';
import { DatabaseService } from '../common/database.service';
import { ActorContext } from '../governance/roles.util';
import { EXPECTED_EMBEDDING_DIMENSION, ModelRouterService } from '../models/model-router.service';
import { KnowledgeService } from './knowledge.service';

describe('KnowledgeService', () => {
  const zeroVec = Array.from({ length: EXPECTED_EMBEDDING_DIMENSION }, () => 0.1);
  const staffActor: ActorContext = { id: 'staff-1', role: 'staff', department: 'engineering' };
  const adminActor: ActorContext = { id: 'admin-1', role: 'admin', department: 'admin' };

  function makeService(dbMock: Partial<DatabaseService>, routerMock: Partial<ModelRouterService>) {
    return new KnowledgeService(
      dbMock as DatabaseService,
      routerMock as ModelRouterService,
    );
  }

  it('forbids staff from uploading to another department or higher min_role', async () => {
    const service = makeService({}, {});

    await expect(
      service.ingestDocument(staffActor, undefined, {
        title: 'Secret',
        content: 'Restricted',
        department: 'finance',
        min_role: 'staff',
      }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      service.ingestDocument(staffActor, undefined, {
        title: 'Exec',
        content: 'Restricted',
        department: 'general',
        min_role: 'admin',
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('returns ConflictException (409) when duplicate checksum is detected', async () => {
    const dbMock: Partial<DatabaseService> = {
      query: jest.fn().mockResolvedValue({ rows: [{ id: 'doc-123', title: 'Existing' }] }),
    };
    const service = makeService(dbMock, {});

    await expect(
      service.ingestDocument(adminActor, undefined, {
        title: 'Staff Guide',
        content: 'Office hours are 09:00 to 17:00.',
        department: 'general',
        min_role: 'staff',
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('returns deterministic refusal and skips LLM when 0 authorized chunks match', async () => {
    const dbQuery = jest
      .fn()
      .mockResolvedValueOnce({ rows: [] }) // hybrid query returns 0 rows
      .mockResolvedValueOnce({ rows: [] }); // audit log insert

    const generateCompletion = jest.fn();
    const service = makeService(
      { query: dbQuery },
      {
        generateEmbeddings: jest.fn().mockResolvedValue([zeroVec]),
        generateCompletion,
      },
    );

    const response = await service.queryKnowledge(staffActor, {
      question: 'What is executive pay?',
    });

    expect(generateCompletion).not.toHaveBeenCalled();
    expect(response.citations).toEqual([]);
    expect(response.answer).toContain('no authorized records');
    expect(dbQuery).toHaveBeenCalledTimes(2);
    // Verify SQL RBAC parameters: staff allowed roles = ['staff'], isAdmin = false, dept = 'engineering'
    expect(dbQuery.mock.calls[0][1][2]).toEqual(['staff']);
    expect(dbQuery.mock.calls[0][1][3]).toBe(false);
    expect(dbQuery.mock.calls[0][1][4]).toBe('engineering');
  });

  it('returns cited answer and records audit log when authorized chunks match', async () => {
    const dbQuery = jest
      .fn()
      .mockResolvedValueOnce({
        rows: [
          {
            chunk_id: 'c1',
            document_id: '11111111-1111-4111-8111-111111111111',
            title: 'Staff Guide',
            filename: 'staff-guide.txt',
            department: 'general',
            min_role: 'staff',
            chunk_index: 0,
            page_number: null,
            content: 'Office hours are 09:00 to 17:00 WAT.',
            vector_score: 0.91,
            raw_fts_score: 0.25,
            hybrid_score: 0.697,
          },
        ],
      })
      .mockResolvedValueOnce({ rows: [] });

    const service = makeService(
      { query: dbQuery },
      {
        generateEmbeddings: jest.fn().mockResolvedValue([zeroVec]),
        generateCompletion: jest.fn().mockResolvedValue({
          text: 'Office hours are 09:00 to 17:00 WAT [Staff Guide | Chunk #0].',
          model: 'Qwen/Qwen2.5-7B-Instruct',
          provider: 'external:Qwen/Qwen2.5-7B-Instruct',
        }),
      },
    );

    const response = await service.queryKnowledge(staffActor, {
      question: 'What are office hours?',
    });

    expect(response.answer).toContain('[Staff Guide | Chunk #0]');
    expect(response.citations).toHaveLength(1);
    expect(response.citations[0].documentId).toBe('11111111-1111-4111-8111-111111111111');
  });
});


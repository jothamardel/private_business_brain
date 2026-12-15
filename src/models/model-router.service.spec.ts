import { BadGatewayException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EXPECTED_EMBEDDING_DIMENSION, ModelRouterService } from './model-router.service';

describe('ModelRouterService', () => {
  const baseEnv: Record<string, string> = {
    AI_MODE: 'external',
    LLM_BASE_URL: 'https://api.deepinfra.com/v1/openai',
    LLM_MODEL: 'Qwen/Qwen2.5-7B-Instruct',
    EMBED_BASE_URL: 'https://api.deepinfra.com/v1/openai',
    EMBED_MODEL: 'BAAI/bge-base-en-v1.5',
    AI_API_KEY: 'test-key',
    AI_TIMEOUT_MS: '5000',
  };

  function makeService(): ModelRouterService {
    const config = {
      get: (key: string, fallback?: string) => baseEnv[key] ?? fallback,
    } as unknown as ConfigService;
    return new ModelRouterService(config);
  }

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('batches embeddings and preserves input order', async () => {
    const service = makeService();
    const validVec = Array.from({ length: EXPECTED_EMBEDDING_DIMENSION }, () => 0.01);

    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        data: [
          { index: 1, embedding: validVec.map((v) => v * 2) },
          { index: 0, embedding: validVec },
        ],
      }),
    } as Response);

    const result = await service.generateEmbeddings(['first', 'second']);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(result).toHaveLength(2);
    expect(result[0][0]).toBe(0.01);
    expect(result[1][0]).toBe(0.02);
  });

  it('rejects embeddings whose dimension is not 768', async () => {
    const service = makeService();
    jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        data: [{ index: 0, embedding: [0.1, 0.2, 0.3] }],
      }),
    } as Response);

    await expect(service.generateEmbeddings(['bad dim'])).rejects.toThrow(BadGatewayException);
  });

  it('surfaces ServiceUnavailableException when upstream network fails', async () => {
    const service = makeService();
    jest.spyOn(global, 'fetch').mockRejectedValue(new Error('ECONNREFUSED'));

    await expect(service.generateCompletion('sys', 'user')).rejects.toThrow(
      ServiceUnavailableException,
    );
  });
});


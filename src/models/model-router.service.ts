import {
  BadGatewayException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export const EXPECTED_EMBEDDING_DIMENSION = 768;
const EMBEDDING_BATCH_SIZE = 32;

interface OpenAIEmbeddingResponse {
  data: Array<{
    index: number;
    embedding: number[];
  }>;
}

interface OpenAIChatCompletionResponse {
  model?: string;
  choices: Array<{
    message?: {
      content?: string | null;
    };
  }>;
}

export interface CompletionResult {
  text: string;
  model: string;
  provider: string;
}

export interface UpstreamReachability {
  reachable: boolean;
  llmReachable: boolean;
  embedReachable: boolean;
  details: string;
}

@Injectable()
export class ModelRouterService {
  private readonly logger = new Logger(ModelRouterService.name);
  private readonly aiMode: string;
  private readonly llmBaseUrl: string;
  private readonly llmModel: string;
  private readonly embedBaseUrl: string;
  private readonly embedModel: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;

  constructor(private readonly configService: ConfigService) {
    this.aiMode = this.configService.get<string>('AI_MODE', 'external').trim();
    this.llmBaseUrl = this.stripTrailingSlash(
      this.configService.get<string>('LLM_BASE_URL', 'https://api.deepinfra.com/v1/openai'),
    );
    this.llmModel = this.configService.get<string>('LLM_MODEL', 'Qwen/Qwen2.5-7B-Instruct').trim();
    this.embedBaseUrl = this.stripTrailingSlash(
      this.configService.get<string>('EMBED_BASE_URL', 'https://api.deepinfra.com/v1/openai'),
    );
    this.embedModel = this.configService.get<string>('EMBED_MODEL', 'BAAI/bge-base-en-v1.5').trim();
    this.apiKey = this.configService.get<string>('AI_API_KEY', '').trim();

    const parsedTimeout = Number(this.configService.get<string>('AI_TIMEOUT_MS', '30000'));
    this.timeoutMs = Number.isFinite(parsedTimeout) && parsedTimeout > 0 ? parsedTimeout : 30_000;
  }

  getConfigSummary() {
    return {
      aiMode: this.aiMode,
      llmBaseUrl: this.llmBaseUrl,
      llmModel: this.llmModel,
      embedBaseUrl: this.embedBaseUrl,
      embedModel: this.embedModel,
      apiKeyConfigured: Boolean(this.apiKey && this.apiKey !== 'your_deepinfra_api_key'),
    };
  }

  async generateEmbeddings(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) {
      return [];
    }

    const allEmbeddings: number[][] = [];

    for (let start = 0; start < texts.length; start += EMBEDDING_BATCH_SIZE) {
      const batch = texts.slice(start, start + EMBEDDING_BATCH_SIZE);
      const response = await this.postJson<OpenAIEmbeddingResponse>(
        `${this.embedBaseUrl}/embeddings`,
        {
          model: this.embedModel,
          input: batch,
        },
        'embedding',
      );

      if (!Array.isArray(response.data) || response.data.length !== batch.length) {
        throw new BadGatewayException(
          `Embedding provider (${this.embedBaseUrl}) returned ${response.data?.length ?? 0} vectors for ${batch.length} inputs`,
        );
      }

      const sorted = [...response.data].sort((a, b) => a.index - b.index);
      for (const item of sorted) {
        if (!Array.isArray(item.embedding) || item.embedding.length !== EXPECTED_EMBEDDING_DIMENSION) {
          throw new BadGatewayException(
            `Expected ${EXPECTED_EMBEDDING_DIMENSION}-dimensional embedding from "${this.embedModel}", got ${item.embedding?.length ?? 0}`,
          );
        }
        allEmbeddings.push(item.embedding);
      }
    }

    return allEmbeddings;
  }

  async generateCompletion(systemPrompt: string, userPrompt: string): Promise<CompletionResult> {
    const response = await this.postJson<OpenAIChatCompletionResponse>(
      `${this.llmBaseUrl}/chat/completions`,
      {
        model: this.llmModel,
        temperature: 0.1,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      },
      'completion',
    );

    const content = response.choices?.[0]?.message?.content?.trim();
    if (!content) {
      throw new BadGatewayException(
        `LLM provider (${this.llmBaseUrl}) returned an empty completion for model "${this.llmModel}"`,
      );
    }

    return {
      text: content,
      model: response.model ?? this.llmModel,
      provider: `${this.aiMode}:${this.llmModel}`,
    };
  }

  async checkReachability(): Promise<UpstreamReachability> {
    const llmReachable = await this.probeModelsEndpoint(this.llmBaseUrl);
    const embedReachable =
      this.embedBaseUrl === this.llmBaseUrl
        ? llmReachable
        : await this.probeModelsEndpoint(this.embedBaseUrl);

    const reachable = llmReachable && embedReachable;
    const details = reachable
      ? `Upstream ${this.aiMode} AI endpoints reachable`
      : `Upstream ${this.aiMode} check failed (llm=${llmReachable}, embed=${embedReachable})`;

    return { reachable, llmReachable, embedReachable, details };
  }

  private async probeModelsEndpoint(baseUrl: string): Promise<boolean> {
    try {
      const headers: Record<string, string> = {};
      if (this.apiKey) {
        headers.Authorization = `Bearer ${this.apiKey}`;
      }
      const res = await fetch(`${baseUrl}/models`, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(3_000),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  private async postJson<T>(url: string, body: unknown, operation: string): Promise<T> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`AI ${operation} request to ${url} failed: ${message}`);
      throw new ServiceUnavailableException(
        `AI ${operation} endpoint (${url}) is unreachable in "${this.aiMode}" mode: ${message}`,
      );
    }

    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      const snippet = errorText.slice(0, 300);
      this.logger.error(`AI ${operation} error (${response.status}) from ${url}: ${snippet}`);
      throw new BadGatewayException(
        `AI ${operation} provider returned HTTP ${response.status}: ${snippet || response.statusText}`,
      );
    }

    return (await response.json()) as T;
  }

  private stripTrailingSlash(url: string): string {
    return url.trim().replace(/\/+$/, '');
  }
}


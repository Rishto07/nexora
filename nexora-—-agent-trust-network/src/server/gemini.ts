import { GoogleGenAI } from '@google/genai';

export function getGeminiModelName(): string {
  return process.env.NEXORA_GEMINI_MODEL?.trim() || 'gemini-3.5-flash-lite';
}

export function isGeminiConfigured(): boolean {
  return Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim().length > 0);
}

let cachedClient: GoogleGenAI | null = null;
let cachedKey = '';

function getClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim() ?? '';
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is not configured in server environment. Configure it in Settings > Secrets to execute live Gemini agent reasoning.'
    );
  }
  if (!cachedClient || cachedKey !== apiKey) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    cachedKey = apiKey;
  }
  return cachedClient;
}

export async function runStructuredGemini<T>(params: {
  systemInstruction: string;
  input: string;
  schema: Record<string, unknown>;
  signal?: AbortSignal;
}): Promise<{ data: T; modelUsed: string }> {
  const model = getGeminiModelName();
  const ai = getClient();

  if (params.signal?.aborted) {
    throw new Error('Cancelled by operator emergency stop before calling Gemini API.');
  }

  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (params.signal?.aborted) {
      throw new Error('Cancelled by operator emergency stop.');
    }
    try {
      const thinkingLevel = model === 'gemini-3.5-flash-lite' || model === 'gemini-helium'
        ? 'minimal'
        : 'low';
      const interaction = await ai.interactions.create({
        model,
        input: params.input,
        system_instruction: params.systemInstruction,
        generation_config: {
          thinking_level: thinkingLevel,
        },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: params.schema,
        },
        store: false,
      });

      if (params.signal?.aborted) {
        throw new Error(
          'In-flight Gemini response returned after Emergency Stop and was discarded before mutating state.'
        );
      }

      const raw = interaction.output_text?.trim();
      if (!raw) {
        throw new Error(`Gemini (${model}) returned an empty structured response.`);
      }
      const parsed = JSON.parse(raw) as T;
      return { data: parsed, modelUsed: model };
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      if (
        params.signal?.aborted ||
        msg.includes('API_KEY_INVALID') ||
        msg.includes('PERMISSION_DENIED') ||
        msg.includes('GEMINI_API_KEY')
      ) {
        break;
      }
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 600));
      }
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error(`Gemini inference failed: ${String(lastError)}`);
}

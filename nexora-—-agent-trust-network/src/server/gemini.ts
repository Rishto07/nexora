import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import type { ExecutionMode, ProviderFailureCategory } from '../shared/types';

export function getGeminiModelName(): string {
  return process.env.NEXORA_GEMINI_MODEL?.trim() || 'gemini-3.5-flash-lite';
}

export function isGeminiConfigured(): boolean {
  return Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim().length > 0);
}

// --- Strict Runtime Zod Schemas (model output is ALWAYS untrusted data) ---

export const extractedSupplierSchema = z
  .object({
    supplierId: z.string().min(1).max(80),
    documentRef: z.string().min(2).max(80),
    supplierName: z.string().min(2).max(160),
    processor: z.string().min(1).max(160),
    ramGb: z.number().int().min(1).max(512),
    storageGb: z.number().int().min(32).max(32768),
    storageType: z.enum(['NVMe SSD', 'SATA SSD', 'HDD']),
    warrantyMonths: z.number().int().min(0).max(240),
    unitPriceRupees: z.number().min(0).max(10_000_000),
    gstPercent: z.number().min(0).max(100),
    deliveryChargeRupees: z.number().min(0).max(5_000_000),
    setupFeeRupees: z.number().min(0).max(5_000_000),
    deliveryDays: z.number().int().min(1).max(365),
    eligibleVendor: z.boolean(),
    hiddenChargesOrExclusions: z.array(z.string().max(400)).max(20),
    missingInformation: z.array(z.string().max(400)).max(20),
  })
  .strict();

export const researchOutputSchema = z
  .object({
    executiveSummary: z.string().min(5).max(1200),
    extractedSuppliers: z.array(extractedSupplierSchema).min(1).max(12),
    evidenceRefs: z.array(z.string().min(2).max(80)).min(1).max(24),
    riskFlags: z.array(z.string().max(400)).max(30),
  })
  .strict();

export const analysisOutputSchema = z
  .object({
    recommendationHeadline: z.string().min(3).max(300),
    rationale: z.string().min(5).max(2000),
    recommendedSupplierId: z.string().min(1).max(80).nullable(),
    quantity: z.number().int().min(1).max(1000),
    grandTotalPaise: z.number().int().min(0).nullable(),
    complianceSummary: z.string().min(3).max(1200),
    evidenceRefs: z.array(z.string().min(2).max(80)).min(1).max(24),
    rejectedOffersExplained: z
      .array(
        z
          .object({
            supplierName: z.string().min(1).max(160),
            reason: z.string().min(2).max(500),
          })
          .strict()
      )
      .max(12),
    procurementCaution: z.string().min(2).max(600),
  })
  .strict();

export const verificationOutputSchema = z
  .object({
    auditSummary: z.string().min(5).max(1500),
    verifiedArtifactIds: z.array(z.string().min(1).max(80)).min(1).max(12),
    validatedEvidenceRefs: z.array(z.string().min(2).max(80)).max(24),
    fabricatedClaimsDetected: z.array(z.string().max(500)).max(30),
    verifiedStrengths: z.array(z.string().max(400)).max(30),
  })
  .strict();

export type ResearchOutput = z.infer<typeof researchOutputSchema>;
export type AnalysisOutput = z.infer<typeof analysisOutputSchema>;
export type VerificationOutput = z.infer<typeof verificationOutputSchema>;

export class ModelProviderError extends Error {
  public readonly category: ProviderFailureCategory;
  public readonly retryable: boolean;

  constructor(category: ProviderFailureCategory, message: string, retryable = false) {
    super(message);
    this.name = 'ModelProviderError';
    this.category = category;
    this.retryable = retryable;
  }
}

export interface ProviderCallParams<T> {
  stage: 'extraction' | 'analysis' | 'verification';
  systemInstruction: string;
  input: string;
  schema: Record<string, unknown>;
  validator: z.ZodType<T>;
  signal?: AbortSignal;
  timeoutMs?: number;
  maxRetries?: number;
}

export interface ProviderCallResult<T> {
  data: T;
  modelUsed: string;
  executionMode: ExecutionMode;
  attempts: number;
  durationMs: number;
}

export interface ModelProvider {
  readonly mode: ExecutionMode;
  readonly defaultModel: string;
  invokeStructured<T>(params: ProviderCallParams<T>): Promise<ProviderCallResult<T>>;
}

function classifyProviderError(err: unknown, abortedByCaller: boolean, timedOut: boolean): ModelProviderError {
  if (err instanceof ModelProviderError) return err;
  if (abortedByCaller) {
    return new ModelProviderError('CANCELLED', 'Cancelled by operator or task abort signal.', false);
  }
  if (timedOut) {
    return new ModelProviderError('TIMEOUT', 'Model provider call exceeded timeout.', true);
  }
  const msg = err instanceof Error ? err.message : String(err);
  if (/Emergency Stop/i.test(msg)) {
    return new ModelProviderError('EMERGENCY_STOP', msg, false);
  }
  if (/GEMINI_API_KEY|API_KEY_INVALID|PERMISSION_DENIED/i.test(msg)) {
    return new ModelProviderError('MISSING_API_KEY', msg, false);
  }
  if (/429|RATE_LIMIT|RESOURCE_EXHAUSTED|quota/i.test(msg)) {
    return new ModelProviderError('RATE_LIMIT', msg, true);
  }
  if (/404|MODEL_NOT_FOUND|not found|unavailable/i.test(msg)) {
    return new ModelProviderError('MODEL_UNAVAILABLE', msg, false);
  }
  if (/timeout|timed out|ETIMEDOUT|ABORT_ERR/i.test(msg)) {
    return new ModelProviderError('TIMEOUT', msg, true);
  }
  return new ModelProviderError('PROVIDER_ERROR', msg, true);
}

let cachedClient: GoogleGenAI | null = null;
let cachedKey = '';

function getClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim() ?? '';
  if (!apiKey) {
    throw new ModelProviderError(
      'MISSING_API_KEY',
      'GEMINI_API_KEY is not configured in server environment. Configure it in .env.local or Secrets to execute live Gemini agent reasoning.',
      false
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

export function parseAndValidateModelJson<T>(
  rawText: string | undefined,
  validator: z.ZodType<T>,
  label: string
): T {
  const raw = rawText?.trim();
  if (!raw) {
    throw new ModelProviderError(
      'INVALID_JSON',
      `${label} returned an empty structured response.`,
      false
    );
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch (err) {
    throw new ModelProviderError(
      'INVALID_JSON',
      `${label} returned malformed JSON: ${err instanceof Error ? err.message : String(err)}`,
      false
    );
  }
  const checked = validator.safeParse(parsedJson);
  if (!checked.success) {
    const issueSummary = checked.error.issues
      .slice(0, 4)
      .map((i) => `${i.path.join('.') || '<root>'}: ${i.message}`)
      .join('; ');
    throw new ModelProviderError(
      'SCHEMA_INVALID',
      `${label} response failed strict runtime schema validation: ${issueSummary}`,
      false
    );
  }
  return checked.data;
}

export function createLiveGeminiProvider(): ModelProvider {
  const model = getGeminiModelName();
  return {
    mode: 'LIVE_GEMINI',
    defaultModel: model,
    async invokeStructured<T>(params: ProviderCallParams<T>): Promise<ProviderCallResult<T>> {
      const startedAt = Date.now();
      const timeoutMs = Math.max(200, params.timeoutMs ?? 45_000);
      const maxRetries = Math.max(0, Math.min(2, params.maxRetries ?? 1));
      const ai = getClient();

      if (params.signal?.aborted) {
        throw new ModelProviderError(
          'CANCELLED',
          'Cancelled before calling Gemini API.',
          false
        );
      }

      let lastErr: ModelProviderError | null = null;
      for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
        if (params.signal?.aborted) {
          throw new ModelProviderError('CANCELLED', 'Cancelled by operator.', false);
        }

        let timedOut = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        try {
          const thinkingLevel =
            model === 'gemini-3.5-flash-lite' || model === 'gemini-helium' ? 'minimal' : 'low';

          const timeoutPromise = new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => {
              timedOut = true;
              reject(
                new ModelProviderError(
                  'TIMEOUT',
                  `Gemini (${model}) call timed out after ${timeoutMs}ms`,
                  true
                )
              );
            }, timeoutMs);
          });

          const abortPromise = new Promise<never>((_resolve, reject) => {
            if (!params.signal) return;
            if (params.signal.aborted) {
              reject(new ModelProviderError('CANCELLED', 'Cancelled by operator.', false));
              return;
            }
            params.signal.addEventListener(
              'abort',
              () => {
                reject(
                  new ModelProviderError(
                    'CANCELLED',
                    'In-flight Gemini call cancelled; response will be discarded.',
                    false
                  )
                );
              },
              { once: true }
            );
          });

          const callPromise = ai.interactions.create({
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

          const interaction = await Promise.race([callPromise, timeoutPromise, abortPromise]);

          if (params.signal?.aborted) {
            throw new ModelProviderError(
              'CANCELLED',
              'In-flight Gemini response returned after cancellation and was discarded.',
              false
            );
          }

          const validated = parseAndValidateModelJson(
            interaction.output_text,
            params.validator,
            `Gemini (${model}) [${params.stage}]`
          );

          return {
            data: validated,
            modelUsed: model,
            executionMode: 'LIVE_GEMINI',
            attempts: attempt,
            durationMs: Date.now() - startedAt,
          };
        } catch (err) {
          lastErr = classifyProviderError(err, Boolean(params.signal?.aborted), timedOut);
          if (!lastErr.retryable || attempt > maxRetries) {
            throw lastErr;
          }
          await new Promise((r) => setTimeout(r, 400));
        } finally {
          if (timer) clearTimeout(timer);
        }
      }

      throw lastErr ?? new ModelProviderError('PROVIDER_ERROR', 'Unknown Gemini error', false);
    },
  };
}

/**
 * Deterministic test provider helper for automated integration tests.
 * Validates output through the exact same strict Zod runtime schemas as LIVE_GEMINI.
 */
export function createDeterministicTestProvider(
  responder: (stage: 'extraction' | 'analysis' | 'verification', input: string, signal?: AbortSignal) => Promise<string | unknown> | string | unknown,
  modelLabel = 'deterministic-test-provider'
): ModelProvider {
  return {
    mode: 'DETERMINISTIC_TEST',
    defaultModel: modelLabel,
    async invokeStructured<T>(params: ProviderCallParams<T>): Promise<ProviderCallResult<T>> {
      const startedAt = Date.now();
      const timeoutMs = Math.max(50, params.timeoutMs ?? 10_000);
      if (params.signal?.aborted) {
        throw new ModelProviderError('CANCELLED', 'Cancelled before deterministic call.', false);
      }
      let timer: ReturnType<typeof setTimeout> | null = null;
      try {
        const execPromise = Promise.resolve(responder(params.stage, params.input, params.signal));
        const timeoutPromise = new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            reject(
              new ModelProviderError(
                'TIMEOUT',
                `Deterministic provider [${params.stage}] timed out after ${timeoutMs}ms`,
                false
              )
            );
          }, timeoutMs);
        });
        const abortPromise = new Promise<never>((_resolve, reject) => {
          if (!params.signal) return;
          params.signal.addEventListener(
            'abort',
            () => {
              reject(new ModelProviderError('CANCELLED', 'Cancelled during provider call.', false));
            },
            { once: true }
          );
        });

        const raw = await Promise.race([execPromise, timeoutPromise, abortPromise]);
        if (params.signal?.aborted) {
          throw new ModelProviderError(
            'CANCELLED',
            'Response discarded because task was cancelled during execution.',
            false
          );
        }
        const rawText = typeof raw === 'string' ? raw : JSON.stringify(raw);
        const validated = parseAndValidateModelJson(
          rawText,
          params.validator,
          `DeterministicTest [${params.stage}]`
        );
        return {
          data: validated,
          modelUsed: modelLabel,
          executionMode: 'DETERMINISTIC_TEST',
          attempts: 1,
          durationMs: Date.now() - startedAt,
        };
      } catch (err) {
        throw classifyProviderError(err, Boolean(params.signal?.aborted), false);
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
  };
}

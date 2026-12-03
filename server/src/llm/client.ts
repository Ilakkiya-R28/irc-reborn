import { err, ok, type Result } from '../result.js';
import { authHeader, buildRequest, errorMessageOf, parseResponse } from './providers.js';
import {
  consoleLogger,
  type LlmClient,
  type LlmError,
  type LlmProvider,
  type LlmRequest,
  type Logger,
} from './types.js';

export interface LlmClientConfig {
  provider: LlmProvider;
  apiKey: string;
  model: string;
  /** Timeout for one HTTP attempt. */
  timeoutMs: number;
}

export interface LlmClientDeps {
  fetch?: typeof fetch;
  logger?: Logger;
  /** Wait before the retry. Injected so tests do not sleep. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  random?: () => number;
}

const MAX_ATTEMPTS = 2;
const MAX_ERROR_TEXT = 200;
const MAX_RETRY_AFTER_MS = 5000;
const MAX_BODY_CHARS = 1_000_000;

/** Replace the key and anything that looks like an API key. */
export function redact(text: string, apiKey: string): string {
  let out = apiKey.length >= 8 ? text.split(apiKey).join('[redacted]') : text;
  out = out.replace(/\b(?:sk|key)-[A-Za-z0-9_-]{8,}/g, '[redacted]');
  return out.length > MAX_ERROR_TEXT ? `${out.slice(0, MAX_ERROR_TEXT)}\u2026` : out;
}

const defaultSleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });

interface Attempt {
  result: Result<string, LlmError>;
  retryable: boolean;
  retryAfterMs?: number;
}

/**
 * Create an LLM client for Anthropic or OpenAI using Node's fetch. Each attempt has a
 * timeout. A timeout, network error, 429 or 5xx is retried once. Logs only metadata.
 */
export function createLlmClient(config: LlmClientConfig, deps: LlmClientDeps = {}): LlmClient {
  const doFetch = deps.fetch ?? fetch;
  const logger = deps.logger ?? consoleLogger;
  const sleep = deps.sleep ?? defaultSleep;
  const random = deps.random ?? Math.random;
  const tag = `llm provider=${config.provider} model=${config.model}`;

  async function attempt(request: LlmRequest, number: number): Promise<Attempt> {
    const spec = buildRequest(config.provider, config.model, request);
    const controller = new AbortController();
    // An object, so TypeScript does not narrow the flag to its initial value.
    const state = { timedOut: false };
    const timer = setTimeout(() => {
      state.timedOut = true;
      controller.abort();
    }, config.timeoutMs);
    const onAbort = (): void => {
      controller.abort();
    };
    request.signal?.addEventListener('abort', onAbort, { once: true });
    const started = Date.now();
    const promptChars = request.system.length + request.user.length;
    const log = (outcome: string): void => {
      logger.info(
        `${tag} attempt=${String(number)} ${outcome} ms=${String(Date.now() - started)} prompt_chars=${String(promptChars)}`,
      );
    };

    try {
      if (request.signal?.aborted) {
        return {
          result: err({ code: 'aborted', message: 'request was aborted' }),
          retryable: false,
        };
      }
      const response = await doFetch(spec.url, {
        method: 'POST',
        headers: { ...spec.headers, ...authHeader(config.provider, config.apiKey) },
        body: JSON.stringify(spec.body),
        signal: controller.signal,
      });
      const text = await response.text();
      log(`status=${String(response.status)}`);
      let data: unknown;
      try {
        data = text.length > MAX_BODY_CHARS ? undefined : JSON.parse(text);
      } catch {
        data = undefined;
      }

      if (!response.ok) {
        const detail = errorMessageOf(data);
        const message = redact(
          `HTTP ${String(response.status)}${detail === undefined ? '' : `: ${detail}`}`,
          config.apiKey,
        );
        const retryAfter = Number(response.headers.get('retry-after'));
        return {
          result: err({ code: 'http', message, status: response.status }),
          retryable: response.status === 429 || response.status >= 500,
          ...(Number.isFinite(retryAfter) && retryAfter > 0
            ? { retryAfterMs: Math.min(retryAfter * 1000, MAX_RETRY_AFTER_MS) }
            : {}),
        };
      }
      const parsed = parseResponse(config.provider, data);
      return parsed.ok
        ? { result: ok(parsed.value), retryable: false }
        : { result: err({ code: 'bad_response', message: parsed.error }), retryable: false };
    } catch (error) {
      if (state.timedOut) {
        log('timeout');
        return {
          result: err({
            code: 'timeout',
            message: `timed out after ${String(config.timeoutMs)} ms`,
          }),
          retryable: true,
        };
      }
      if (request.signal?.aborted) {
        return {
          result: err({ code: 'aborted', message: 'request was aborted' }),
          retryable: false,
        };
      }
      const message = redact(
        error instanceof Error ? error.message : 'request failed',
        config.apiKey,
      );
      log('network_error');
      return { result: err({ code: 'network', message }), retryable: true };
    } finally {
      clearTimeout(timer);
      request.signal?.removeEventListener('abort', onAbort);
    }
  }

  return {
    provider: config.provider,
    model: config.model,
    async complete(request) {
      let last: Attempt | undefined;
      for (let number = 1; number <= MAX_ATTEMPTS; number++) {
        last = await attempt(request, number);
        if (last.result.ok || !last.retryable || number === MAX_ATTEMPTS) break;
        logger.warn(`${tag} retrying after ${last.result.error.code}`);
        await sleep(last.retryAfterMs ?? 500 + Math.floor(random() * 500), request.signal);
        if (request.signal?.aborted) {
          return err({ code: 'aborted', message: 'request was aborted' });
        }
      }
      return last?.result ?? err({ code: 'network', message: 'no attempt was made' });
    },
  };
}

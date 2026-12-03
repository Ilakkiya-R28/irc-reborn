import type { Result } from '../result.js';

export type LlmProvider = 'anthropic' | 'openai';

export interface LlmRequest {
  system: string;
  user: string;
  maxOutputTokens: number;
  /** Abort the request, for example when an overall deadline passes. */
  signal?: AbortSignal | undefined;
}

export type LlmErrorCode = 'timeout' | 'network' | 'http' | 'bad_response' | 'aborted';

export interface LlmError {
  code: LlmErrorCode;
  /** Safe to log: never contains the API key or the prompt. */
  message: string;
  status?: number;
}

/** A chat model that returns text. Implementations never throw. */
export interface LlmClient {
  readonly provider: LlmProvider;
  readonly model: string;
  complete(request: LlmRequest): Promise<Result<string, LlmError>>;
}

/** Minimal logger so tests can capture output. Callers must not pass secrets or prompts. */
export interface Logger {
  info(message: string): void;
  warn(message: string): void;
}

export const consoleLogger: Logger = {
  info: (message) => {
    console.log(message);
  },
  warn: (message) => {
    console.warn(message);
  },
};

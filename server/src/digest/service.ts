import { randomUUID } from 'node:crypto';
import type { Digest, DigestFallbackReason } from '@irc-reborn/shared';
import type { LlmClient, Logger } from '../llm/types.js';
import { consoleLogger } from '../llm/types.js';
import type { MessageStore } from '../store/message-store.js';
import { buildFallbackDigest } from './fallback.js';
import { buildDigestPrompt, DEFAULT_PROMPT_CHARS } from './prompt.js';
import {
  parseLlmDigest,
  resolveLlmDigest,
  restrictToWindow,
  type DigestContent,
  type LlmDigestOutput,
} from './schema.js';
import { buildWindow } from './window.js';

export interface DigestRequest {
  channel: string;
  /** Reader nick; addressedToYou is about this nick. */
  nick: string;
  /** Window start (exclusive), ISO 8601. Default: the user's last-seen, else 24 hours ago. */
  since?: string | undefined;
  /** Whose last-seen to use when `since` is missing. */
  user: string;
}

export interface DigestServiceOptions {
  store: MessageStore;
  /** Leave undefined to always use the offline fallback (no API key). */
  llm?: LlmClient | undefined;
  now?: () => Date;
  newId?: () => string;
  logger?: Logger;
  maxPromptChars?: number;
  /** Newest messages of a window that are considered. */
  maxWindowMessages?: number;
  /** Window length when the user has never read the channel. */
  defaultWindowMs?: number;
  /** Overall time allowed for all LLM attempts of one digest. */
  deadlineMs?: number;
  maxOutputTokens?: number;
}

const DEFAULT_WINDOW_MS = 24 * 60 * 60 * 1000;
const DEFAULT_MAX_MESSAGES = 2000;
const DEFAULT_DEADLINE_MS = 45_000;
const OUTPUT_ATTEMPTS = 2;

type LlmOutcome =
  { ok: true; output: LlmDigestOutput } | { ok: false; reason: DigestFallbackReason };

/** Builds "Catch me up" digests from stored messages, with the LLM or the offline fallback. */
export class DigestService {
  private readonly store: MessageStore;
  private readonly llm: LlmClient | undefined;
  private readonly now: () => Date;
  private readonly newId: () => string;
  private readonly logger: Logger;
  private readonly maxPromptChars: number;
  private readonly maxWindowMessages: number;
  private readonly defaultWindowMs: number;
  private readonly deadlineMs: number;
  private readonly maxOutputTokens: number;

  constructor(options: DigestServiceOptions) {
    this.store = options.store;
    this.llm = options.llm;
    this.now = options.now ?? ((): Date => new Date());
    this.newId = options.newId ?? randomUUID;
    this.logger = options.logger ?? consoleLogger;
    this.maxPromptChars = options.maxPromptChars ?? DEFAULT_PROMPT_CHARS;
    this.maxWindowMessages = options.maxWindowMessages ?? DEFAULT_MAX_MESSAGES;
    this.defaultWindowMs = options.defaultWindowMs ?? DEFAULT_WINDOW_MS;
    this.deadlineMs = options.deadlineMs ?? DEFAULT_DEADLINE_MS;
    this.maxOutputTokens = options.maxOutputTokens ?? 2000;
  }

  /** Produce a digest. Never throws for LLM problems; it falls back instead. */
  async createDigest(request: DigestRequest): Promise<Digest> {
    const channel = request.channel.toLowerCase();
    const now = this.now();
    const to = now.toISOString();
    const from =
      request.since ??
      this.store.getLastSeen(request.user, channel) ??
      new Date(now.getTime() - this.defaultWindowMs).toISOString();

    const loaded = this.store.getWindowMessages(channel, from, to, this.maxWindowMessages);
    const stored = this.store.getThreadsByIds([
      ...new Set(loaded.messages.map((m) => m.threadId ?? '')),
    ]);
    const window = buildWindow(loaded.messages, stored);
    const messageIds = new Set(window.messages.map((m) => m.id));
    const threadIds = new Set(window.threads.map((t) => t.id));
    const threadOfMessage = new Map(window.messages.map((m) => [m.id, m.threadId]));

    let content: DigestContent;
    let source: Digest['source'] = 'fallback';
    let fallbackReason: DigestFallbackReason | undefined;
    let truncated = loaded.truncated;

    if (window.messages.length === 0) {
      content = buildFallbackDigest([], [], request.nick);
      fallbackReason = 'empty_window';
    } else if (this.llm === undefined) {
      content = buildFallbackDigest(window.messages, window.threads, request.nick);
      fallbackReason = 'no_api_key';
    } else {
      const prompt = buildDigestPrompt(window.messages, window.threads, request.nick, {
        maxChars: this.maxPromptChars,
        channel,
        from,
        to,
      });
      truncated ||= prompt.truncated;
      const outcome = await this.askLlm(this.llm, prompt.system, prompt.user);
      if (outcome.ok) {
        content = resolveLlmDigest(outcome.output, prompt, threadOfMessage);
        source = 'llm';
      } else {
        content = buildFallbackDigest(window.messages, window.threads, request.nick);
        fallbackReason = outcome.reason;
      }
    }

    // Final guard: nothing outside the window can be referenced, whatever produced it.
    const safe = restrictToWindow(content, messageIds, threadIds);
    const referenced = new Set<string>();
    for (const topic of safe.topics) for (const id of topic.threadIds) referenced.add(id);
    for (const item of [...safe.decisions, ...safe.openQuestions, ...safe.addressedToYou]) {
      for (const id of item.threadIds) referenced.add(id);
    }

    this.logger.info(
      `digest channel=${channel} source=${source}${fallbackReason === undefined ? '' : ` reason=${fallbackReason}`} messages=${String(window.messages.length)} threads=${String(window.threads.length)}`,
    );
    return {
      id: this.newId(),
      channel,
      nick: request.nick,
      from,
      to,
      generatedAt: this.now().toISOString(),
      source,
      ...(fallbackReason === undefined ? {} : { fallbackReason }),
      ...safe,
      threadIds: [...referenced],
      messageCount: window.messages.length,
      truncated,
    };
  }

  /** Ask the LLM, retrying once on invalid output, within the overall deadline. */
  private async askLlm(llm: LlmClient, system: string, user: string): Promise<LlmOutcome> {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, this.deadlineMs);
    try {
      let prompt = user;
      for (let attempt = 1; attempt <= OUTPUT_ATTEMPTS; attempt++) {
        const reply = await llm.complete({
          system,
          user: prompt,
          maxOutputTokens: this.maxOutputTokens,
          signal: controller.signal,
        });
        if (!reply.ok) {
          this.logger.warn(`digest llm_error code=${reply.error.code} ${reply.error.message}`);
          return { ok: false, reason: 'llm_error' };
        }
        const parsed = parseLlmDigest(reply.value);
        if (parsed.ok) return { ok: true, output: parsed.value };
        this.logger.warn(`digest invalid_output attempt=${String(attempt)} ${parsed.error}`);
        if (controller.signal.aborted) break;
        prompt = `${user}\n\nYour previous reply was rejected (${parsed.error}). Reply with only the JSON object in the required shape.`;
      }
      return { ok: false, reason: 'invalid_output' };
    } finally {
      clearTimeout(timer);
    }
  }
}

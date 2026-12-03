import type { DigestItem, DigestTopic } from '@irc-reborn/shared';
import { err, ok, type Result } from '../result.js';
import type { DigestPrompt } from './prompt.js';
import { cut, flatten } from './text.js';

const MAX_ENTRIES = 10;
const MAX_IDS = 20;
const MAX_TITLE = 120;
const MAX_TEXT = 400;
const MAX_SUMMARY = 1000;
/** Raw replies larger than this are rejected without parsing. */
const MAX_RAW_CHARS = 100_000;

/** The LLM's reply after validation. Ids are still prompt aliases. */
export interface LlmDigestOutput {
  summary: string;
  topics: { title: string; summary: string; threadIds: string[] }[];
  decisions: { text: string; messageIds: string[] }[];
  openQuestions: { text: string; messageIds: string[] }[];
  addressedToYou: { text: string; messageIds: string[] }[];
}

/** Digest content with real ids, shared by the LLM and fallback paths. */
export interface DigestContent {
  summary: string;
  topics: DigestTopic[];
  decisions: DigestItem[];
  openQuestions: DigestItem[];
  addressedToYou: DigestItem[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const clean = (value: string, max: number): string => cut(flatten(value), max);

/** Remove a Markdown code fence or surrounding prose around a JSON object. */
function extractJson(raw: string): string {
  const text = raw.trim();
  const fenced = /^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i.exec(text);
  if (fenced?.[1] !== undefined) return fenced[1].trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  return start !== -1 && end > start ? text.slice(start, end + 1) : text;
}

function parseIds(value: unknown, path: string): Result<string[], string> {
  if (!Array.isArray(value)) return err(`${path} must be an array`);
  const ids: string[] = [];
  for (const id of value) {
    if (typeof id !== 'string') return err(`${path} must contain strings`);
    const trimmed = id.trim();
    if (trimmed !== '' && !ids.includes(trimmed)) ids.push(trimmed);
  }
  return ok(ids.slice(0, MAX_IDS));
}

function parseItems(value: unknown, path: string): Result<LlmDigestOutput['decisions'], string> {
  if (!Array.isArray(value)) return err(`${path} must be an array`);
  const items: LlmDigestOutput['decisions'] = [];
  for (const [i, entry] of value.slice(0, MAX_ENTRIES).entries()) {
    if (!isRecord(entry)) return err(`${path}[${String(i)}] must be an object`);
    if (typeof entry.text !== 'string') return err(`${path}[${String(i)}].text must be a string`);
    const ids = parseIds(entry.messageIds, `${path}[${String(i)}].messageIds`);
    if (!ids.ok) return ids;
    const text = clean(entry.text, MAX_TEXT);
    if (text !== '') items.push({ text, messageIds: ids.value });
  }
  return ok(items);
}

/**
 * Parse and validate the LLM's raw reply against the digest schema. Pure; never throws.
 * The error message describes the problem without echoing the reply.
 */
export function parseLlmDigest(raw: string): Result<LlmDigestOutput, string> {
  if (raw.length > MAX_RAW_CHARS) return err('reply is too large');
  let data: unknown;
  try {
    data = JSON.parse(extractJson(raw));
  } catch {
    return err('reply is not valid JSON');
  }
  if (!isRecord(data)) return err('reply must be a JSON object');
  if (typeof data.summary !== 'string') return err('summary must be a string');

  if (!Array.isArray(data.topics)) return err('topics must be an array');
  const topics: LlmDigestOutput['topics'] = [];
  for (const [i, entry] of data.topics.slice(0, MAX_ENTRIES).entries()) {
    if (!isRecord(entry)) return err(`topics[${String(i)}] must be an object`);
    if (typeof entry.title !== 'string') return err(`topics[${String(i)}].title must be a string`);
    if (typeof entry.summary !== 'string')
      return err(`topics[${String(i)}].summary must be a string`);
    const ids = parseIds(entry.threadIds, `topics[${String(i)}].threadIds`);
    if (!ids.ok) return ids;
    const title = clean(entry.title, MAX_TITLE);
    if (title !== '')
      topics.push({ title, summary: clean(entry.summary, MAX_TEXT), threadIds: ids.value });
  }

  const decisions = parseItems(data.decisions, 'decisions');
  if (!decisions.ok) return decisions;
  const openQuestions = parseItems(data.openQuestions, 'openQuestions');
  if (!openQuestions.ok) return openQuestions;
  const addressedToYou = parseItems(data.addressedToYou, 'addressedToYou');
  if (!addressedToYou.ok) return addressedToYou;

  return ok({
    summary: clean(data.summary, MAX_SUMMARY),
    topics,
    decisions: decisions.value,
    openQuestions: openQuestions.value,
    addressedToYou: addressedToYou.value,
  });
}

const unique = (ids: Iterable<string>): string[] => [...new Set(ids)];

/**
 * Map prompt aliases back to real ids. Aliases that were not in the prompt are dropped,
 * and so is any entry left without an id. Item thread ids come from their messages.
 * Pure.
 */
export function resolveLlmDigest(
  output: LlmDigestOutput,
  prompt: Pick<DigestPrompt, 'messageAliases' | 'threadAliases'>,
  threadOfMessage: ReadonlyMap<string, string>,
): DigestContent {
  const resolveThreads = (ids: readonly string[]): string[] =>
    unique(
      ids
        .map((alias) => prompt.threadAliases.get(alias))
        .filter((id): id is string => id !== undefined),
    );
  const resolveItems = (items: LlmDigestOutput['decisions']): DigestItem[] =>
    items.flatMap((item) => {
      const messageIds = unique(
        item.messageIds
          .map((alias) => prompt.messageAliases.get(alias))
          .filter((id): id is string => id !== undefined),
      );
      if (messageIds.length === 0) return [];
      const threadIds = unique(
        messageIds
          .map((id) => threadOfMessage.get(id))
          .filter((id): id is string => id !== undefined),
      );
      return [{ text: item.text, messageIds, threadIds }];
    });

  return {
    summary: output.summary,
    topics: output.topics.flatMap((topic) => {
      const threadIds = resolveThreads(topic.threadIds);
      return threadIds.length === 0
        ? []
        : [{ title: topic.title, summary: topic.summary, threadIds }];
    }),
    decisions: resolveItems(output.decisions),
    openQuestions: resolveItems(output.openQuestions),
    addressedToYou: resolveItems(output.addressedToYou),
  };
}

/**
 * Remove every id that is not in the window, and entries left without ids.
 * Applied to every digest as a final guard. Pure.
 */
export function restrictToWindow(
  content: DigestContent,
  messageIds: ReadonlySet<string>,
  threadIds: ReadonlySet<string>,
): DigestContent {
  const items = (list: readonly DigestItem[]): DigestItem[] =>
    list.flatMap((item) => {
      const kept = item.messageIds.filter((id) => messageIds.has(id));
      return kept.length === 0
        ? []
        : [
            {
              text: item.text,
              messageIds: kept,
              threadIds: item.threadIds.filter((id) => threadIds.has(id)),
            },
          ];
    });
  return {
    summary: content.summary,
    topics: content.topics.flatMap((topic) => {
      const kept = topic.threadIds.filter((id) => threadIds.has(id));
      return kept.length === 0 ? [] : [{ ...topic, threadIds: kept }];
    }),
    decisions: items(content.decisions),
    openQuestions: items(content.openQuestions),
    addressedToYou: items(content.addressedToYou),
  };
}

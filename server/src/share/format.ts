import type { Digest } from '@irc-reborn/shared';

/**
 * Platform limits, measured in UTF-16 code units (JavaScript string length). That is never
 * less than what Slack or Discord count, so staying under these keeps payloads valid.
 */
export const SLACK_LIMITS = {
  blocks: 50,
  headerText: 150,
  sectionText: 3000,
  contextElements: 10,
  contextText: 3000,
  /** Top-level `text`, used for notifications. Slack recommends staying under 4 000. */
  fallbackText: 4000,
  /**
   * Total text across all blocks. Slack rejects very long block payloads with
   * msg_blocks_too_long without documenting the exact figure, so this is conservative.
   */
  totalText: 12_000,
} as const;

export const DISCORD_LIMITS = {
  content: 2000,
  embeds: 10,
  username: 80,
  title: 256,
  description: 4096,
  fields: 25,
  fieldName: 256,
  fieldValue: 1024,
  footer: 2048,
  /** Sum of title, description, field names and values, footer and author name. */
  embedTotal: 6000,
} as const;

const ELLIPSIS = '\u2026';
const ITEM_CHARS = 400;
const SUMMARY_SHARE = 1500;
const DISCORD_COLOR = 0x33ff66;

export interface SlackTextObject {
  type: 'plain_text' | 'mrkdwn';
  text: string;
  emoji?: boolean;
}

export type SlackBlock =
  | { type: 'header'; text: SlackTextObject }
  | { type: 'section'; text: SlackTextObject }
  | { type: 'context'; elements: SlackTextObject[] }
  | { type: 'divider' };

export interface SlackPayload {
  text: string;
  blocks: SlackBlock[];
  unfurl_links: false;
  unfurl_media: false;
}

export interface DiscordEmbed {
  title: string;
  description: string;
  color: number;
  fields: { name: string; value: string; inline?: boolean }[];
  footer: { text: string };
  timestamp?: string;
}

export interface DiscordPayload {
  username: string;
  /** Never ping anyone, whatever the chat text contains. */
  allowed_mentions: { parse: [] };
  embeds: DiscordEmbed[];
}

/** Collapse control characters and whitespace to single spaces. */
function flatten(text: string): string {
  // eslint-disable-next-line no-control-regex -- strip control characters from chat text
  return text.replace(/[\u0000-\u001F\u007F\s]+/g, ' ').trim();
}

/** Slice to at most `end` UTF-16 units without splitting a surrogate pair. */
function sliceSafe(text: string, end: number): string {
  if (end >= text.length) return text;
  const sliced = text.slice(0, Math.max(end, 0));
  const last = sliced.charCodeAt(sliced.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? sliced.slice(0, -1) : sliced;
}

/** Cut to at most `max` UTF-16 units, ending with an ellipsis when cut. */
export function cutTo(text: string, max: number): string {
  if (max <= 0) return '';
  if (text.length <= max) return text;
  return `${sliceSafe(text, max - 1)}${ELLIPSIS}`;
}

/**
 * Escape text for Slack mrkdwn. Escaping `<` and `>` also stops chat text from creating
 * links or mentions such as `<!channel>`.
 */
export function escapeSlack(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

/** Cut escaped Slack text without leaving half an entity such as `&am`. */
function cutEscaped(escaped: string, max: number): string {
  if (max <= 0) return '';
  if (escaped.length <= max) return escaped;
  return `${sliceSafe(escaped, max - 1).replace(/&[a-z]{0,4}$/, '')}${ELLIPSIS}`;
}

/** Make `@everyone` and `@here` inert in Discord text (allowed_mentions also blocks pings). */
export function neutralizeDiscord(text: string): string {
  return text.replace(/@(everyone|here)/gi, '@\u200b$1');
}

/**
 * Join list lines within `budget` characters. When lines do not fit, a final
 * "… and N more" line is added if it fits. Returns '' when nothing fits.
 */
function fitLines(lines: readonly string[], budget: number): string {
  let out = '';
  for (const [index, line] of lines.entries()) {
    const candidate = out === '' ? line : `${out}\n${line}`;
    if (candidate.length <= budget) {
      out = candidate;
      continue;
    }
    const more = `${ELLIPSIS} and ${String(lines.length - index)} more`;
    const withMore = out === '' ? more : `${out}\n${more}`;
    return withMore.length <= budget ? withMore : out;
  }
  return out;
}

function shortTime(timestamp: string): string {
  const ms = Date.parse(timestamp);
  return Number.isNaN(ms)
    ? 'unknown time'
    : `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

function sourceLabel(digest: Digest): string {
  if (digest.source === 'llm') return 'summarized by the LLM';
  const labels: Record<NonNullable<Digest['fallbackReason']>, string> = {
    no_api_key: 'offline summary (no LLM key)',
    llm_error: 'offline summary (LLM unavailable)',
    invalid_output: 'offline summary (LLM reply was invalid)',
    empty_window: 'no messages in this window',
  };
  return digest.fallbackReason === undefined ? 'offline summary' : labels[digest.fallbackReason];
}

interface Section {
  title: string;
  lines: string[];
}

/** The digest lists in display order, with item text flattened and cut. */
function sections(digest: Digest, clean: (text: string) => string): Section[] {
  const item = (text: string): string => clean(cutTo(flatten(text), ITEM_CHARS));
  const nick = flatten(digest.nick);
  const list: Section[] = [
    {
      title: nick === '' ? 'For the reader' : `For ${nick}`,
      lines: nick === '' ? [] : digest.addressedToYou.map((i) => item(i.text)),
    },
    { title: 'Decisions', lines: digest.decisions.map((i) => item(i.text)) },
    { title: 'Open questions', lines: digest.openQuestions.map((i) => item(i.text)) },
    {
      title: 'Key topics',
      lines: digest.topics.map((t) => {
        const title = item(cutTo(flatten(t.title), 120));
        const summary = item(t.summary);
        return summary === '' ? title : `${title}: ${summary}`;
      }),
    },
  ];
  return list.filter((s) => s.lines.length > 0);
}

/**
 * Format a digest as a Slack incoming-webhook payload with Block Kit blocks. Pure.
 * All chat text is escaped, so it cannot create links or mentions.
 */
export function formatDigestForSlack(digest: Digest): SlackPayload {
  const channel = flatten(digest.channel);
  const headerText = cutTo(
    `Catch-up: ${channel === '' ? 'channel' : channel}`,
    SLACK_LIMITS.headerText,
  );
  const blocks: SlackBlock[] = [
    { type: 'header', text: { type: 'plain_text', text: headerText, emoji: true } },
  ];
  let remaining = SLACK_LIMITS.totalText - headerText.length;

  const summary = cutEscaped(
    escapeSlack(flatten(digest.summary) || 'No summary.'),
    Math.min(SUMMARY_SHARE, SLACK_LIMITS.sectionText, remaining),
  );
  if (summary !== '') {
    blocks.push({ type: 'section', text: { type: 'mrkdwn', text: summary } });
    remaining -= summary.length;
  }

  const context = cutEscaped(
    escapeSlack(
      `${String(digest.messageCount)} messages since ${shortTime(digest.from)} \u00b7 ${sourceLabel(digest)} \u00b7 IRC Reborn`,
    ),
    Math.min(SLACK_LIMITS.contextText, remaining),
  );
  if (context !== '') {
    blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: context }] });
    remaining -= context.length;
  }

  for (const section of sections(digest, escapeSlack)) {
    // Room for the bold title, a newline and at least one short line.
    const title = `*${escapeSlack(section.title)}*`;
    const budget = Math.min(SLACK_LIMITS.sectionText, remaining) - title.length - 1;
    if (budget < 20 || blocks.length >= SLACK_LIMITS.blocks - 1) break;
    const body = fitLines(
      section.lines.map((line) => `\u2022 ${line}`),
      budget,
    );
    if (body === '') continue;
    const text = `${title}\n${body}`;
    blocks.push({ type: 'divider' }, { type: 'section', text: { type: 'mrkdwn', text } });
    remaining -= text.length;
  }

  const fallback = cutEscaped(
    escapeSlack(`Catch-up for ${channel}: ${flatten(digest.summary) || 'No summary.'}`),
    SLACK_LIMITS.fallbackText,
  );
  return { text: fallback, blocks, unfurl_links: false, unfurl_media: false };
}

/**
 * Format a digest as a Discord webhook payload with one embed. Pure.
 * Mentions are disabled through allowed_mentions and made inert in the text.
 */
export function formatDigestForDiscord(digest: Digest): DiscordPayload {
  const channel = flatten(digest.channel);
  const title = cutTo(
    neutralizeDiscord(`Catch-up: ${channel === '' ? 'channel' : channel}`),
    DISCORD_LIMITS.title,
  );
  const footer = cutTo(
    neutralizeDiscord(
      `${String(digest.messageCount)} messages since ${shortTime(digest.from)} \u00b7 ${sourceLabel(digest)} \u00b7 IRC Reborn`,
    ),
    DISCORD_LIMITS.footer,
  );
  let remaining = DISCORD_LIMITS.embedTotal - title.length - footer.length;

  const description = cutTo(
    neutralizeDiscord(flatten(digest.summary) || 'No summary.'),
    Math.min(DISCORD_LIMITS.description, SUMMARY_SHARE, remaining),
  );
  remaining -= description.length;

  const fields: DiscordEmbed['fields'] = [];
  for (const section of sections(digest, neutralizeDiscord)) {
    if (fields.length >= DISCORD_LIMITS.fields) break;
    const name = cutTo(section.title, DISCORD_LIMITS.fieldName);
    const budget = Math.min(DISCORD_LIMITS.fieldValue, remaining - name.length);
    if (budget < 20) break;
    const value = fitLines(
      section.lines.map((line) => `\u2022 ${line}`),
      budget,
    );
    // Discord rejects empty field values.
    if (value === '') continue;
    fields.push({ name, value });
    remaining -= name.length + value.length;
  }

  const embed: DiscordEmbed = {
    title,
    description: description === '' ? ELLIPSIS : description,
    color: DISCORD_COLOR,
    fields,
    footer: { text: footer },
  };
  const generated = Date.parse(digest.generatedAt);
  if (!Number.isNaN(generated)) embed.timestamp = new Date(generated).toISOString();
  return { username: 'IRC Reborn', allowed_mentions: { parse: [] }, embeds: [embed] };
}

/** Total characters Discord counts toward the 6 000 embed limit. */
export function discordEmbedLength(embed: DiscordEmbed): number {
  return (
    embed.title.length +
    embed.description.length +
    embed.footer.text.length +
    embed.fields.reduce((n, f) => n + f.name.length + f.value.length, 0)
  );
}

/** Total text characters across Slack blocks. */
export function slackBlocksLength(blocks: readonly SlackBlock[]): number {
  return blocks.reduce((n, block) => {
    if (block.type === 'divider') return n;
    if (block.type === 'context') return n + block.elements.reduce((m, e) => m + e.text.length, 0);
    return n + block.text.text.length;
  }, 0);
}

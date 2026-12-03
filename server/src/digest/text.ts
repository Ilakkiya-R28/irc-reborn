/** Characters allowed in an IRC nick, used to find nick boundaries in text. */
const NICK_CHAR = String.raw`A-Za-z0-9[\]\\\x60_^{|}\-`;

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&');

/**
 * True if `text` contains `nick` as a whole word, ignoring case.
 * `alice` matches "alice:", "@alice" and "thanks alice!" but not "malice" or "alice_2".
 */
export function mentionsNick(text: string, nick: string): boolean {
  if (nick === '') return false;
  const pattern = new RegExp(`(?<![${NICK_CHAR}])${escapeRegExp(nick)}(?![${NICK_CHAR}])`, 'i');
  return pattern.test(text);
}

/** Collapse control characters and whitespace runs to single spaces. */
export function flatten(text: string): string {
  // eslint-disable-next-line no-control-regex -- stripping control characters is the point
  return text.replace(/[\u0000-\u001F\u007F\s]+/g, ' ').trim();
}

/** Cut to at most `max` code points, adding an ellipsis when cut. */
export function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  return `${chars.slice(0, Math.max(max - 1, 0)).join('')}\u2026`;
}

/** Drop a trailing lone high surrogate left by slicing a string by UTF-16 index. */
export function sliceSafe(text: string, end: number): string {
  if (end >= text.length) return text;
  const sliced = text.slice(0, Math.max(end, 0));
  const last = sliced.charCodeAt(sliced.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? sliced.slice(0, -1) : sliced;
}

const timeOf = (timestamp: string): number => {
  const ms = Date.parse(timestamp);
  return Number.isNaN(ms) ? 0 : ms;
};

/** Total order for messages: time, then id. */
export function byTime(
  a: { timestamp: string; id: string },
  b: { timestamp: string; id: string },
): number {
  return timeOf(a.timestamp) - timeOf(b.timestamp) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

export { timeOf };

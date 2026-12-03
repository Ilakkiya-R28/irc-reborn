const NICK_PATTERN = /^[A-Za-z[\]\\`_^{|}][A-Za-z0-9[\]\\`_^{|}-]{0,29}$/;

/** True if the string contains NUL, CR or LF, which must never appear inside an IRC line. */
export function hasLineBreakChars(value: string): boolean {
  return value.includes('\0') || value.includes('\r') || value.includes('\n');
}

/** True for a channel name we are willing to send: `#` or `&` prefix, 2 to 50 chars. */
export function isValidChannel(value: string): boolean {
  if (value.length < 2 || value.length > 50) return false;
  if (!value.startsWith('#') && !value.startsWith('&')) return false;
  return !/[\s,]/.test(value) && !value.includes('\0') && !value.includes('\u0007');
}

/** True for a nickname that is safe to send. */
export function isValidNick(value: string): boolean {
  return NICK_PATTERN.test(value);
}

/** True if the target of an incoming message is a channel (`#`, `&`, `+` or `!`). */
export function isChannelTarget(value: string): boolean {
  return value.length > 1 && '#&+!'.includes(value.charAt(0));
}

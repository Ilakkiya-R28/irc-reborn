import type { ClientCommand } from '@irc-reborn/shared';
import { err, ok, type Result } from '../result.js';
import { hasLineBreakChars, isValidChannel } from '../irc/validate.js';

export const MAX_COMMAND_BYTES = 16 * 1024;
export const MAX_TEXT_LENGTH = 2000;

export interface CommandError {
  code: 'invalid_command';
  message: string;
}

const fail = (message: string): { ok: false; error: CommandError } =>
  err({ code: 'invalid_command', message });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Validate a raw WebSocket text frame from a browser. Never throws.
 * Unknown fields are ignored. Only fully validated commands are returned.
 */
export function parseClientCommand(raw: string): Result<ClientCommand, CommandError> {
  if (Buffer.byteLength(raw, 'utf8') > MAX_COMMAND_BYTES) return fail('Command is too large');

  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return fail('Command is not valid JSON');
  }
  if (!isRecord(data)) return fail('Command must be a JSON object');

  const { type, channel, text } = data;
  if (typeof channel !== 'string' || !isValidChannel(channel)) {
    return fail('channel must be a valid channel name such as #general');
  }

  switch (type) {
    case 'join_channel':
      return ok({ type, channel });
    case 'send_message':
      if (typeof text !== 'string' || text.length === 0 || text.length > MAX_TEXT_LENGTH) {
        return fail(`text must be a string of 1 to ${String(MAX_TEXT_LENGTH)} characters`);
      }
      if (hasLineBreakChars(text)) return fail('text must be a single line');
      return ok({ type, channel, text });
    default:
      return fail('Unknown command type');
  }
}

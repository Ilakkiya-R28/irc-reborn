import type { ShareTarget } from '@irc-reborn/shared';
import { err, ok, type Result } from '../result.js';

export interface WebhookError {
  code: 'webhook_timeout' | 'webhook_unreachable' | 'webhook_failed';
  /** Safe to log and return: never contains the webhook URL. */
  message: string;
  status?: number;
}

export interface WebhookOptions {
  timeoutMs: number;
  fetch?: typeof fetch;
}

const MAX_DETAIL = 200;

/** Remove anything that looks like a Slack or Discord webhook URL or its secret path. */
export function redactWebhooks(text: string): string {
  return text
    .replace(
      /https?:\/\/[^\s"']*(?:hooks\.slack(?:-gov)?\.com|discord(?:app)?\.com)[^\s"']*/gi,
      '[webhook]',
    )
    .replace(/\/(?:services|api\/webhooks)\/[^\s"']+/gi, '/[redacted]');
}

const label = (target: ShareTarget): string => (target === 'slack' ? 'Slack' : 'Discord');

/**
 * POST a JSON payload to a webhook URL that came from server configuration. Never throws,
 * and neither the URL nor the response body is included unredacted in errors.
 */
export async function postWebhook(
  target: ShareTarget,
  url: string,
  payload: unknown,
  options: WebhookOptions,
): Promise<Result<{ status: number }, WebhookError>> {
  const doFetch = options.fetch ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, options.timeoutMs);
  try {
    const response = await doFetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
      // A webhook must answer directly; a redirect could send the payload elsewhere.
      redirect: 'error',
    });
    if (response.ok) return ok({ status: response.status });
    let detail = '';
    try {
      detail = redactWebhooks((await response.text()).trim()).slice(0, MAX_DETAIL);
    } catch {
      detail = '';
    }
    return err({
      code: 'webhook_failed',
      message: `${label(target)} rejected the message (HTTP ${String(response.status)}${detail === '' ? '' : `: ${detail}`}).`,
      status: response.status,
    });
  } catch {
    return err(
      controller.signal.aborted
        ? {
            code: 'webhook_timeout',
            message: `${label(target)} did not answer within ${String(Math.round(options.timeoutMs / 1000))} s.`,
          }
        : {
            code: 'webhook_unreachable',
            message: `Could not reach ${label(target)}. Check the network connection.`,
          },
    );
  } finally {
    clearTimeout(timer);
  }
}

import { describe, expect, it } from 'vitest';
import { loadGatewayConfig, loadIrcConfig, loadLlmConfig, loadStoreConfig } from './config.js';

describe('loadIrcConfig', () => {
  it('uses dev server defaults', () => {
    expect(loadIrcConfig({})).toEqual({
      ok: true,
      value: { host: '127.0.0.1', port: 6667, nick: 'reborn', channels: ['#general'] },
    });
  });

  it('reads and trims values, and removes duplicate channels', () => {
    const result = loadIrcConfig({
      IRC_HOST: 'irc.example.net',
      IRC_PORT: '6668',
      IRC_NICK: 'ghost',
      IRC_CHANNELS: '#a, #b ,#a',
    });
    expect(result).toEqual({
      ok: true,
      value: { host: 'irc.example.net', port: 6668, nick: 'ghost', channels: ['#a', '#b'] },
    });
  });

  it('reports every invalid value', () => {
    const result = loadIrcConfig({ IRC_PORT: 'abc', IRC_NICK: '9x', IRC_CHANNELS: '#ok,nochan' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toHaveLength(3);
  });
});

describe('loadGatewayConfig', () => {
  it('defaults to loopback and the Vite dev origins', () => {
    expect(loadGatewayConfig({})).toEqual({
      ok: true,
      value: {
        host: '127.0.0.1',
        port: 3000,
        allowedOrigins: ['http://localhost:5173', 'http://127.0.0.1:5173'],
      },
    });
  });

  it('rejects an out-of-range port', () => {
    expect(loadGatewayConfig({ SERVER_PORT: '70000' }).ok).toBe(false);
  });
});

describe('loadStoreConfig', () => {
  it('defaults the database path and reads DB_PATH', () => {
    expect(loadStoreConfig({})).toEqual({ ok: true, value: { dbPath: './data/irc-reborn.db' } });
    expect(loadStoreConfig({ DB_PATH: ' /tmp/x.db ' })).toEqual({
      ok: true,
      value: { dbPath: '/tmp/x.db' },
    });
    expect(loadStoreConfig({ DB_PATH: '' })).toEqual({
      ok: true,
      value: { dbPath: './data/irc-reborn.db' },
    });
  });
});

describe('loadLlmConfig', () => {
  it('defaults to Anthropic with no key', () => {
    expect(loadLlmConfig({})).toEqual({
      ok: true,
      value: {
        provider: 'anthropic',
        apiKey: undefined,
        model: 'claude-haiku-5-5',
        timeoutMs: 20_000,
      },
    });
  });

  it('reads provider, key, model and timeout, with a per-provider default model', () => {
    expect(
      loadLlmConfig({ LLM_PROVIDER: 'OpenAI', LLM_API_KEY: ' k ', LLM_TIMEOUT_MS: '5000' }),
    ).toEqual({
      ok: true,
      value: { provider: 'openai', apiKey: 'k', model: 'gpt-6.1-terra', timeoutMs: 5000 },
    });
    expect(loadLlmConfig({ LLM_MODEL: 'claude-sonnet-5-5' })).toMatchObject({
      value: { model: 'claude-sonnet-5-5' },
    });
    expect(loadLlmConfig({ LLM_API_KEY: '   ' })).toMatchObject({ value: { apiKey: undefined } });
  });

  it('rejects an unknown provider and a bad timeout', () => {
    const result = loadLlmConfig({ LLM_PROVIDER: 'gemini', LLM_TIMEOUT_MS: '5' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toHaveLength(2);
  });
});

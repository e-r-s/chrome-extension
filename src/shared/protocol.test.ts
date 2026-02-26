import { describe, expect, it } from 'vitest';
import { createChatPayload, isRemoteEnvelope } from './protocol';

describe('shared/protocol', () => {
  it('accepts valid remote envelopes', () => {
    expect(
      isRemoteEnvelope({
        kind: 'COMMAND',
        command: { id: '1', type: 'CLICK', payload: { selector: 'button' } }
      })
    ).toBe(true);
  });

  it('rejects non-object payloads', () => {
    expect(isRemoteEnvelope(null)).toBe(false);
    expect(isRemoteEnvelope('text')).toBe(false);
  });

  it('creates chat payload shape', () => {
    const payload = createChatPayload({
      prompt: 'Summarize this page',
      context: 'Example context',
      mode: 'summary'
    });

    expect(payload).toEqual({
      prompt: 'Summarize this page',
      context: 'Example context',
      mode: 'summary'
    });
  });
});

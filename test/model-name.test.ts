import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const { modelName } = await import(new URL('../public/dom.js', import.meta.url).href);

describe('modelName', () => {
  it('names current models by family and version', () => {
    assert.equal(modelName('claude-opus-5-5'), 'Opus 5.5');
    assert.equal(modelName('claude-fable-5-1'), 'Fable 5.1');
    assert.equal(modelName('claude-sonnet-4-5-20250929'), 'Sonnet 4.5');
    assert.equal(modelName('claude-opus-4'), 'Opus 4');
  });

  it('names older models, whose version comes first, the same way', () => {
    assert.equal(modelName('claude-3-5-haiku-20241022'), 'Haiku 3.5');
    assert.equal(modelName('claude-3-opus-20240229'), 'Opus 3');
  });

  it('keeps the 1M context window', () => {
    assert.equal(modelName('claude-opus-4-6[1m]'), 'Opus 4.6 1M');
  });

  it('leaves an id it does not know as it is, without claude-', () => {
    assert.equal(modelName('claude-experimental'), 'experimental');
    assert.equal(modelName('gpt-oss'), 'gpt-oss');
  });
});

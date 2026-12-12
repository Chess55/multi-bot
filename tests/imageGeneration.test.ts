import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildImagePrompt,
  looksLikeImage,
  parseRetryAfterMs,
  providerOrder,
  resolveAspect,
  resolveStyle,
} from '../src/tools/definitions/generateImage.js';

test('image prompts carry the chosen style and framing', () => {
  const portrait = buildImagePrompt('a red fox in a misty forest', 'photo', 'portrait');
  assert.match(portrait, /^a red fox in a misty forest, /);
  assert.match(portrait, /photorealistic/);
  assert.match(portrait, /vertical portrait composition/);

  const logo = buildImagePrompt('coffee shop mark', 'logo', 'square');
  assert.match(logo, /minimal vector logo/);
  assert.match(logo, /square composition/);
  assert.match(logo, /highly detailed/);

  // A prompt that already says it all is not padded twice.
  const rich = buildImagePrompt(
    'a fox, photorealistic, natural lighting, 50mm photograph, fine detail, sharp focus',
    'photo',
    'square',
  );
  assert.equal((rich.match(/photorealistic/g) || []).length, 1);
  assert.equal((rich.match(/highly detailed/g) || []).length, 0);
});

test('image options are normalised, with sane defaults', () => {
  assert.equal(resolveAspect('PORTRAIT'), 'portrait');
  assert.equal(resolveAspect('vertical'), 'portrait');
  assert.equal(resolveAspect('story'), 'portrait');
  assert.equal(resolveAspect('banner'), 'wide');
  assert.equal(resolveAspect('16:9'), 'wide');
  assert.equal(resolveAspect('landscape'), 'landscape');
  assert.equal(resolveAspect(undefined), 'square');
  assert.equal(resolveAspect(42), 'square');

  assert.equal(resolveStyle('ANIME'), 'anime');
  assert.equal(resolveStyle('cinematic'), 'cinematic');
  assert.equal(resolveStyle('oil painting'), 'auto');
  assert.equal(resolveStyle(undefined), 'auto');
});

test('provider order protects non-square composition', () => {
  assert.deepEqual(providerOrder('square'), ['ovh', 'pollinations']);
  assert.deepEqual(providerOrder('portrait'), ['pollinations', 'ovh']);
  assert.deepEqual(providerOrder('landscape'), ['pollinations', 'ovh']);
  assert.deepEqual(providerOrder('wide'), ['pollinations', 'ovh']);
});

test('only real image bytes are accepted', () => {
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000)]);
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(2000)]);
  const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(2000)]);

  assert.equal(looksLikeImage(jpeg), true);
  assert.equal(looksLikeImage(png), true);
  assert.equal(looksLikeImage(webp), true);
  assert.equal(looksLikeImage(Buffer.from('{"error":"rate limited"}'.repeat(100))), false);
  assert.equal(looksLikeImage(Buffer.from([0xff, 0xd8, 0xff])), false, 'too short to be a picture');
});

test('rate-limit waits are read from headers or the provider message', () => {
  assert.equal(parseRetryAfterMs('12', ''), 12_000);
  assert.equal(parseRetryAfterMs(null, '{"error":"Free limit reached. Retry after 14s."}'), 14_000);
  assert.equal(parseRetryAfterMs('999', ''), 60_000, 'wait is capped');
  assert.equal(parseRetryAfterMs(null, 'no hint here'), 0);
});

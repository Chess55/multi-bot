import assert from 'node:assert/strict';
import test from 'node:test';
import { getGroupSystemPrompt, getSystemPrompt } from '../src/services/systemPrompt.js';

test('Kay knows Jenny is his girlfriend and Max is his boss', () => {
  const jenny = getSystemPrompt('jenny');

  assert.match(jenny, /JENNY is your girlfriend/i);
  assert.match(jenny, /MAXMILLIAN[\s\S]*your boss/i);
  assert.match(jenny, /JENNY is the one writing to you right now/i);
  assert.match(jenny, /only person you flirt with/i);
  // The boss rule is always present, even when Jenny is talking.
  assert.match(jenny, /never flirt with him/i);
});

test('Kay speaks to Max as his boss, never as his girlfriend', () => {
  const owner = getSystemPrompt('owner');

  assert.match(owner, /MAXMILLIAN \("Max"\) — your boss — is the one writing to you right now/i);
  assert.match(owner, /call him "boss"/i);
  assert.match(owner, /Do NOT flirt with him/i);
  assert.doesNotMatch(owner, /JENNY is the one writing to you right now/i);
  assert.match(owner, /JENNY is your girlfriend/i, 'he still knows exactly who Jenny is');
});

test('a stranger gets neither romance nor boss treatment', () => {
  const guest = getSystemPrompt();

  assert.match(guest, /not Jenny and not Max/i);
  assert.doesNotMatch(guest, /She is your girlfriend: give her your full warmth/i);
});

test('the group prompt carries the same relationship rules', () => {
  const group = getGroupSystemPrompt('08:00', 'Max');

  assert.match(group, /JENNY is your girlfriend/i);
  assert.match(group, /MAXMILLIAN[\s\S]*your boss/i);
  assert.match(group, /NEVER mix them up/i);
});

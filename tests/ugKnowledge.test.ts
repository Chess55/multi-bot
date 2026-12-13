import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatUgKnowledge,
  getUgSection,
  resolveUgSections,
  UG_TOPIC_IDS,
} from '../src/data/ugKnowledge.js';
import { allTools } from '../src/tools/definitions/index.js';
import { definition, execute } from '../src/tools/definitions/universityOfGhana.js';
import { getGroupSystemPrompt, getSystemPrompt } from '../src/services/systemPrompt.js';

test('UG overview carries the official identity and student figures', () => {
  const overview = getUgSection('overview');
  assert.ok(overview);
  const text = formatUgKnowledge('overview').text;

  assert.match(text, /11 August 1948/);
  assert.match(text, /1 October 1961/);
  assert.match(text, /63,646 undergraduate/);
  assert.match(text, /four colleges/i);
  assert.match(text, /Legon/);
});

test('UG history and admissions facts are accurate', () => {
  const history = formatUgKnowledge('history').text;
  assert.match(history, /University College of the Gold Coast/);
  assert.match(history, /David Mowbray Balme/);
  assert.match(history, /Act 79/);

  const admissions = formatUgKnowledge('admissions').text;
  assert.match(admissions, /not more than 24/i);
  assert.match(admissions, /not more than 30/i);
  assert.match(admissions, /WASSCE/);
  assert.match(admissions, /MBChB/);
  assert.match(admissions, /admissions\.ug\.edu\.gh/);
});

test('UG cut-offs, calendar and fees match the 2026/2027 official pages', () => {
  const cutoffs = formatUgKnowledge('cutoffs').text;
  assert.match(cutoffs, /Medicine \(MBChB\): 7/);
  assert.match(cutoffs, /Law \(LLB\): 6/);
  assert.match(cutoffs, /Computer Science: 7/);
  assert.match(cutoffs, /Distance education: BA 30/);

  const calendar = formatUgKnowledge('calendar').text;
  assert.match(calendar, /Teaching begins Monday 26 October 2026/);
  assert.match(calendar, /23 January – 14 February 2027/);
  assert.match(calendar, /different dates/);

  const fees = formatUgKnowledge('fees').text;
  assert.match(fees, /at least 50%/i);
  assert.match(fees, /100% is required before second-semester registration/i);
  assert.match(fees, /schedule-fees/);
});

test('UG contacts and leadership are present', () => {
  const contacts = formatUgKnowledge('contacts').text;
  assert.match(contacts, /P\.O\. Box LG 25/);
  assert.match(contacts, /admissions@ug\.edu\.gh/);
  assert.match(contacts, /\+233 \(0\)302 213850/);

  const leadership = formatUgKnowledge('leadership').text;
  assert.match(leadership, /Nana Aba Appiah Amfo/);
  assert.match(leadership, /Mary Chinery-Hesse/);
  assert.match(leadership, /Michael Opare Atuah/);
});

test('free-text questions resolve to the right UG section', () => {
  const medicine = resolveUgSections('What aggregate do I need for medicine?').map((s) => s.id);
  assert.ok(medicine.includes('admissions') || medicine.includes('cutoffs'));

  const exams = resolveUgSections('When do first semester exams start?').map((s) => s.id);
  assert.ok(exams.includes('calendar'));

  const hostel = resolveUgSections('Tell me about hostels and halls').map((s) => s.id);
  assert.ok(hostel.includes('campuses') || hostel.includes('student-life'));

  assert.deepEqual(resolveUgSections('something completely unrelated').map((s) => s.id), [
    'overview',
  ]);
});

test('university_of_ghana is registered and answers with official facts', async () => {
  assert.ok(
    allTools.some((tool) => tool.name === 'university_of_ghana'),
    'the UG tool must be registered for Kay',
  );
  assert.equal(definition.function.name, 'university_of_ghana');
  assert.deepEqual(definition.function.parameters.properties.topic.enum, UG_TOPIC_IDS);

  const feeAnswer = await execute({ topic: 'fees' }, {} as any);
  assert.equal(feeAnswer.success, true);
  assert.match(String(feeAnswer.message), /50%/);
  assert.match(String(feeAnswer.message), /ug\.edu\.gh\/aad\/schedule-fees/);
  assert.match(String(feeAnswer.message), /2026\/2027/);

  const examAnswer = await execute(
    { question: 'When do first semester exams start?' },
    {} as any,
  );
  assert.equal(examAnswer.success, true);
  assert.match(String(examAnswer.message), /23 January – 14 February 2027/);
});

test('Kay is told to use the UG tool before answering UG questions', () => {
  for (const prompt of [getSystemPrompt('jenny'), getGroupSystemPrompt('08:00', 'Max')]) {
    assert.match(prompt, /university_of_ghana/);
    assert.match(prompt, /UNIVERSITY OF GHANA/);
    assert.match(prompt, /Never invent UG numbers/);
  }
});

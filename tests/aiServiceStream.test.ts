import assert from 'node:assert/strict';
import { createServer, type ServerResponse } from 'node:http';
import test from 'node:test';
import { AIService } from '../src/services/aiService.js';

type StreamCallback = (chunk: { content: string; done: boolean }) => void;

interface EnvSnapshot {
  provider?: string;
  baseUrl?: string;
  apiKey?: string;
  model?: string;
}

function snapshotEnv(): EnvSnapshot {
  return {
    provider: process.env.AI_PROVIDER,
    baseUrl: process.env.OTHER_BASE_URL ?? process.env.OLLAMA_BASE_URL,
    apiKey: process.env.OTHER_API_KEY,
    model: process.env.OTHER_MODEL ?? process.env.OLLAMA_MODEL,
  };
}

function restoreEnv(snapshot: EnvSnapshot): void {
  if (snapshot.provider === undefined) delete process.env.AI_PROVIDER;
  else process.env.AI_PROVIDER = snapshot.provider;
  if (snapshot.baseUrl === undefined) {
    delete process.env.OTHER_BASE_URL;
    delete process.env.OLLAMA_BASE_URL;
  } else if (process.env.AI_PROVIDER === 'ollama') {
    process.env.OLLAMA_BASE_URL = snapshot.baseUrl;
  } else {
    process.env.OTHER_BASE_URL = snapshot.baseUrl;
  }
  if (snapshot.apiKey === undefined) delete process.env.OTHER_API_KEY;
  else process.env.OTHER_API_KEY = snapshot.apiKey;
  if (snapshot.model === undefined) {
    delete process.env.OTHER_MODEL;
    delete process.env.OLLAMA_MODEL;
  } else if (process.env.AI_PROVIDER === 'ollama') {
    process.env.OLLAMA_MODEL = snapshot.model;
  } else {
    process.env.OTHER_MODEL = snapshot.model;
  }
}

function chunk(delta: Record<string, unknown>, finish: string | null = null) {
  return {
    id: 'chatcmpl-test',
    object: 'chat.completion.chunk',
    created: 0,
    model: 'test-model',
    choices: [{ index: 0, delta, finish_reason: finish }],
  };
}

function writeSse(res: ServerResponse, events: unknown[]): void {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  for (const event of events) {
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  }
  res.write('data: [DONE]\n\n');
  res.end();
}

async function withServer(
  handler: Parameters<typeof createServer>[1],
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
}

test('OpenAI stream preserves token whitespace and emits the final answer', async () => {
  await withServer(
    (_req, res) => {
      writeSse(res, [
        chunk({ role: 'assistant', content: 'Menurut' }),
        chunk({ content: ' info' }),
        chunk({ content: ' terbaru' }),
        chunk({}, 'stop'),
      ]);
    },
    async (baseUrl) => {
      const previous = snapshotEnv();
      process.env.AI_PROVIDER = 'other';
      process.env.OTHER_BASE_URL = baseUrl;
      process.env.OTHER_API_KEY = 'test-key';
      process.env.OTHER_MODEL = 'test-model';

      try {
        const service = new AIService();
        const snapshots: string[] = [];
        const result = await service.chatStream(
          'stream-spacing-test',
          'Halo',
          undefined,
          ((value) => {
            if (!value.done) snapshots.push(value.content);
          }) satisfies StreamCallback,
        );

        assert.equal(result, 'Menurut info terbaru');
        assert.equal(snapshots.at(-1), 'Menurut info terbaru');
      } finally {
        restoreEnv(previous);
      }
    },
  );
});

test('Ollama stream preserves token whitespace across fragmented JSON lines', async () => {
  const wire = [
    JSON.stringify({ message: { content: 'Penyebabnya' }, done: false }),
    JSON.stringify({ message: { content: ' ada' }, done: false }),
    JSON.stringify({ message: { content: ' dua.' }, done: false }),
    JSON.stringify({ message: { content: '' }, done: true }),
  ].join('\n') + '\n';

  await withServer(
    (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      // Deliberately split a JSON record in half.
      res.write(wire.slice(0, 9));
      res.write(wire.slice(9, 61));
      res.end(wire.slice(61));
    },
    async (baseUrl) => {
      const previous = snapshotEnv();
      process.env.AI_PROVIDER = 'ollama';
      process.env.OLLAMA_BASE_URL = baseUrl;
      process.env.OLLAMA_MODEL = 'test-model';

      try {
        const service = new AIService();
        const snapshots: string[] = [];
        const result = await service.chatStream(
          'ollama-stream-spacing-test',
          'Kenapa?',
          undefined,
          ((value) => {
            if (!value.done) snapshots.push(value.content);
          }) satisfies StreamCallback,
        );

        assert.equal(result, 'Penyebabnya ada dua.');
        assert.equal(snapshots.at(-1), 'Penyebabnya ada dua.');
      } finally {
        restoreEnv(previous);
      }
    },
  );
});

test('stream replaces a truncated tool-call marker with a safe fallback', async () => {
  await withServer(
    (_req, res) => {
      writeSse(res, [chunk({ role: 'assistant', content: '<tool_calls' }), chunk({}, 'stop')]);
    },
    async (baseUrl) => {
      const previous = snapshotEnv();
      process.env.AI_PROVIDER = 'other';
      process.env.OTHER_BASE_URL = baseUrl;
      process.env.OTHER_API_KEY = 'test-key';
      process.env.OTHER_MODEL = 'test-model';

      try {
        const service = new AIService();
        const snapshots: string[] = [];
        const result = await service.chatStream(
          'stream-malformed-tool-call-test',
          'Cari berita',
          undefined,
          ((value) => {
            if (!value.done) snapshots.push(value.content);
          }) satisfies StreamCallback,
        );

        assert.equal(result, 'Sorry, the search failed to process. Please try again in a moment.');
        assert.equal(
          snapshots.some((content) => content.includes('<tool_calls')),
          false,
        );
      } finally {
        restoreEnv(previous);
      }
    },
  );
});

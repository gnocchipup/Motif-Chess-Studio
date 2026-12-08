import assert from 'node:assert/strict';
import { createLichessQueue, fetchLichessGames } from '../src/lib/pgn';

/**
 * Lichess downloading: one request at a time, spaced, streamed with progress, and abortable.
 *
 * The endpoint is a single streamed response (Lichess throttles it to ~25 games a second), so "batching" it
 * into smaller requests would only add round trips. These tests pin the politeness that belongs *between*
 * calls, and the progress that belongs *inside* one.
 */

const encoder = new TextEncoder();

/** A Response whose body arrives as the chunks we choose, like a streamed PGN export. */
function streamingResponse(chunks: string[], status = 200) {
  let index = 0;
  const body = new ReadableStream<Uint8Array>({
    // The gap matters: a synchronous `pull` lets the runtime hand every chunk over in one read, which would
    // test the final count instead of the progress along the way.
    async pull(controller) {
      if (index >= chunks.length) { controller.close(); return; }
      if (index > 0) await new Promise((resolve) => setTimeout(resolve, 10));
      controller.enqueue(encoder.encode(chunks[index++]));
    },
  });
  return new Response(body, { status });
}

// Two games, comfortably past the 2 KB report threshold so progress is reported mid-stream.
const PADDING = '1. e4 e5 '.repeat(300);
const PGN = `[Event "one"]\n${PADDING}\n1-0\n\n[Event "two"]\n1. d4 d5 0-1\n\n`;
const SPLIT = PGN.indexOf('[Event "two"]');

async function main() {
  const originalFetch = globalThis.fetch;
  try {
    // 1. A streamed body is reassembled in order, and games are counted while it arrives.
    const progress: number[] = [];
    globalThis.fetch = (async () => streamingResponse([PGN.slice(0, SPLIT), PGN.slice(SPLIT)])) as typeof fetch;
    const text = await fetchLichessGames('tester', 'all', ['blitz'], 2, { onProgress: (games) => progress.push(games) });
    assert.equal(text, PGN, 'the streamed chunks are reassembled into the same PGN');
    assert.deepEqual(progress, [1, 2], 'progress counts games as they land, not only at the end');

    // 2. Aborting stops the download where it is instead of finishing it.
    const abort = new AbortController();
    globalThis.fetch = (async (_url: unknown, init?: { signal?: AbortSignal }) => new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('[Event "one"]\n'));
        init?.signal?.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')));
      },
    }), { status: 200 })) as unknown as typeof fetch;
    const pending = fetchLichessGames('tester', 'all', ['blitz'], 2, { signal: abort.signal });
    setTimeout(() => abort.abort(), 10);
    await assert.rejects(pending, /Fetch stopped/, 'an aborted download reports that it was stopped');

    // 3. Two calls never run at once, and they are spaced apart.
    const events: string[] = [];
    const queue = createLichessQueue(40);
    await Promise.all([
      queue.run(async () => { events.push('a-start'); await new Promise((resolve) => setTimeout(resolve, 25)); events.push('a-end'); }),
      queue.run(async () => { events.push('b-start'); events.push('b-end'); }),
    ]);
    assert.deepEqual(events, ['a-start', 'a-end', 'b-start', 'b-end'], 'only one request is ever in flight');
    const starts: number[] = [];
    const spaced = createLichessQueue(60);
    await Promise.all([
      spaced.run(async () => { starts.push(Date.now()); }),
      spaced.run(async () => { starts.push(Date.now()); }),
    ]);
    assert.ok(starts[1] - starts[0] >= 55, `consecutive requests leave the gap (${starts[1] - starts[0]} ms)`);

    // 4. A penalty holds the next request back — that is what a 429 does for every caller.
    const cooled = createLichessQueue(0);
    cooled.penalise(80);
    const startedAt = Date.now();
    await cooled.run(async () => {});
    assert.ok(Date.now() - startedAt >= 70, 'a penalised queue waits before its next request');

    // 5. A 429 with no retries left reports the rate limit, not the generic status.
    globalThis.fetch = (async () => new Response('', { status: 429 })) as typeof fetch;
    await assert.rejects(fetchLichessGames('tester', 'all', ['blitz'], 2, { retries: 1 }), /rate limit/);

    // 6. LAST: a 429 also cools the shared queue down for a minute, so nothing may fetch after this test.
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return calls === 1 ? new Response('', { status: 429, headers: { 'Retry-After': '1' } }) : streamingResponse([PGN]);
    }) as typeof fetch;
    const waits: number[] = [];
    const retried = await fetchLichessGames('tester', 'all', ['blitz'], 2, { retries: 2, onWait: (_attempt, waitMs) => waits.push(waitMs) });
    assert.equal(retried, PGN, 'the retry returns the games after the pause');
    assert.deepEqual(waits, [1000], 'Retry-After is honoured to the second');

    console.log('Lichess fetch passed: streamed progress, abort, one-at-a-time pacing, penalties, Retry-After.');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });

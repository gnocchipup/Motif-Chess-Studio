import { Chess, type Color, type Square } from 'chess.js';
import type { ParsedGame, TimeControl } from './types';
import type { SamplePosition } from './motifs';
import { yieldToUi } from './yield';

export const STARTER_PGN = `[Event "Italian Game"]
[White "Archive"]
[Black "Archive"]

1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3 Nf6 5. d3 d6 6. O-O O-O 7. Re1 a6 8. Bb3 Ba7 *

[Event "Queen's Gambit"]
[White "Archive"]
[Black "Archive"]

1. d4 d5 2. c4 e6 3. Nc3 Nf6 4. Bg5 Be7 5. e3 O-O 6. Nf3 h6 7. Bh4 b6 *

[Event "Sicilian Defence"]
[White "Archive"]
[Black "Archive"]

1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6 6. Be3 e5 7. Nb3 Be6 *

[Event "Ruy Lopez"]
[White "Archive"]
[Black "Archive"]

1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 *

[Event "English Opening"]
[White "Archive"]
[Black "Archive"]

1. c4 e5 2. Nc3 Nf6 3. g3 d5 4. cxd5 Nxd5 5. Bg2 Nb6 6. Nf3 Nc6 *`;

function splitGames(raw: string): string[] {
  const text = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trim();
  if (!text) return [];
  const eventStarts = [...text.matchAll(/^\[Event\s+"/gm)].map((match) => match.index);
  const whiteStarts = [...text.matchAll(/^\[White\s+"/gm)].map((match) => match.index);
  const starts = eventStarts.length ? eventStarts : whiteStarts.length ? whiteStarts : [];
  if (starts.length) {
    return starts.map((start, index) => text.slice(start, starts[index + 1] ?? text.length).trim()).filter(Boolean);
  }
  const chunks: string[] = [];
  const separator = /(?:1-0|0-1|1\/2-1\/2|\*)\s*(?=1\.\s)/g;
  let start = 0;
  for (const match of text.matchAll(separator)) {
    const end = match.index + match[0].length;
    chunks.push(text.slice(start, end).trim());
    start = end;
  }
  chunks.push(text.slice(start).trim());
  return chunks.filter(Boolean);
}

/**
 * The headers with the PGN's own result restored. chess.js derives `Result` from the movetext
 * termination, so a file that carries `[Result "1-0"]` but ends its moves with `*` would otherwise
 * read as unfinished. The explicit tag wins; the movetext result is only a fallback.
 */
function headersWithResult(chunk: string, headers: Record<string, string>): Record<string, string> {
  const raw = chunk.match(/^\[Result\s+"([^"]*)"\]/m)?.[1]?.trim();
  const result = raw && raw !== '*' ? raw : headers.Result ?? '*';
  return { ...headers, Result: result };
}

export function parseSinglePgn(raw: string): ParsedGame {
  const [chunk] = splitGames(raw);
  if (!chunk) throw new Error('Paste a PGN first.');
  const chess = new Chess();
  chess.loadPgn(chunk);
  const moves = chess.history({ verbose: true });
  if (!moves.length) throw new Error('This PGN has no moves.');
  const parsedHeaders: Record<string, string> = chess.getHeaders();
  const headers = headersWithResult(chunk, parsedHeaders);
  return {
    headers,
    initialFen: headers.SetUp === '1' ? headers.FEN : undefined,
    moves: moves.map(({ color, from, to, promotion, san }) => ({ color, from, to, promotion, san })),
  };
}

export async function parsePgnCollection(raw: string, onProgress?: (done: number, total: number) => void): Promise<{
  games: ParsedGame[];
  skipped: number;
}> {
  const chunks = splitGames(raw);
  const games: ParsedGame[] = [];
  let skipped = 0;
  for (let index = 0; index < chunks.length; index++) {
    try {
      const chess = new Chess();
      chess.loadPgn(chunks[index]);
      const moves = chess.history({ verbose: true });
      if (!moves.length) throw new Error('Empty game');
      const parsedHeaders: Record<string, string> = chess.getHeaders();
      const headers = headersWithResult(chunks[index], parsedHeaders);
      games.push({
        headers,
        initialFen: headers.SetUp === '1' ? headers.FEN : undefined,
        moves: moves.map(({ color, from, to, promotion, san }) => ({ color, from, to, promotion, san })),
      });
    } catch {
      skipped += 1;
    }
    if (index % 15 === 14) {
      onProgress?.(index + 1, chunks.length);
      await yieldToUi();
    }
  }
  onProgress?.(chunks.length, chunks.length);
  if (!games.length) throw new Error('No valid standard-chess games found. Upload a PGN with moves and player headers.');
  return { games, skipped };
}

/**
 * Which moves of a PGN collection a profile learns from.
 *
 * `player` matches one exact White/Black header (the historical behaviour). `all` takes every move
 * by either side, so a collection of many players can be profiled as one population. `winner` and
 * `loser` take the moves of the side that won / lost each game, which needs a decisive `Result`
 * header; draws, unfinished games and games without the header contribute nothing.
 */
export type SampleMode = 'player' | 'all' | 'winner' | 'loser';

export type SampleSelector =
  | { mode: 'player'; name: string }
  | { mode: 'all' }
  | { mode: 'winner' }
  | { mode: 'loser' };

/** Winner of a PGN game from its `Result` header; null for draws, unfinished games and no header. */
export function winnerOf(headers: Record<string, string>): Color | null {
  const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === 'result');
  const result = entry?.[1]?.trim();
  if (result === '1-0') return 'w';
  if (result === '0-1') return 'b';
  return null;
}

/** Which colours' moves this game contributes to the sample. Computed once per game, not per move. */
export function sampleColours(headers: Record<string, string>, selector: SampleSelector): { white: boolean; black: boolean } {
  if (selector.mode === 'all') return { white: true, black: true };
  if (selector.mode === 'player') {
    const name = selector.name.trim().toLowerCase();
    return {
      white: !!name && headers.White?.trim().toLowerCase() === name,
      black: !!name && headers.Black?.trim().toLowerCase() === name,
    };
  }
  const winner = winnerOf(headers);
  if (selector.mode === 'winner') return { white: winner === 'w', black: winner === 'b' };
  // The loser is the side that did not win; a draw has neither.
  return { white: winner === 'b', black: winner === 'w' };
}

/** Human label for a selector: the player's name, or "All players" / "Winners" / "Losers". */
export function sampleSelectorLabel(selector: SampleSelector | string): string {
  if (typeof selector === 'string') return selector.trim();
  if (selector.mode === 'player') return selector.name.trim();
  return selector.mode === 'all' ? 'All players' : selector.mode === 'winner' ? 'Winners' : 'Losers';
}

function emptySampleMessage(selector: SampleSelector): string {
  if (selector.mode === 'player') return `No positions found for "${selector.name.trim()}". Match the White or Black PGN header exactly.`;
  if (selector.mode === 'all') return 'No moves found in those PGNs.';
  const side = selector.mode === 'winner' ? 'winning' : 'losing';
  return `No ${side} moves found. This sample needs games with a decisive Result header (1-0 or 0-1); draws and unfinished games are skipped.`;
}

export function samplePlayerPositions(games: ParsedGame[], target: SampleSelector | string, count: number): { samples: SamplePosition[]; matchingGames: number; available: number } {
  const selector: SampleSelector = typeof target === 'string' ? { mode: 'player', name: target } : target;
  if (selector.mode === 'player' && !selector.name.trim()) throw new Error('Enter the player name from the PGN headers.');
  const positions: SamplePosition[] = [];
  let matchingGames = 0;
  for (const game of games) {
    const colours = sampleColours(game.headers, selector);
    if (!colours.white && !colours.black) continue;
    matchingGames += 1;
    const board = new Chess(game.initialFen);
    game.moves.forEach((move, moveIndex) => {
      if ((move.color === 'w' && colours.white) || (move.color === 'b' && colours.black)) {
        positions.push({
          fen: board.fen(),
          move: { from: move.from, to: move.to, promotion: move.promotion },
          continuation: game.moves.slice(moveIndex + 1, moveIndex + 3)
            .map((next) => ({ from: next.from, to: next.to, promotion: next.promotion })),
        });
      }
      board.move({ from: move.from, to: move.to, promotion: move.promotion });
    });
  }
  if (!positions.length) throw new Error(emptySampleMessage(selector));
  for (let index = positions.length - 1; index > 0; index--) {
    const other = Math.floor(Math.random() * (index + 1));
    [positions[index], positions[other]] = [positions[other], positions[index]];
  }
  return { samples: positions.slice(0, Math.max(1, Math.min(count, positions.length))), matchingGames, available: positions.length };
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Lichess asks for one request at a time; this is the gap we leave between two of them. */
export const LICHESS_GAP_MS = 1200;

export type LichessQueue = {
  /** Runs the task with no other Lichess request in flight, once the polite gap has elapsed. */
  run<T>(task: () => Promise<T>): Promise<T>;
  /** Push the next request back — a 429 means "wait a minute", and that applies to every caller. */
  penalise(ms: number): void;
};

/**
 * One Lichess request at a time, spaced out.
 *
 * The API documentation is explicit: "Only make one request at a time", and a 429 means waiting a minute.
 * Every Lichess call in the app goes through this queue, so a mass run that fetches twenty players waits
 * between them instead of hammering the endpoint — and a rate limit hit in one row slows the next one down
 * too. The first call never waits.
 */
export function createLichessQueue(gapMs = LICHESS_GAP_MS): LichessQueue {
  let lock: Promise<void> = Promise.resolve();
  let cooldownUntil = 0;
  return {
    async run<T>(task: () => Promise<T>): Promise<T> {
      const previous = lock;
      let release!: () => void;
      lock = new Promise<void>((resolve) => { release = resolve; });
      await previous;
      try {
        const wait = cooldownUntil - Date.now();
        if (wait > 0) await sleep(wait);
        return await task();
      } finally {
        // A penalty set while this request was in flight must survive the gap being re-armed here.
        cooldownUntil = Math.max(cooldownUntil, Date.now() + gapMs);
        release();
      }
    },
    penalise(ms: number) {
      cooldownUntil = Math.max(cooldownUntil, Date.now() + ms);
    },
  };
}

const lichessQueue = createLichessQueue();

/** Lichess starts every game in a PGN export with an `[Event "…"]` tag, so those tags count games. */
const EVENT_TAG = '[Event "';

/**
 * Reads a PGN body while it is still arriving.
 *
 * Lichess throttles the game stream to roughly 25 games a second (anonymous), so a big pull is a long, silent
 * download. Counting games as they land turns that into progress without asking for anything extra — still the
 * one request the API asks for, and the whole body is returned as before.
 *
 * The count is incremental (each chunk is scanned once, with the tag's tail carried over so a tag split across
 * two chunks is still counted once): rescanning a 5 000-game body on every chunk would be quadratic, and the
 * whole point here is a big download.
 */
async function readPgnStream(response: Response, onProgress?: (games: number) => void, signal?: AbortSignal): Promise<string> {
  if (!response.body) {
    const text = await response.text();
    onProgress?.(text.split(EVENT_TAG).length - 1);
    return text;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let games = 0;
  let carry = '';
  let reported = 0;
  let reportedAt = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value, { stream: true });
      text += chunk;
      const window = carry + chunk;
      for (let at = window.indexOf(EVENT_TAG); at !== -1; at = window.indexOf(EVENT_TAG, at + EVENT_TAG.length)) games += 1;
      carry = window.slice(-(EVENT_TAG.length - 1));
      // Report at most every 2 KB: the UI does not need a counter tick per game.
      if (onProgress && games !== reported && text.length - reportedAt >= 2048) {
        reportedAt = text.length;
        reported = games;
        onProgress(games);
      }
    }
    text += decoder.decode();
  } catch (error) {
    if (signal?.aborted) throw new Error('Fetch stopped.');
    throw error;
  } finally {
    try { reader.releaseLock(); } catch { /* an aborted stream has already released it */ }
  }
  if (onProgress && games !== reported) onProgress(games);
  return text;
}

export async function fetchLichessGames(
  username: string, rated: 'all' | 'rated' | 'casual', speeds: string[], limit: number,
  options?: {
    retries?: number;
    onWait?: (attempt: number, waitMs: number) => void;
    /** Games received so far, while the stream is still arriving. */
    onProgress?: (games: number) => void;
    /** Stops the download (and its retries) — the mass builder's Stop button. */
    signal?: AbortSignal;
  },
): Promise<string> {
  if (!/^[a-zA-Z0-9_-]{2,30}$/.test(username.trim())) throw new Error('Enter a valid Lichess username.');
  if (!speeds.length) throw new Error('Pick at least one speed.');
  const params = new URLSearchParams({
    max: String(Math.max(1, Math.min(5000, limit))),
    moves: 'true', clocks: 'false', evals: 'false', opening: 'false', finished: 'true',
  });
  if (rated !== 'all') params.set('rated', rated === 'rated' ? 'true' : 'false');
  if (speeds.length < 4) params.set('perfType', speeds.join(','));
  const url = `https://lichess.org/api/games/user/${encodeURIComponent(username.trim())}?${params}`;
  return lichessQueue.run(async () => {
    const maxAttempts = Math.max(1, options?.retries ?? 6);
    let response: Response | undefined;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (options?.signal?.aborted) throw new Error('Fetch stopped.');
      try {
        response = await fetch(url, { headers: { Accept: 'application/x-chess-pgn' }, signal: options?.signal });
      } catch {
        if (options?.signal?.aborted) throw new Error('Fetch stopped.');
        throw new Error('Could not reach Lichess. Check your connection, or upload a PGN file instead.');
      }
      // Pause and retry on a rate limit (429) or a transient server error (503), so a big download — or a
      // mass run's many fetches — can finish instead of failing. Honour Retry-After when Lichess sends one.
      const transient = response.status === 429 || response.status === 503;
      if (transient && attempt < maxAttempts) {
        const retryAfter = Number(response.headers.get('Retry-After'));
        const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(60_000, retryAfter * 1000)
          : Math.min(30_000, 2000 * 2 ** (attempt - 1));
        // A rate limit is about the whole app, not this one download: hold every later request too.
        if (response.status === 429) lichessQueue.penalise(Math.max(waitMs, 60_000));
        options?.onWait?.(attempt, waitMs);
        await sleep(waitMs);
        continue;
      }
      break;
    }
    if (!response) throw new Error('Could not reach Lichess. Check your connection, or upload a PGN file instead.');
    if (!response.ok) {
      if (response.status === 429) throw new Error('Lichess rate limit reached even after pausing and retrying. Wait a minute, lower the game count, or upload a PGN export from lichess.org.');
      if (response.status === 404) throw new Error('Lichess returned 404 for its game-export endpoint. This is currently a known Lichess-side outage (lichess-org/api#667), not your username. Download games from lichess.org/@/<user>/download and upload the PGN instead.');
      throw new Error(`Lichess could not return games (${response.status}). Check the username and filters.`);
    }
    const text = await readPgnStream(response, options?.onProgress, options?.signal);
    if (!text.trim()) throw new Error('No games matched those Lichess filters.');
    return text;
  });
}

export async function fetchChessComGames(
  username: string,
  year: number,
  month: number,
  rated: 'all' | 'rated' | 'casual',
  speeds: string[],
): Promise<string> {
  const user = username.trim();
  if (!/^[A-Za-z0-9_-]{2,30}$/.test(user)) throw new Error('Enter a valid Chess.com username.');
  if (!Number.isInteger(month) || month < 1 || month > 12) throw new Error('Enter a month from 1 to 12.');
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new Error('Enter a valid year.');
  if (!speeds.length) throw new Error('Pick at least one speed.');

  let archives: string[] = [];
  try {
    const res = await fetch(`https://api.chess.com/pub/player/${encodeURIComponent(user)}/games/archives`);
    if (res.status === 404) throw new Error(`No Chess.com player named "${user}" (or no archived games).`);
    if (!res.ok) throw new Error(`Chess.com archives request failed (${res.status}).`);
    const data = await res.json() as { archives?: string[] };
    archives = data.archives ?? [];
  } catch (error) {
    if (error instanceof Error && /Chess\.com|valid/.test(error.message)) throw error;
    throw new Error('Could not reach Chess.com. Check your connection, or upload a PGN file instead.');
  }

  const mm = String(month).padStart(2, '0');
  const archiveUrl = archives.find((url) => url.endsWith(`/${year}/${mm}`));
  if (!archiveUrl) throw new Error(`No Chess.com games for ${user} in ${year}-${mm}. Pick another month.`);

  let games: { pgn?: string; time_class?: string; rated?: boolean }[] = [];
  try {
    const res = await fetch(archiveUrl);
    if (!res.ok) throw new Error(`Chess.com games request failed (${res.status}).`);
    const data = await res.json() as { games?: typeof games };
    games = data.games ?? [];
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Chess.com games')) throw error;
    throw new Error('Could not reach Chess.com. Check your connection, or upload a PGN file instead.');
  }

  const filtered = games.filter((game) => {
    if (!game.pgn || !game.time_class || !speeds.includes(game.time_class)) return false;
    if (rated === 'rated' && game.rated !== true) return false;
    if (rated === 'casual' && game.rated !== false) return false;
    return true;
  });
  const text = filtered.map((game) => game.pgn as string).join('\n\n');
  if (!text.trim()) {
    throw new Error(`No Chess.com games matched ${year}-${mm} with the selected speeds and rated filter. Chess.com time classes are bullet, blitz, rapid and daily.`);
  }
  return text;
}

export function timeControlTag(control: TimeControl): string {
  const first = `${control.primary.moves === 'G' ? '' : `${control.primary.moves}/`}${Math.round(control.primary.minutes * 60)}+${control.primary.increment}`;
  if (control.primary.moves === 'G') return first;
  return `${first}:${Math.round(control.secondary.minutes * 60)}+${control.secondary.increment}`;
}

export function clockTag(milliseconds: number): string {
  const total = Math.max(0, Math.floor(milliseconds / 1000));
  return `${Math.floor(total / 3600)}:${String(Math.floor(total / 60) % 60).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

export function formatClock(milliseconds: number): string {
  const total = Math.max(0, Math.ceil(milliseconds / 1000));
  if (total < 20) return `${Math.floor(milliseconds / 1000)}.${Math.floor((milliseconds % 1000) / 100)}s`;
  return `${Math.floor(total / 3600) > 0 ? `${Math.floor(total / 3600)}:` : ''}${String(Math.floor(total / 60) % 60).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

export function downloadFile(data: BlobPart, filename: string, type: string): void {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export function toUci(move: { from: Square; to: Square; promotion?: string }): string {
  return `${move.from}${move.to}${move.promotion || ''}`;
}
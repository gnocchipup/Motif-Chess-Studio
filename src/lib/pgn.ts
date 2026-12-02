import { Chess, type Square } from 'chess.js';
import type { ParsedGame, TimeControl } from './types';
import type { SamplePosition } from './motifs';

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

export function parseSinglePgn(raw: string): ParsedGame {
  const [chunk] = splitGames(raw);
  if (!chunk) throw new Error('Paste a PGN first.');
  const chess = new Chess();
  chess.loadPgn(chunk);
  const moves = chess.history({ verbose: true });
  if (!moves.length) throw new Error('This PGN has no moves.');
  const headers = chess.getHeaders();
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
      const headers = chess.getHeaders();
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
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
  onProgress?.(chunks.length, chunks.length);
  if (!games.length) throw new Error('No valid standard-chess games found. Upload a PGN with moves and player headers.');
  return { games, skipped };
}

export function samplePlayerPositions(games: ParsedGame[], targetPlayer: string, count: number): { samples: SamplePosition[]; matchingGames: number; available: number } {
  const target = targetPlayer.trim().toLowerCase();
  if (!target) throw new Error('Enter the player name from the PGN headers.');
  const positions: SamplePosition[] = [];
  let matchingGames = 0;
  for (const game of games) {
    const white = game.headers.White?.trim().toLowerCase() === target;
    const black = game.headers.Black?.trim().toLowerCase() === target;
    if (!white && !black) continue;
    matchingGames += 1;
    const board = new Chess(game.initialFen);
    game.moves.forEach((move, moveIndex) => {
      if ((move.color === 'w' && white) || (move.color === 'b' && black)) {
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
  if (!positions.length) throw new Error(`No positions found for "${targetPlayer}". Match the White or Black PGN header exactly.`);
  for (let index = positions.length - 1; index > 0; index--) {
    const other = Math.floor(Math.random() * (index + 1));
    [positions[index], positions[other]] = [positions[other], positions[index]];
  }
  return { samples: positions.slice(0, Math.max(1, Math.min(count, positions.length))), matchingGames, available: positions.length };
}

export async function fetchLichessGames(username: string, rated: 'all' | 'rated' | 'casual', speeds: string[], limit: number): Promise<string> {
  if (!/^[a-zA-Z0-9_-]{2,30}$/.test(username.trim())) throw new Error('Enter a valid Lichess username.');
  if (!speeds.length) throw new Error('Pick at least one speed.');
  const params = new URLSearchParams({
    max: String(Math.max(1, Math.min(300, limit))),
    moves: 'true', clocks: 'false', evals: 'false', opening: 'false', finished: 'true',
  });
  if (rated !== 'all') params.set('rated', rated === 'rated' ? 'true' : 'false');
  if (speeds.length < 4) params.set('perfType', speeds.join(','));
  let response: Response;
  try { response = await fetch(`https://lichess.org/api/games/user/${encodeURIComponent(username.trim())}?${params}`, {
    headers: { Accept: 'application/x-chess-pgn' },
  }); } catch { throw new Error('Could not reach Lichess. Check your connection, or upload a PGN file instead.'); }
  if (!response.ok) {
    if (response.status === 429) throw new Error('Lichess rate limit reached. Wait a minute and try again.');
    if (response.status === 404) throw new Error('Lichess returned 404 for its game-export endpoint. This is currently a known Lichess-side outage (lichess-org/api#667), not your username. Download games from lichess.org/@/<user>/download and upload the PGN instead.');
    throw new Error(`Lichess could not return games (${response.status}). Check the username and filters.`);
  }
  const text = await response.text();
  if (!text.trim()) throw new Error('No games matched those Lichess filters.');
  return text;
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
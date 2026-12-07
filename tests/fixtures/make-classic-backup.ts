// The browser suites' library: the three classic personalities and their Polyglot book, written as a version-2
// backup, so a suite sees a known, fast v1 library whatever `public/defaults/workspace.json` ships to real users.
// Committed output: `tests/fixtures/classic-backup.json` (loaded by `seedClassic` in `tests/boot.mjs`).
//   node node_modules/tsx/dist/cli.mjs tests/fixtures/make-classic-backup.ts
import { writeFileSync } from 'node:fs';
import { createBook } from '../../src/lib/polyglot';
import { parsePgnCollection, STARTER_PGN } from '../../src/lib/pgn';
import { exportWorkspace, starterBots } from '../../src/lib/storage';
import { DEFAULT_USER } from '../../src/lib/types';

const { games } = await parsePgnCollection(STARTER_PGN);
const book = createBook(games, 'The Classic Collection', 18);
const bots = starterBots(book.id);
writeFileSync('tests/fixtures/classic-backup.json', exportWorkspace(bots, [book], DEFAULT_USER));
console.log(`tests/fixtures/classic-backup.json: ${bots.length} bots + "${book.name}" (${book.entryCount} entries, ${book.positionCount} positions)`);

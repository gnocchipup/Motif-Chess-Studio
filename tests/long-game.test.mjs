import assert from 'node:assert/strict';
import { Chess } from 'chess.js';
import { moveChoices } from '../src/lib/movePad.ts';
import { spokenDecision, spokenMoves } from '../src/lib/spokenMove.ts';
import { listenForMove } from '../src/lib/localSpeech.ts';

import { moveCues, moveLines } from '../src/lib/herald.ts';
import { groupMove } from '../src/lib/speech/pack.ts';
import { existsSync } from 'node:fs';

for (const id of [...Object.keys(moveLines), 'check', 'mate']) {
  assert.ok(existsSync(new URL('../src/assets/herald/' + id + '.mp3', import.meta.url)), id);
}
assert.deepEqual(moveCues('N1b3'), ['knight', 'rank1', 'fileB', 'rank3']);
assert.deepEqual(moveCues('Ncb3'), ['knight', 'fileC', 'fileB', 'rank3']);
assert.deepEqual(moveCues('exd8=N+'), ['movePawn', 'fileE', 'takes', 'fileD', 'rank8', 'promotes', 'knight', 'check']);
assert.deepEqual(moveCues('O-O-O+'), ['longCastle', 'check']);
assert.deepEqual(moveCues('O-O'), ['shortCastle']);
assert.deepEqual(moveCues('e4'), ['movePawn', 'fileE', 'rank4']);
assert.deepEqual(groupMove(moveCues('Qxf7#'), new Set(['queenTakes', 'F7', 'checkmate'])).map(g => g.clip),
  ['queenTakes', 'F7', 'checkmate']);

function enter(fen, ...values) {
  const moves = new Chess(fen).moves({ verbose: true });
  const path = [];
  for (const value of values) {
    const choice = moveChoices(moves, path).choices.find(c => c.value === value);
    assert.ok(choice && !choice.disabled, value + ' unavailable after ' + path.join(' '));
    path.push(value);
    if (choice.move) {
      assert.deepEqual(path, values);
      return choice.move.san;
    }
  }
  return moveChoices(moves, path).choices.filter(c => !c.disabled).map(c => c.value);
}

assert.deepEqual(enter(undefined), ['p', 'n']);
assert.deepEqual(enter(undefined, 'p', 'e'), ['3', '4']);
assert.equal(enter(undefined, 'p', 'e', '4'), 'e4');
const knights = '7k/8/8/N7/8/8/8/N1N4K w - - 0 1';
assert.equal(enter(knights, 'n', 'b', '3', 'a1'), 'Na1b3');
assert.equal(enter(knights, 'n', 'b', '3', 'c1'), 'Ncb3');
assert.equal(enter(knights, 'n', 'b', '3', 'a5'), 'N5b3');
const promote = '1r5k/P1P5/8/8/8/8/8/7K w - - 0 1';
assert.deepEqual(enter(promote, 'p', 'b', '8', 'a7'), ['q','r','b','n']);
assert.equal(enter(promote, 'p', 'b', '8', 'c7', 'n'), 'cxb8=N');
assert.equal(enter('r3k2r/8/8/8/8/8/8/4K3 b kq - 0 1', 'k', 'c', '8'), 'O-O-O');
assert.equal(enter('7k/8/8/3pP3/8/8/8/7K w - d6 0 2', 'p', 'd', '6'), 'exd6');
console.log('Long game move entry passed for legal choices, ambiguity, promotion, castling and en passant.');

function hear(text, fen) {
  return spokenMoves(new Chess(fen).moves({ verbose: true }), text).map(m => m.san).sort();
}
for (const [i, word] of 'Alpha Bravo Charlie Delta Echo Foxtrot Golf Hotel'.split(' ').entries()) {
  const file = 'abcdefgh'[i];
  assert.deepEqual(hear(word + ' four'), [file + '4']);
  assert.deepEqual(hear(file + '4'), [file + '4']);
}
assert.deepEqual(hear('Night to fox trot three.'), ['Nf3']);
assert.deepEqual(hear('Knight F3'), ['Nf3']);
assert.deepEqual(hear('e2 to e4'), ['e4']);
assert.deepEqual(hear('Pawn Echo for'), ['e4']);
assert.deepEqual(hear('Knight Bravo three', knights), ['N5b3', 'Na1b3', 'Ncb3']);
assert.deepEqual(hear('Knight from Alpha one to Bravo three', knights), ['Na1b3']);
assert.deepEqual(hear('Knight 5 to B3', knights), ['N5b3']);
assert.deepEqual(hear('Alpha takes Bravo eight promote to knight', promote), ['axb8=N']);
assert.equal(hear('pawn takes bravo eight', promote).length, 8);
assert.deepEqual(hear('castle king side', 'r3k2r/8/8/8/8/8/8/4K3 b kq - 0 1'), ['O-O']);
for (const text of ['hello', 'play music e4', 'queen echo four', 'pawn takes e4', 'e5', 'e4 d5']) {
  assert.deepEqual(hear(text), []);
}

// Mock the native API without requesting permission or recording audio.
assert.equal(spokenDecision(' Go! '), 'play');
assert.equal(spokenDecision('Confirm.'), 'play');
assert.equal(spokenDecision('BACK'), 'retry');
for (const phrase of ['', 'no', "don't go", 'go back', 'confirm e4', '[unk] go', 'bishop takes f4']) {
  assert.equal(spokenDecision(phrase), null);
}

let status = 'available', starts = 0, aborts = 0, timer, current, result;
class Local {
  get processLocally() { return this.local; }
  set processLocally(value) { this.local = value; }
  static async available(options) { assert.equal(options.processLocally, true); return status; }
  static async install() { throw Error('Unexpected download'); }
  start() { starts++; current = this; this.onstart(); }
  abort() { aborts++; this.onend(); }
}
globalThis.document = new EventTarget();
document.hasFocus = () => true;
globalThis.window = Object.assign(new EventTarget(), {
  isSecureContext: true,
  SpeechRecognition: class Remote { start() { starts++; } },
  setTimeout(fn, ms) { assert.equal(ms, 30000); timer = fn; },
  clearTimeout() { timer = undefined; },
});
async function listen() {
  result = null;
  const cancel = listenForMove(() => {}, value => { result = value; });
  await Promise.resolve();
  return cancel;
}
await listen();
assert.equal(result.kind, 'fallback');
window.SpeechRecognition = Local;
status = 'downloadable';
await listen();
assert.equal(result.kind, 'install');
assert.equal(starts, 0);
status = 'available';
await listen();
assert.equal(current.processLocally, true);
const transcript = { results: [{ isFinal: true, 0: { transcript: 'Echo four' } }] };
current.onresult(transcript);
assert.deepEqual(result, { kind: 'transcript', text: 'Echo four' });
assert.equal(timer, undefined);
await listen();
timer();
assert.match(result.message, /30 seconds/);
current.onresult(transcript);
assert.equal(result.kind, 'error');
const cancel = await listen();
cancel();
current.onresult(transcript);
assert.equal(result, null);
await listen();
window.dispatchEvent(new Event('blur'));
assert.equal(result.kind, 'error');
await listen();
document.hidden = true;
document.dispatchEvent(new Event('visibilitychange'));
assert.equal(result.kind, 'error');
assert.equal(starts, 5);
assert.equal(aborts, starts);
console.log('Offline voice move parsing, privacy checks, timeout and cancellation passed.');

/**
 * Material-only 0x88 search, ported from `gnocchipup/Chess-Analysis-Lite` `engine.js` (same author).
 *
 * It is the *option B* tactical machinery: a fast, dependency-free alpha-beta search whose only
 * evaluation is material. Its job is not to choose the bot's move — it is a gate: "if I play this,
 * what does the material engine say the game looks like N plies later?".
 *
 * The port is deliberately faithful (same move encoding, ordering, killers, null move, 2^19-entry
 * transposition table, captures-only quiescence, check extension, mate from no legal move) with
 * three additions the app needs:
 *
 * 1. **Async checkpoints.** The original `think()` blocks its thread for the whole budget. Here every
 *    ~1024 nodes checks the deadline, `shouldAbort()` and yields to the event loop every 8 ms, so a
 *    gate never freezes React and always aborts cleanly (`Error('Search cancelled.')`).
 * 2. **Per-ply width caps.** The breadth sliders of option B need real reply counts. `widthAtPly`
 *    caps the children actually searched at each interior ply, and `quiescenceWidthAtPly` does the
 *    same for captures. `Infinity` means "no pruning at all", which is what makes "all breadth high"
 *    identical to the unmodified engine.
 * 3. **Determinism.** The original shuffles the root move order with `Math.random()`. Tests pass
 *    `shuffle: false`, so the same position always produces the same verdict.
 *
 * Nothing here reads chess.js: the gate converts FEN in and UCI/SAN out.
 */

/** Material values in centipawns, indexed by piece type (0 = empty, 6 = king). */
export const MATERIAL_VALUE = [0, 100, 320, 330, 500, 900, 0];

/** Scores at or beyond this are mate scores (`MATE - ply`). */
export const MATERIAL_MATE = 100000;

const MAXP = 64;
const KN = [33, 31, 18, 14, -33, -31, -18, -14];
const BD = [17, 15, -17, -15];
const RD = [16, -16, 1, -1];
const KD = [17, 15, -17, -15, 16, -16, 1, -1];
const EP = 1, CASTLE = 2, DOUBLE = 3;
const MASK = new Uint8Array(128).fill(15);
MASK[0] = 13; MASK[4] = 12; MASK[7] = 14;
MASK[112] = 7; MASK[116] = 3; MASK[119] = 11;

const TTBITS = 19;
const TTM = (1 << TTBITS) - 1;

/**
 * Zobrist tables. The seed is part of the original engine, so the tables (and therefore the table
 * collisions) are identical to it — the gate's verdicts stay comparable with the reference engine.
 */
let zobristSeed = 0x9E3779B9;
const nextRandom = () => {
  zobristSeed ^= zobristSeed << 13;
  zobristSeed ^= zobristSeed >>> 17;
  zobristSeed ^= zobristSeed << 5;
  return zobristSeed | 0;
};
const makeTable = (length: number) => Int32Array.from({ length }, nextRandom);
const ZL = makeTable(13 * 128), ZH = makeTable(13 * 128);
const CL = makeTable(16), CH = makeTable(16);
const EL = makeTable(8), EH = makeTable(8);
const SL = nextRandom(), SH = nextRandom();

export type MaterialSearchOptions = {
  /** Plies searched from the position on the board (a depth-4 search sees 4 plies). */
  maxDepth: number;
  /** Wall-clock deadline in `Date.now()` milliseconds. */
  deadline: number;
  /** Children kept at an interior ply. `Infinity` searches every generated move. */
  widthAtPly?: (ply: number) => number;
  /** Captures kept in quiescence at a ply. `Infinity` keeps every capture. */
  quiescenceWidthAtPly?: (ply: number) => number;
  /** Throws `Error('Search cancelled.')` when the caller has moved on. */
  shouldAbort?: () => boolean;
  /**
   * Called from the node checkpoint while the search is alive. A tournament runner's stall watchdog
   * re-arms on it: option B searches to the configured ply, so on a slow clock one move can legitimately
   * run for most of a minute, and from the outside a healthy search and a hung game look identical.
   */
  onActivity?: () => void;
  /** Root-order shuffle for tree variety. Off gives byte-identical repeat searches. */
  shuffle?: boolean;
  rng?: () => number;
};

export type MaterialScore = {
  /** Score from the point of view of the side to move at the searched position, in centipawns. */
  score: number;
  /** Deepest fully completed pass. */
  depth: number;
  nodes: number;
  /** Principal variation as packed move words. */
  pv: number[];
};

export type MaterialRootMove = { word: number; uci: string; san: string };

export class MaterialEngine {
  private readonly b = new Int8Array(128);
  private kingSq: [number, number] = [4, 116];
  private readonly moves = Array.from({ length: MAXP + 2 }, () => new Int32Array(256));
  private readonly scores = Array.from({ length: MAXP + 2 }, () => new Int32Array(256));
  private readonly uCap = new Int8Array(2048);
  private readonly uCastle = new Uint8Array(2048);
  private readonly uEp = new Int16Array(2048);
  private readonly uMat = new Int32Array(2048);
  private readonly uHL = new Int32Array(2048);
  private readonly uHH = new Int32Array(2048);
  private readonly uN0 = new Int32Array(2048);
  private readonly uN1 = new Int32Array(2048);
  private readonly killers = Array.from({ length: MAXP + 2 }, () => new Int32Array(2));
  private npm: [number, number] = [0, 0];
  private sp = 0;
  /** Material balance in centipawns, positive = White. */
  private mat = 0;
  private side = 1;
  private castle = 0;
  private ep = -1;
  private hl = 0;
  private hh = 0;
  private tk: Int32Array | null = null;
  private tm: Int32Array | null = null;
  private ts: Int32Array | null = null;
  private td: Int8Array | null = null;
  private tf: Uint8Array | null = null;
  private stopAt = 0;
  private stopped = false;
  private lastYield = 0;
  private widthAtPly: (ply: number) => number = () => Infinity;
  private quiescenceWidthAtPly: (ply: number) => number = () => Infinity;
  private shouldAbort: (() => boolean) | undefined;
  private onActivity: (() => void) | undefined;
  /** Nodes visited by the current `think` call. */
  nodes = 0;

  constructor(fen?: string) {
    this.setFen(fen || 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
  }

  /** Side to move: 1 = White, -1 = Black (the engine's own convention). */
  get turn(): number {
    return this.side;
  }

  /** Static material parity in pawns, positive = White. */
  materialPawns(): number {
    return this.mat / 100;
  }

  setFen(fen: string): void {
    const [position = '', state = 'w', castling = '-', enPassant = '-'] = fen.trim().split(/\s+/);
    this.b.fill(0);
    this.mat = 0;
    this.npm = [0, 0];
    this.sp = 0;
    let rank = 7, file = 0;
    for (const character of position) {
      if (character === '/') { rank -= 1; file = 0; continue; }
      if (character >= '1' && character <= '8') { file += Number(character); continue; }
      const type = 'pnbrqk'.indexOf(character.toLowerCase()) + 1;
      if (type <= 0) continue;
      const color = character === character.toLowerCase() ? -1 : 1;
      const square = rank * 16 + file++;
      this.b[square] = type * color;
      this.mat += color * MATERIAL_VALUE[type];
      if (type > 1 && type < 6) this.npm[color === 1 ? 0 : 1] += MATERIAL_VALUE[type];
      if (type === 6) this.kingSq[color === 1 ? 0 : 1] = square;
    }
    this.side = state === 'b' ? -1 : 1;
    this.castle = (castling.includes('K') ? 1 : 0) | (castling.includes('Q') ? 2 : 0)
      | (castling.includes('k') ? 4 : 0) | (castling.includes('q') ? 8 : 0);
    this.ep = enPassant && enPassant !== '-'
      ? (Number(enPassant[1]) - 1) * 16 + enPassant.charCodeAt(0) - 97
      : -1;
    this.hash();
  }

  /** Is `square` attacked by side `by` (1 = White, -1 = Black)? */
  private attacked(square: number, by: number): boolean {
    const b = this.b;
    let s = square - 15 * by;
    if (!(s & 0x88) && b[s] === by) return true;
    s = square - 17 * by;
    if (!(s & 0x88) && b[s] === by) return true;
    for (let i = 0; i < 8; i++) {
      s = square + KN[i];
      if (!(s & 0x88) && b[s] === 2 * by) return true;
      s = square + KD[i];
      if (!(s & 0x88) && b[s] === 6 * by) return true;
    }
    for (let i = 0; i < 4; i++) {
      for (s = square + BD[i]; !(s & 0x88); s += BD[i]) {
        const p = b[s];
        if (p) { if (p === 3 * by || p === 5 * by) return true; break; }
      }
      for (s = square + RD[i]; !(s & 0x88); s += RD[i]) {
        const p = b[s];
        if (p) { if (p === 4 * by || p === 5 * by) return true; break; }
      }
    }
    return false;
  }

  private gen(ply: number, capturesOnly: boolean): number {
    const b = this.b, side = this.side;
    const mv = this.moves[ply], sc = this.scores[ply];
    let n = 0;
    const add = (from: number, to: number, promo: number, flag: number) => {
      const capture = Math.abs(b[to]);
      mv[n] = from | (to << 7) | (promo << 14) | (flag << 17);
      sc[n++] = (capture ? 10 * MATERIAL_VALUE[capture] - MATERIAL_VALUE[Math.abs(b[from])] / 10 : 0)
        + (promo ? MATERIAL_VALUE[promo] : 0) + (flag === EP ? 1000 : 0);
    };
    for (let from = 0; from < 128; from++) {
      if (from & 0x88) { from += 7; continue; }
      const piece = b[from];
      if (piece * side <= 0) continue;
      const type = piece * side;
      if (type === 1) {
        const direction = 16 * side, promoRank = side === 1 ? 6 : 1, startRank = side === 1 ? 1 : 6;
        const rank = from >> 4, to = from + direction;
        if (b[to] === 0) {
          if (rank === promoRank) {
            add(from, to, 5, 0);
            if (!capturesOnly) { add(from, to, 4, 0); add(from, to, 3, 0); add(from, to, 2, 0); }
          } else if (!capturesOnly) {
            add(from, to, 0, 0);
            if (rank === startRank && b[to + direction] === 0) add(from, to + direction, 0, DOUBLE);
          }
        }
        for (const offset of [direction + 1, direction - 1]) {
          const target = from + offset;
          if (target & 0x88) continue;
          if (b[target] * side < 0) {
            if (rank === promoRank) { add(from, target, 5, 0); add(from, target, 4, 0); add(from, target, 3, 0); add(from, target, 2, 0); }
            else add(from, target, 0, 0);
          } else if (target === this.ep) add(from, target, 0, EP);
        }
      } else if (type === 2 || type === 6) {
        const directions = type === 2 ? KN : KD;
        for (let i = 0; i < 8; i++) {
          const to = from + directions[i];
          if (to & 0x88) continue;
          const target = b[to] * side;
          if (target > 0) continue;
          if (target < 0 || !capturesOnly) add(from, to, 0, 0);
        }
        if (type === 6 && !capturesOnly) {
          const home = side === 1 ? 0 : 112, opponent = -side;
          if (from === home + 4 && !this.attacked(from, opponent)) {
            if ((this.castle & (side === 1 ? 1 : 4)) && !b[home + 5] && !b[home + 6]
              && !this.attacked(home + 5, opponent) && !this.attacked(home + 6, opponent)) add(from, home + 6, 0, CASTLE);
            if ((this.castle & (side === 1 ? 2 : 8)) && !b[home + 3] && !b[home + 2] && !b[home + 1]
              && !this.attacked(home + 3, opponent) && !this.attacked(home + 2, opponent)) add(from, home + 2, 0, CASTLE);
          }
        }
      } else {
        const count = type === 3 || type === 4 ? 4 : 8;
        for (let i = 0; i < count; i++) {
          const direction = type === 3 ? BD[i] : type === 4 ? RD[i] : KD[i];
          for (let to = from + direction; !(to & 0x88); to += direction) {
            const target = b[to] * side;
            if (target > 0) break;
            if (target < 0) { add(from, to, 0, 0); break; }
            if (!capturesOnly) add(from, to, 0, 0);
          }
        }
      }
    }
    return n;
  }

  /** Apply a move. Returns false (and leaves the board unchanged) when it leaves the king in check. */
  private make(move: number): boolean {
    const b = this.b, side = this.side;
    const from = move & 127, to = (move >> 7) & 127, promo = (move >> 14) & 7, flag = (move >> 17) & 7;
    const piece = b[from], slot = this.sp++, mover = side === 1 ? 0 : 1;
    this.uCastle[slot] = this.castle; this.uEp[slot] = this.ep; this.uMat[slot] = this.mat;
    this.uHL[slot] = this.hl; this.uHH[slot] = this.hh; this.uN0[slot] = this.npm[0]; this.uN1[slot] = this.npm[1];
    this.hl ^= CL[this.castle]; this.hh ^= CH[this.castle];
    if (this.ep >= 0) { this.hl ^= EL[this.ep & 7]; this.hh ^= EH[this.ep & 7]; }
    let captured = b[to];
    if (flag === EP) {
      captured = b[to - 16 * side];
      b[to - 16 * side] = 0;
      this.x(captured, to - 16 * side);
    } else if (captured) this.x(captured, to);
    this.uCap[slot] = captured;
    if (captured) {
      this.mat += side * MATERIAL_VALUE[Math.abs(captured)];
      if (Math.abs(captured) > 1) this.npm[1 - mover] -= MATERIAL_VALUE[Math.abs(captured)];
    }
    this.x(piece, from);
    if (promo) {
      b[to] = promo * side;
      this.mat += side * (MATERIAL_VALUE[promo] - 100);
      this.npm[mover] += MATERIAL_VALUE[promo];
      this.x(promo * side, to);
    } else { b[to] = piece; this.x(piece, to); }
    b[from] = 0;
    this.ep = flag === DOUBLE ? (from + to) >> 1 : -1;
    if (flag === CASTLE) {
      const rookFrom = to > from ? to + 1 : to - 2, rookTo = to > from ? to - 1 : to + 1;
      b[rookTo] = b[rookFrom]; b[rookFrom] = 0;
      this.x(4 * side, rookFrom); this.x(4 * side, rookTo);
    }
    if (piece === 6 * side) this.kingSq[mover] = to;
    this.castle &= MASK[from] & MASK[to];
    this.hl ^= CL[this.castle] ^ SL; this.hh ^= CH[this.castle] ^ SH;
    if (this.ep >= 0) { this.hl ^= EL[this.ep & 7]; this.hh ^= EH[this.ep & 7]; }
    this.side = -side;
    if (this.attacked(this.kingSq[side === 1 ? 0 : 1], -side)) { this.unmake(move); return false; }
    return true;
  }

  private unmake(move: number): void {
    const b = this.b;
    const from = move & 127, to = (move >> 7) & 127, promo = (move >> 14) & 7, flag = (move >> 17) & 7;
    const side = this.side = -this.side, slot = --this.sp, captured = this.uCap[slot];
    b[from] = promo ? side : b[to];
    if (flag === EP) { b[to] = 0; b[to - 16 * side] = captured; } else b[to] = captured;
    if (flag === CASTLE) {
      if (to > from) { b[to + 1] = b[to - 1]; b[to - 1] = 0; }
      else { b[to - 2] = b[to + 1]; b[to + 1] = 0; }
    }
    if (b[from] === 6 * side) this.kingSq[side === 1 ? 0 : 1] = from;
    this.castle = this.uCastle[slot]; this.ep = this.uEp[slot]; this.mat = this.uMat[slot];
    this.hl = this.uHL[slot]; this.hh = this.uHH[slot];
    this.npm[0] = this.uN0[slot]; this.npm[1] = this.uN1[slot];
  }

  private x(piece: number, square: number): void {
    this.hl ^= ZL[(piece + 6) * 128 + square];
    this.hh ^= ZH[(piece + 6) * 128 + square];
  }

  private hash(): void {
    let low = 0, high = 0;
    for (let square = 0; square < 128; square++) {
      if (square & 0x88) { square += 7; continue; }
      const piece = this.b[square];
      if (!piece) continue;
      low ^= ZL[(piece + 6) * 128 + square];
      high ^= ZH[(piece + 6) * 128 + square];
    }
    low ^= CL[this.castle]; high ^= CH[this.castle];
    if (this.ep >= 0) { low ^= EL[this.ep & 7]; high ^= EH[this.ep & 7]; }
    if (this.side === -1) { low ^= SL; high ^= SH; }
    this.hl = low; this.hh = high;
  }

  private makeNull(): void {
    const slot = this.sp++;
    this.uEp[slot] = this.ep; this.uHL[slot] = this.hl; this.uHH[slot] = this.hh;
    if (this.ep >= 0) { this.hl ^= EL[this.ep & 7]; this.hh ^= EH[this.ep & 7]; }
    this.ep = -1; this.side = -this.side; this.hl ^= SL; this.hh ^= SH;
  }

  private unmakeNull(): void {
    const slot = --this.sp;
    this.side = -this.side; this.ep = this.uEp[slot]; this.hl = this.uHL[slot]; this.hh = this.uHH[slot];
  }

  private legal(move: number): boolean {
    if (this.make(move)) { this.unmake(move); return true; }
    return false;
  }

  /** SAN for a move in the current position (used for notes and tests only). */
  san(move: number): string {
    const b = this.b;
    const from = move & 127, to = (move >> 7) & 127, promo = (move >> 14) & 7, flag = (move >> 17) & 7;
    const type = Math.abs(b[from]);
    let text: string;
    if (flag === CASTLE) text = to > from ? 'O-O' : 'O-O-O';
    else {
      const capture = b[to] || flag === EP, file = 'abcdefgh'[from & 7];
      if (type === 1) text = (capture ? `${file}x` : '') + MaterialEngine.square(to) + (promo ? `=${'NBRQ'[promo - 2]}` : '');
      else {
        let ambiguous = false, sameFile = false, sameRank = false;
        const n = this.gen(MAXP + 1, false);
        for (let i = 0; i < n; i++) {
          const other = this.moves[MAXP + 1][i], otherFrom = other & 127;
          if (other !== move && ((other >> 7) & 127) === to && Math.abs(b[otherFrom]) === type && this.legal(other)) {
            ambiguous = true;
            if ((otherFrom & 7) === (from & 7)) sameFile = true;
            if ((otherFrom >> 4) === (from >> 4)) sameRank = true;
          }
        }
        text = 'NBRQK'[type - 2]
          + (ambiguous ? (!sameFile ? file : !sameRank ? String((from >> 4) + 1) : MaterialEngine.square(from)) : '')
          + (capture ? 'x' : '') + MaterialEngine.square(to);
      }
    }
    if (this.make(move)) {
      const inCheck = this.attacked(this.kingSq[this.side === 1 ? 0 : 1], -this.side);
      let anyLegal = false;
      const n = this.gen(MAXP + 1, false);
      for (let i = 0; i < n && !anyLegal; i++) anyLegal = this.legal(this.moves[MAXP + 1][i]);
      this.unmake(move);
      if (inCheck) text += anyLegal ? '+' : '#';
    }
    return text;
  }

  private pick(ply: number, index: number, count: number): number {
    const mv = this.moves[ply], sc = this.scores[ply];
    let best = index;
    for (let j = index + 1; j < count; j++) if (sc[j] > sc[best]) best = j;
    if (best !== index) {
      let swap = mv[index]; mv[index] = mv[best]; mv[best] = swap;
      swap = sc[index]; sc[index] = sc[best]; sc[best] = swap;
    }
    return mv[index];
  }

  /**
   * Apply option B's breadth cap: order the generated children by the engine's own score and keep
   * only the first `width`. `Infinity` (breadth 100) leaves the list untouched, which is the
   * "identical to the unmodified material engine" setting.
   */
  private capWidth(ply: number, count: number, width: number): number {
    if (!Number.isFinite(width) || width >= count) return count;
    const keep = Math.max(1, Math.min(count, Math.round(width)));
    // `pick` is a selection-sort step, so after `keep` passes the best `keep` children lead the list.
    for (let i = 0; i < keep; i++) this.pick(ply, i, count);
    return keep;
  }

  /** Every legal move in the current position, with SAN and UCI. */
  rootMoves(): MaterialRootMove[] {
    const count = this.gen(0, false);
    const out: MaterialRootMove[] = [];
    for (let i = 0; i < count; i++) {
      const word = this.moves[0][i];
      if (!this.legal(word)) continue;
      out.push({ word, uci: MaterialEngine.uci(word), san: this.san(word) });
    }
    return out;
  }

  /** Node visit: count, deadline, cancellation, and the periodic event-loop yield. */
  private visit(): void | Promise<void> {
    this.nodes += 1;
    if ((this.nodes & 1023) !== 0) return;
    this.onActivity?.();
    const now = Date.now();
    if (this.shouldAbort?.()) throw new Error('Search cancelled.');
    if (now > this.stopAt) { this.stopped = true; return; }
    if (now - this.lastYield < 8) return;
    return new Promise<void>((resolve) => setTimeout(resolve, 0)).then(() => {
      this.lastYield = Date.now();
      if (this.shouldAbort?.()) throw new Error('Search cancelled.');
      if (this.lastYield > this.stopAt) this.stopped = true;
    });
  }

  private async quiesce(alpha: number, beta: number, ply: number): Promise<number> {
    const pause = this.visit();
    if (pause) await pause;
    if (this.stopped) return 0;
    const stand = this.side * this.mat;
    if (stand >= beta) return beta;
    if (stand > alpha) alpha = stand;
    if (ply >= MAXP) return stand;
    const generated = this.gen(ply, true);
    const count = this.capWidth(ply, generated, this.quiescenceWidthAtPly(ply));
    for (let i = 0; i < count; i++) {
      const move = this.pick(ply, i, count);
      if (!this.make(move)) continue;
      const score = -(await this.quiesce(-beta, -alpha, ply + 1));
      this.unmake(move);
      if (this.stopped) return 0;
      if (score >= beta) return beta;
      if (score > alpha) alpha = score;
    }
    return alpha;
  }

  private async search(depth: number, alpha: number, beta: number, ply: number): Promise<number> {
    if (depth <= 0) return this.quiesce(alpha, beta, ply);
    const pause = this.visit();
    if (pause) await pause;
    if (this.stopped) return 0;
    const tk = this.tk, tm = this.tm, ts = this.ts, td = this.td, tf = this.tf;
    if (!tk || !tm || !ts || !td || !tf) throw new Error('Material engine table is not allocated.');
    const index = this.side === 1 ? 0 : 1;
    const slot = this.hl & TTM, hit = tk[slot] === this.hh, storedDepth = depth;
    if (hit && td[slot] >= depth) {
      let score = ts[slot];
      if (score > MATERIAL_MATE - 200) score -= ply; else if (score < -MATERIAL_MATE + 200) score += ply;
      const flag = tf[slot];
      if (flag === 1 || (flag === 2 && score >= beta) || (flag === 3 && score <= alpha)) return score;
    }
    const ttMove = hit ? tm[slot] : 0;
    const inCheck = this.attacked(this.kingSq[index], -this.side);
    if (inCheck && ply < MAXP - 2) depth += 1;
    if (!inCheck && depth >= 3 && this.side * this.mat >= beta && this.npm[index] > 0
      && beta < MATERIAL_MATE - 200 && ply < MAXP - 2) {
      this.makeNull();
      const score = -(await this.search(depth - 3 - (depth >= 6 ? 1 : 0), -beta, -beta + 1, ply + 1));
      this.unmakeNull();
      if (this.stopped) return 0;
      if (score >= beta) return beta;
    }
    const generated = this.gen(ply, false);
    const mv = this.moves[ply], sc = this.scores[ply], killers = this.killers[ply];
    for (let i = 0; i < generated; i++) {
      const move = mv[i];
      if (move === ttMove) sc[i] += 1e6;
      else if (sc[i] === 0) { if (move === killers[0]) sc[i] = 5000; else if (move === killers[1]) sc[i] = 4000; }
    }
    const count = this.capWidth(ply, generated, this.widthAtPly(ply));
    let legal = 0, best = 0, flag = 3;
    const play = async (from: number, to: number, limit: number): Promise<boolean> => {
      for (let i = from; i < to; i++) {
        const move = this.pick(ply, i, limit);
        if (!this.make(move)) continue;
        legal += 1;
        const score = -(await this.search(depth - 1, -beta, -alpha, ply + 1));
        this.unmake(move);
        if (this.stopped) return true;
        if (score >= beta) {
          if (!this.b[(move >> 7) & 127] && !((move >> 14) & 7) && ((move >> 17) & 7) !== EP && killers[0] !== move) {
            killers[1] = killers[0]; killers[0] = move;
          }
          this.store(slot, storedDepth, beta, 2, move, ply);
          return true;
        }
        if (score > alpha) { alpha = score; best = move; flag = 1; }
      }
      return false;
    };
    const cut = await play(0, count, count);
    if (this.stopped) return 0;
    // A fail-high must return `beta` (a lower bound) — returning `alpha` here is what once turned
    // every null-window cutoff into a phantom "I am getting mated" score.
    if (cut) return beta;
    // A breadth cap can hide every legal move in a pin-heavy position; retrying the full list is what
    // keeps the engine from reporting a phantom mate (a false mate would gate a playable move out).
    if (legal === 0 && count < generated) {
      const retried = await play(count, generated, generated);
      if (this.stopped) return 0;
      if (retried) return beta;
    }
    if (!legal) return inCheck ? -MATERIAL_MATE + ply : 0;
    this.store(slot, storedDepth, alpha, flag, best, ply);
    return alpha;
  }

  private store(index: number, depth: number, score: number, flag: number, move: number, ply: number): void {
    const tk = this.tk, tm = this.tm, ts = this.ts, td = this.td, tf = this.tf;
    if (!tk || !tm || !ts || !td || !tf) return;
    let adjusted = score;
    if (adjusted > MATERIAL_MATE - 200) adjusted += ply;
    else if (adjusted < -MATERIAL_MATE + 200) adjusted -= ply;
    tk[index] = this.hh; td[index] = depth; ts[index] = adjusted; tf[index] = flag; tm[index] = move;
  }

  /** Follow the transposition table for the principal variation (words, longest first). */
  private pv(move: number, maxLength: number): number[] {
    const out = [move];
    const made: number[] = [];
    const seen = new Set<number>();
    if (!this.make(move)) return out;
    made.push(move);
    const tk = this.tk, tm = this.tm;
    if (!tk || !tm) { this.unmake(move); return out; }
    while (out.length < maxLength + 6) {
      const index = this.hl & TTM;
      if (tk[index] !== this.hh || !tm[index] || seen.has(this.hl)) break;
      seen.add(this.hl);
      const next = tm[index];
      const count = this.gen(MAXP + 1, false);
      let legal = false;
      for (let i = 0; i < count; i++) if (this.moves[MAXP + 1][i] === next) { legal = true; break; }
      if (!legal || !this.make(next)) break;
      made.push(next);
      out.push(next);
    }
    for (let i = made.length - 1; i >= 0; i--) this.unmake(made[i]);
    return out;
  }

  /**
   * Iterative-deepening search. `score` is from the side to move at the position on the board; a
   * stopped search returns the deepest **completed** pass, never a half-searched one.
   */
  async think(options: MaterialSearchOptions): Promise<MaterialScore | null> {
    if (!this.tk) {
      const size = 1 << TTBITS;
      this.tk = new Int32Array(size); this.tm = new Int32Array(size); this.ts = new Int32Array(size);
      this.td = new Int8Array(size); this.tf = new Uint8Array(size);
    }
    const started = Date.now();
    this.stopAt = options.deadline;
    this.stopped = false;
    this.nodes = 0;
    this.lastYield = started;
    this.widthAtPly = options.widthAtPly ?? (() => Infinity);
    this.quiescenceWidthAtPly = options.quiescenceWidthAtPly ?? (() => Infinity);
    this.shouldAbort = options.shouldAbort;
    this.onActivity = options.onActivity;
    for (const killers of this.killers) killers.fill(0);
    const count = this.gen(0, false);
    const root: { move: number; score: number }[] = [];
    for (let i = 0; i < count; i++) {
      const move = this.moves[0][i];
      if (!this.legal(move)) continue;
      root.push({ move, score: 0 });
    }
    if (!root.length) return null;
    if (options.shuffle !== false) {
      const rng = options.rng ?? Math.random;
      for (let i = root.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [root[i], root[j]] = [root[j], root[i]];
      }
    }
    let best: MaterialScore | null = null;
    const maxDepth = Math.max(1, Math.round(options.maxDepth));
    for (let depth = 1; depth <= maxDepth; depth++) {
      let alpha = -MATERIAL_MATE - 1, bestIndex = -1;
      for (let i = 0; i < root.length; i++) {
        if (!this.make(root[i].move)) continue;
        const score = -(await this.search(depth - 1, -MATERIAL_MATE - 1, -alpha, 1));
        this.unmake(root[i].move);
        if (this.stopped) break;
        root[i].score = score;
        if (score > alpha) { alpha = score; bestIndex = i; }
      }
      if (this.stopped || bestIndex < 0) break;
      [root[0], root[bestIndex]] = [root[bestIndex], root[0]];
      const mateFound = root[0].score > MATERIAL_MATE - 100;
      best = { score: root[0].score, depth, nodes: this.nodes, pv: this.pv(root[0].move, depth) };
      // Order the remaining roots by their score, so the next pass finds cutoffs sooner.
      const rest = root.slice(1).sort((a, b) => b.score - a.score);
      root.length = 1;
      root.push(...rest);
      if (mateFound) break;
    }
    return best;
  }

  /**
   * Score one root move from the parent's point of view: make it, search the resulting position, and
   * negate. This is what lets the gate compare every candidate at an *exact* score (each call searches
   * root[0] with a full window), not at the null-window bounds a MultiPV pass returns.
   */
  async scoreRoot(move: number, options: MaterialSearchOptions): Promise<MaterialScore | null> {
    if (!this.make(move)) return null;
    try {
      const result = await this.think(options);
      if (!result) return null;
      return { ...result, score: -result.score, pv: [move, ...result.pv] };
    } finally {
      this.unmake(move);
    }
  }

  /** Play a UCI move if it is legal. Used by tests. */
  play(uci: string): boolean {
    for (const move of this.rootMoves()) {
      if (move.uci === uci && this.make(move.word)) return true;
    }
    return false;
  }

  static square(square: number): string {
    return String.fromCharCode(97 + (square & 7)) + ((square >> 4) + 1);
  }

  static uci(move: number): string {
    const promo = ['', '', 'n', 'b', 'r', 'q', '', ''][(move >> 14) & 7] ?? '';
    return MaterialEngine.square(move & 127) + MaterialEngine.square((move >> 7) & 127) + promo;
  }
}







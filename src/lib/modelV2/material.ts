/**
 * Material-parity gating: *where in a variation* a move gives material away.
 *
 * The realism gate already decides by win% cost, and win% cannot tell two very different errors apart: a
 * move that drops a pawn to a two-move fork, and a move whose material bill only comes due eight plies later.
 * A human sees the first and rarely the second, so the gate's chance of blocking a bad move is banded by the
 * depth at which its material deficit first shows.
 *
 * Units: parity is **mover-POV centipawns** (100 = a pawn), `winLoss` is win% points on the same Lichess curve
 * the gate uses. The profile is read from the engine's own PV, so nothing here searches.
 *
 * A capture by the opponent *before* our move is a **debt**, not a baseline: the root parity already excludes the
 * piece they just took, so a line that never wins it back reads as level and is not an error. `applyMaterialDebt`
 * re-measures every line from the pre-capture parity whenever the engine's best line proves the debt is
 * recoverable — that is what keeps "the opponent took a bishop and we shuffled" visible to the gate.
 */
import { Chess } from 'chess.js';
import { winPercentOf } from './calibration';
import type { Color } from './types';

/** Capture points of the variation: the `Material error floor` bands, shallowest first. */
export const MATERIAL_BANDS = [4, 8, 12] as const;
export type MaterialBand = (typeof MATERIAL_BANDS)[number];

/** How far into the variation material is followed. Ply 12 is the deepest band. */
export const MATERIAL_HORIZON: MaterialBand = 12;

/**
 * What counts as **winning material**: a full pawn (100 cp), held to the end of the line. It is the mirror of the
 * deficit rule — a gain that is given back is not a win — and it is the trigger for the win-conversion tier below.
 */
export const WIN_THRESHOLD = 100;

/**
 * Shallowest line in which a **gain** is proven: our move, the opponent's reply, and the material still ours.
 *
 * A one-ply line that captures something is not evidence of a win, and treating it as one is how a game-losing move
 * got *forced*. Reported 2026-12-06 (`33...Rxb2`, `mbot_oh_no_my_queen`): the off-list pricing call answered with the
 * single move `b3b2`, so the walk read `gain 100 · gainPly 1 · deficit 0 · short false` — a pawn "won" at ply 1 — and
 * the win-sight tier played it outright (`converted +1.00 @p1`) while the rook on d8 fell to `Bxd8` next move. The
 * inspector, whose pass is long, read the same move as −4.00 at the ≤4 band and gated it 100 %.
 *
 * The **deficit** side keeps the older, shallower rule (`short` is `< 2` plies): under a capture debt a recapture at
 * ply 1 is a genuine verdict (`…Bxc3`, `bxc3`), and a deficit cannot be *forced* onto the board, so the asymmetry is
 * deliberate — unproven losses are conservatively errors, unproven gains are conservatively not wins.
 */
export const MIN_READ_PLIES = 3;

/** Centipawn values per piece — the same scale `features.ts` uses for the move-type features. */
const PIECE_CP: Record<string, number> = { p: 100, n: 300, b: 300, r: 500, q: 900, k: 0 };

/**
 * Centipawn value of the piece a move captured (`chess.js` `Move.captured`), 0 when it captured nothing.
 *
 * This is the **debt** of the opponent's last move: material that is already gone from the root position, and
 * therefore invisible to a deficit measured from that root. A promotion is not a capture, so it records only
 * what it took, never the new piece's value.
 */
export function captureValue(piece?: string | null): number {
  if (!piece) return 0;
  return PIECE_CP[piece.toLowerCase()] ?? 0;
}

/**
 * The material gate's settings, in the gate's own units: `floor` in win% points (0 disables the whole thing),
 * `gate` as a 0..1 chance of blocking a material error per band.
 */
export type MaterialGateConfig = {
  /**
   * How much a material error must be worth before it is checked, in win% points — the same units as the blunder
   * floor, so the two thresholds sit side by side. A move clears it when **either** its own win% loss beats it
   * (the engine's judgement) **or** the material it gives up over the best line's material is worth more than it
   * (the material's own worth, see `materialError`). 0 = off.
   */
  floor: number;
  /** Chance the error is blocked, keyed by the band where the deficit first appears. */
  gate: Record<MaterialBand, number>;
};

export type MaterialBandPoint = { ply: number; parity: number };

export type MaterialProfile = {
  /** Material parity at the root (before the candidate move), mover POV, centipawns. */
  root: number;
  /** Parity after every ply of the variation that was walked, up to `MATERIAL_HORIZON`. */
  at: MaterialBandPoint[];
  /** Number of plies actually walked (the PV can be shorter than the horizon). */
  endPly: number;
  /**
   * Parity at the end of the variation — the *real* outcome, which is why a mid-line dip that is given
   * back before the end is not an error at all.
   */
  end: number;
  /**
   * Material the opponent's last move took from the mover, when this line's deficit is measured against the
   * parity *before* that capture (see `applyMaterialDebt`): 0 when the last move was not a capture, or when even
   * the engine's best line does not win the material back.
   */
  debt: number;
  /** The parity `deficit` is measured against: `root` normally, `root + debt` after a recovered capture. */
  base: number;
  /** `max(0, base − end)`: how much material the variation ends down by. */
  deficit: number;
  /** Earliest band at which the deficit appears; null when the variation is not worse than its base. */
  band: MaterialBand | null;
  /** Win% the final deficit costs (0 when nothing is lost). */
  winLoss: number;
  /** `max(0, end − base)`: how much material the variation ends *up* by — the mirror of `deficit`. */
  gain: number;
  /**
   * First ply at which the mover is a pawn (`WIN_THRESHOLD`) or more up on `base`; null when the line never gets
   * there. This is the depth at which a win *shows*, which is what the win-conversion bands read. Only set when the
   * line answered back (`MIN_READ_PLIES`): a gain read off a one-move stub is unproven, never a win.
   */
  gainPly: number | null;
  /**
   * True when the variation is too short to read: it stopped before the opponent replied and **no material event
   * happened at all** — no deficit against the base, no gain. That is *unknown*, not a clean bill of health, and
   * the difference matters, because the gate's silence on an unreadable line is indistinguishable from a verdict
   * (reported 2026-12-06: `31.Nc6` hung a knight, read `MATERIAL GATED` in the inspector, and was played in the
   * game — a stub PV from the ~200 ms pricing call read as `deficit 0`). The v2 pipeline re-prices such a line
   * before the gate runs (`AnalyzeSettings.minPv`); the inspector names it when it still happens.
   *
   * One ply that *does* show an event is readable: under a capture debt, a move that fails to restore parity is a
   * genuine ply-1 deficit, and a capture on ply 1 is a genuine gain.
   */
  short: boolean;
};


/** Material parity of a FEN, White minus Black, in centipawns. */
export function parityOfFen(fen: string): number {
  let parity = 0;
  const rows = fen.split(' ')[0].split('/');
  for (const row of rows) {
    for (const symbol of row) {
      if (symbol >= '1' && symbol <= '8') continue;
      const value = PIECE_CP[symbol.toLowerCase()] ?? 0;
      parity += symbol === symbol.toUpperCase() ? value : -value;
    }
  }
  return parity;
}

/** The band a deficit at `ply` belongs to: the first capture point at or beyond it. */
export function bandFor(ply: number): MaterialBand {
  for (const band of MATERIAL_BANDS) if (ply <= band) return band;
  return MATERIAL_HORIZON;
}

/** Mover-POV win% the material deficit costs from an even position — reported for context, never the trigger. */
export function materialWinLoss(deficitCp: number): number {
  if (deficitCp <= 0) return 0;
  return Math.max(0, winPercentOf(0) - winPercentOf(-deficitCp));
}

/**
 * Derived fields of a profile, measured against `base` — the parity a deficit is compared with. `debt` is the
 * part of `base` that the opponent's last capture contributed, and is only non-zero after `applyMaterialDebt`.
 */
function measure(root: number, at: MaterialBandPoint[], base: number, debt: number): MaterialProfile {
  const end = at[at.length - 1].parity;
  const firstBelow = at.find((point) => point.parity < base)?.ply ?? null;
  const firstAbove = at.find((point) => point.parity >= base + WIN_THRESHOLD)?.ply ?? null;
  const deficit = Math.max(0, base - end);
  const gain = Math.max(0, end - base);
  return {
    root,
    at,
    endPly: at[at.length - 1].ply,
    end,
    debt,
    base,
    deficit,
    band: deficit > 0 && firstBelow !== null ? bandFor(firstBelow) : null,
    winLoss: materialWinLoss(deficit),
    gain,
    // A gain that is given back is not a win, so the ply only stands when the line still ends up on it — and the line
    // must have answered back: a one-move stub that grabs a pawn is not a win (`33...Rxb2`, 2026-12-06).
    gainPly: gain >= WIN_THRESHOLD && at.length >= MIN_READ_PLIES ? firstAbove : null,
    // Unread is not clean. A line that stopped before the opponent replied *and* saw no material event at all
    // has told us nothing — that is the stub a warm worker can hand back, not a verdict. A one-ply line that
    // *does* show an event stays readable: under a capture debt the mover's own move failing to restore parity
    // is a genuine ply-1 deficit (`…Bxc3`, `bxc3`), and a capture on ply 1 is a genuine gain.
    short: at.length < 2 && deficit === 0 && gain === 0,
  };
}

/**
 * Walk a candidate's PV and read its material story. `null` when the line is empty or its first move cannot
 * be applied (an off-list move with no PV, or a malformed UCI), because a gate must never act on a guess.
 */
export function materialProfile(fen: string, pv: string[], color: Color): MaterialProfile | null {
  if (!pv.length) return null;
  const sign = color === 'w' ? 1 : -1;
  const board = new Chess(fen);
  const root = sign * parityOfFen(board.fen());
  const at: MaterialBandPoint[] = [];
  for (let ply = 1; ply <= MATERIAL_HORIZON && ply <= pv.length; ply++) {
    const uci = pv[ply - 1];
    if (uci.length < 4) break;
    try {
      board.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    } catch {
      break;
    }
    at.push({ ply, parity: sign * parityOfFen(board.fen()) });
  }
  if (!at.length) return null;
  return measure(root, at, root, 0);
}

/**
 * Re-measure a decision's profiles against the parity *before* the opponent's last capture.
 *
 * The gate's whole idea is "this line ends worse than where it started", so a root that is already down the
 * material the opponent just took cannot see the error: after `…Bxf3` every line ends −3 and the deficit is 0,
 * so failing to win the piece back is not a material error at all. `debtCp` is what that capture took from us
 * (see `captureValue`); when the engine's own best line gets the material back by the end of its variation
 * (`best.end ≥ best.root + debt`) the debt is recoverable, and every candidate is measured against the
 * pre-capture parity instead — the line that does not win it back then reads as a deficit, banded by the ply
 * where it first falls short.
 *
 * When even the best line cannot win it back, the material is simply gone: moving the reference would blame
 * every legal move for a loss that is no longer avoidable, so nothing changes. Same for `debtCp` ≤ 0 (the last
 * move was not a capture, or it is unknown) and for an unreadable best line.
 */
export function applyMaterialDebt(
  profiles: (MaterialProfile | null)[],
  debtCp: number,
): (MaterialProfile | null)[] {
  if (!(debtCp > 0) || !profiles.length) return profiles;
  const best = profiles[0];
  if (!best) return profiles;
  const base = best.root + debtCp;
  // The debt is recoverable only if the engine's best line proves it: anything else is material already lost.
  if (best.end < base) return profiles;
  return profiles.map((profile) => (profile ? measure(profile.root, profile.at, base, debtCp) : null));
}


/**
 * The best (smallest) material deficit in a pool — the reference a material error is measured against.
 *
 * The material tier used to fire only when *the move's win% loss* (against the engine's first line) beat the floor,
 * and that baseline is noise in a lost position: on `r1r2k2/6R1/4p2B/1n2Np2/3P4/P1nP4/5PP1/2R1K3 b - - 18 40`
 * (2026-12-06, `40...Rc5`) a warm pass ranked `Nd5` first at −680 and read Rc5 as **2.8 %** worse — under a 3 % floor,
 * so no material verdict at all — while a cold pass ranked `Ke8` first at −522 and read the same move as **8.7 %**
 * worse and gated it 100 %. Same move, same deficit (4.00 at band 4), opposite outcomes, purely from which losing move
 * the engine put first. The deficit relative to the best *material* outcome in the pool does not move like that.
 */
export function poolBestDeficit(profiles: (MaterialProfile | null | undefined)[]): number {
  let best = Infinity;
  for (const profile of profiles) {
    if (!profile || profile.short) continue;
    if (profile.deficit < best) best = profile.deficit;
  }
  return Number.isFinite(best) ? best : 0;
}

/**
 * The gate's view of one profile: is this a material error, and what chance does its band give it of being blocked?
 *
 * Two things make it one, and either is enough:
 * - **the move is a real error by the engine's own measure** — `loss` (its win% loss against the pool's best line)
 *   beats the floor — the original rule; or
 * - **the move gives up material the best line kept** — the deficit's notional worth (`materialWinLoss`) minus that of
 *   `bestDeficit` (the smallest deficit in the pool, see `poolBestDeficit`) beats the floor.
 *
 * The second trigger is what makes the tier reproducible: it reads the *material*, not the engine's ranking. A move
 * that ends a piece down where the best line ends level is an error in every pass; a sound sacrifice (its line ends
 * level, or it *is* the best line) never is.
 *
 * `cfg.floor` is in win% points either way. `null` when the material gate is off, the line is not down material, the
 * line is too short to read (`MaterialProfile.short`), the move gives up no more than the floor (the same inclusive
 * boundary the blunder floor uses), or the move *is* the engine's best (`loss` 0 — the best line can never be a
 * material error, which is what keeps "the bot always has something to play" true).
 */
export function materialError(
  profile: MaterialProfile | null | undefined,
  cfg: MaterialGateConfig | undefined,
  loss: number,
  bestDeficit = 0,
): {
  band: MaterialBand; deficit: number; winLoss: number; materialLoss: number; trigger: number; gate: number; leak: number;
} | null {
  if (!profile || !cfg || cfg.floor <= 0) return null;
  // An unread line (`short`) is never a verdict either way: the pipeline re-prices those, and the report says so.
  if (profile.short) return null;
  if (profile.band === null || profile.deficit <= 0) return null;
  // The engine's own first line is never a material error, however much material its line gives up: it is the line
  // everything else is measured against, and removing it is how a pool ends up with nothing to play.
  if (loss <= 0) return null;
  // What the material is worth against the best line's material, on the same Lichess curve the rest of the gate uses.
  const materialLoss = Math.max(0, profile.winLoss - materialWinLoss(Math.max(0, bestDeficit)));
  const trigger = Math.max(loss, materialLoss);
  if (trigger <= cfg.floor) return null;
  const gate = Math.min(1, Math.max(0, cfg.gate[profile.band] ?? 0));
  return {
    band: profile.band, deficit: profile.deficit, winLoss: profile.winLoss, materialLoss, trigger, gate, leak: 1 - gate,
  };
}

/** `−1.00` → "-1.00": pawns, two decimals, the sign always shown. */
export function pawnsLabel(cp: number): string {
  const value = cp / 100;
  return `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value).toFixed(2)}`;
}

/** One line on a candidate's material story, for the inspector. */
export function materialLabel(profile: MaterialProfile): string {
  const parityAt = (ply: number) => profile.at.find((point) => point.ply === ply)?.parity
    ?? profile.at[profile.at.length - 1].parity;
  return [
    `root ${pawnsLabel(profile.root)}`,
    // Named only when it moved the reference: the opponent's last capture, won back by the best line.
    ...(profile.debt > 0 ? [`debt ${pawnsLabel(profile.debt)} → base ${pawnsLabel(profile.base)}`] : []),
    // An unread line has no p4/p8/p12 to report, and printing the root three times would look like a reading.
    ...(profile.short
      ? [`${profile.endPly} ply — too short to read`]
      : [
        `p4 ${pawnsLabel(parityAt(4))}`,
        `p8 ${pawnsLabel(parityAt(8))}`,
        `p12 ${pawnsLabel(parityAt(12))}`,
      ]),
    `ends ${pawnsLabel(profile.end)}${profile.deficit > 0 ? ` (−${(profile.deficit / 100).toFixed(2)})` : ''}`,
  ].join(' · ');
}

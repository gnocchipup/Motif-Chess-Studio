import { Chess } from 'chess.js';
import { decideBotMove, uci } from './bot';
import type { BrowserEngine } from './engine';
import type { PostGameAnalyzer } from './gameAnalysis';
import { hangLoss } from './motifs';
import type { SamplePosition } from './motifs';
import { bandDistance, phaseOf, summarizeQuality, type QualitySample } from './playerQuality';
import { nonPawnMaterialOf } from './qualityAssess';
import type { BookRecord, BotProfile, CalibrationReport } from './types';

const CALIB_BAND_DEPTH = 12;
const CALIB_BAND_LINES = 8;
const CALIB_BAND_MS = 700;

/**
 * Replays sampled target-player positions: human move vs Stockfish d12 best
 * vs the bot's own pipeline. Match rates and hang rates feed tuning advice.
 *
 * When an analyzer is supplied it also measures both sides' move-quality bands on the same scored
 * MultiPV lines, so the report can say how closely the bot's mix of good and bad moves matches.
 */
export async function runCalibration(
  samples: SamplePosition[], bot: BotProfile, book: BookRecord | undefined, engine: BrowserEngine,
  onProgress: (done: number) => void, cancelled: () => boolean, analyzer?: PostGameAnalyzer,
): Promise<CalibrationReport> {
  const rows: CalibrationReport['rows'] = [];
  const playerSamples: QualitySample[] = [];
  const botSamples: QualitySample[] = [];
  let botHuman = 0, sfHuman = 0, botSf = 0, botHangs = 0, humanHangs = 0, book_ = 0;


  for (let i = 0; i < samples.length; i++) {
    if (cancelled()) break;
    const sample = samples[i];
    const board = new Chess(sample.fen);
    const legal = board.moves({ verbose: true });
    const human = legal.find((m) => m.from === sample.move.from && m.to === sample.move.to && (m.promotion || '') === (sample.move.promotion || ''));
    if (!human) continue;

    let sfUci = '';
    try { sfUci = (await engine.search(sample.fen, 12, 1, 2500))[0] || ''; } catch { /* leave blank */ }
    if (cancelled()) break;
    const sfMove = legal.find((m) => uci(m) === sfUci);
    const decision = await decideBotMove(board, bot, book, engine, 1200, null, { shouldAbort: cancelled }).catch((error: unknown) => {
      if (cancelled()) return null;
      throw error;
    });
    if (!decision) break;

    const humanUci = uci(human);
    const botUci = uci(decision.move);
    const botHang = hangLoss(board, decision.move) >= 2;
    const humanHang = hangLoss(board, human) >= 2;
    if (botUci === humanUci) botHuman++;
    if (sfUci === humanUci) sfHuman++;
    if (botUci === sfUci) botSf++;
    if (botHang) botHangs++;
    if (humanHang) humanHangs++;
    if (decision.source === 'book') book_++;
    if (analyzer) {
      try {
        const scored = await analyzer.evaluateMultipv(sample.fen, CALIB_BAND_DEPTH, CALIB_BAND_LINES, CALIB_BAND_MS);
        if (scored.lines.length) {
          const phase = phaseOf(nonPawnMaterialOf(sample.fen), board.moveNumber());
          playerSamples.push({ fen: sample.fen, turn: board.turn(), played: humanUci, lines: scored.lines, phase });
          botSamples.push({ fen: sample.fen, turn: board.turn(), played: botUci, lines: scored.lines, phase });
        }
      } catch {
        // Band comparison is a bonus; the match-rate report stands on its own.
      }
    }
    rows.push({ fen: sample.fen, human: human.san, sf: sfMove?.san || '-', bot: decision.move.san, source: decision.source, botHang, humanHang });
    onProgress(i + 1);
  }

  const n = Math.max(1, rows.length);
  const report: CalibrationReport = {
    ranAt: new Date().toISOString(), positions: rows.length,
    botMatchesHuman: botHuman / n, sfMatchesHuman: sfHuman / n, botMatchesSf: botSf / n,
    humanHangRate: humanHangs / n, botHangRate: botHangs / n, bookMoves: book_,
    suggestions: [], rows,
  };
  if (playerSamples.length && botSamples.length) {
    const player = summarizeQuality(playerSamples, { depth: CALIB_BAND_DEPTH, lines: CALIB_BAND_LINES });
    const modelled = summarizeQuality(botSamples, { depth: CALIB_BAND_DEPTH, lines: CALIB_BAND_LINES });
    report.playerBands = player.shares;
    report.botBands = modelled.shares;
    report.bandDistance = Number(bandDistance(player.shares, modelled.shares).toFixed(3));
  }
  report.suggestions = suggest(report, bot);
  return report;
}

function pct(x: number) { return `${Math.round(x * 100)}%`; }

function suggest(r: CalibrationReport, bot: BotProfile): string[] {
  const out: string[] = [];
  const t = bot.tuning;
  if (r.botHangRate > r.humanHangRate + 0.03) {
    out.push(`Bot leaves material hanging in ${pct(r.botHangRate)} of positions vs ${pct(r.humanHangRate)} for the player. Raise Blunder guard (${t.blunderGuard}%), Defensive awareness (${t.defensiveAwareness}%), or Tactical depth (${t.tacticalDepth} plies).`);
  }
  if (r.botMatchesSf < r.sfMatchesHuman - 0.12) {
    out.push(`The player matches Stockfish in ${pct(r.sfMatchesHuman)} of these positions versus ${pct(r.botMatchesSf)} for the bot. That can reflect style as well as strength. If you see missed combinations, try higher Attack awareness (${t.attackAwareness}%), Tactical depth (${t.tacticalDepth} plies), or Candidate breadth (${t.tacticalBreadth}%).`);
  } else if (r.botMatchesSf > r.sfMatchesHuman + 0.15) {
    out.push(`The bot agrees with Stockfish (${pct(r.botMatchesSf)}) far more than the player does (${pct(r.sfMatchesHuman)}): it plays too engine-like. Lower Tactical depth (${t.tacticalDepth}), Candidate breadth (${t.tacticalBreadth}%), or Candidate filter, or raise Motif randomness.`);
  }
  if (r.botMatchesHuman < 0.2 && bot.samplesAnalyzed < 300) {
    out.push(`Only ${pct(r.botMatchesHuman)} exact matches with the player. Profile more positions (currently ${bot.samplesAnalyzed}); 300-600 gives steadier motif weights.`);
  }
  if (r.bandDistance !== undefined && r.bandDistance > 0.15) {
    const bands = r.botBands;
    const worst = bands ? [...Object.entries(bands)].sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0))[0]?.[0] : '';
    out.push(`The bot's move-quality mix differs from the player's by ${pct(r.bandDistance)} (mostly "${worst}"). Raise Quality fidelity (${t.qualityFidelity}%) to copy the measured mix, or lower Play better than them (${t.qualityShift}%) if the bot is too careful.`);
  }
  if (r.positions && r.bookMoves / r.positions > 0.3) {
    out.push(`${r.bookMoves} of ${r.positions} test positions were answered from the opening book, so they say little about tuning. Lower the book's max ply or rerun.`);
  }
  if (!out.length) out.push('Bot behaviour is close to the player on these positions. No change needed; rerun after adjusting to compare.');
  return out;
}

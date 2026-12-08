import { useMemo } from 'react';
import { usePersistentState } from '../hooks/usePersistentState';
import { Download, LoaderCircle, Pause, Play, Repeat, Repeat2, RotateCcw, Shuffle, Square as StopIcon, Target, Trash2, Trophy, X } from 'lucide-react';
import ReviewPanel from './ReviewPanel';
import { SectionHeading, TimeControlEditor } from './ui';
import { computeStandings } from '../lib/arena';
import { botUsername } from '../lib/identity';
import { downloadFile, timeControlTag } from '../lib/pgn';
import { validateTimeControl } from '../lib/timing';
import type { PendingHumanGame, TournamentConfig } from '../hooks/useRunners';
import type { BotProfile, TimeControl, TournamentState, UserProfile } from '../lib/types';

type Props = {
  bots: BotProfile[];
  user: UserProfile;
  tournament: TournamentState | null;
  pendingHuman: PendingHumanGame | null;
  runner: {
    start: (config: TournamentConfig) => void; pause: () => void; resume: () => void; stop: () => void; clear: () => void;
    /** Graceful finish: no new pairings, the games in play are completed and counted. */
    end: () => void; draining?: boolean;
    withdrawHuman: () => void; warming?: boolean; activeGames?: number; activePly?: number; withdrawnHuman?: boolean;
  };
  onPlayHumanGame: (pending: PendingHumanGame) => void;
  onResetRatings: () => void;
  notify: (message: string, error?: boolean) => void;
};

const SPEEDS = [{ label: 'Time control', ms: 0 }, { label: 'Fast', ms: 200 }, { label: 'Balanced', ms: 450 }, { label: 'Thorough', ms: 1000 }];
type Mode = TournamentConfig['mode'];

export default function TournamentView({ bots, user, tournament, pendingHuman, runner, onPlayHumanGame, onResetRatings, notify }: Props) {
  const [picked, setPicked] = usePersistentState<string[] | null>('arena.picked', null);
  const [mode, setMode] = usePersistentState<Mode>('arena.mode', 'single');
  const [heroPick, setHeroPick] = usePersistentState<string | null>('arena.hero', null);
  const [gamesPerOpponent, setGamesPerOpponent] = usePersistentState('arena.gauntletGames', 2);
  const [includeHuman, setIncludeHuman] = usePersistentState('arena.includeHuman', false);
  const [arenaGames, setArenaGames] = usePersistentState('arena.arenaGames', 20);
  const [speed, setSpeed] = usePersistentState('arena.budget', 0);
  const [speedScale, setSpeedScale] = usePersistentState('arena.speedScale', 1);
  const [parallel, setParallel] = usePersistentState('arena.parallel', 2);
  const [maxMoves, setMaxMoves] = usePersistentState('arena.maxMoves', 100);
  const [control, setControl] = usePersistentState<TimeControl>('arena.control', {
    primary: { minutes: 3, increment: 2, moves: 'G' }, secondary: { minutes: 3, increment: 2, moves: 'G' },
  });
  const [humanControl, setHumanControl] = usePersistentState<TimeControl>('arena.humanControl', {
    primary: { minutes: 3, increment: 2, moves: 'G' }, secondary: { minutes: 3, increment: 2, moves: 'G' },
  });

  const selected = (picked ?? bots.map((bot) => bot.id)).filter((id) => bots.some((bot) => bot.id === id));
  const hero = bots.find((bot) => bot.id === heroPick) ?? bots[0];
  const opponents = selected.filter((id) => id !== hero?.id);
  const humanMode = includeHuman && (mode === 'single' || mode === 'double');
  const active = tournament?.status === 'running' || tournament?.status === 'paused';
  const entrantCount = selected.length + (humanMode ? 1 : 0);
  const pairCount = mode === 'gauntlet'
    ? opponents.length * Math.max(1, gamesPerOpponent)
    : mode === 'arena'
      ? arenaGames
      : entrantCount * (entrantCount - 1) / 2 * (mode === 'double' ? 2 : 1);
  const nameOf = useMemo(() => new Map(bots.map((bot) => [bot.id, botUsername(bot)])), [bots]);

  const table = useMemo(() => tournament ? computeStandings(tournament.entrants, tournament.games) : [], [tournament]);
  const startRating = useMemo(() => new Map((tournament?.entrants ?? []).map((entrant) => [entrant.id, entrant.startRating])), [tournament]);
  const ladder = useMemo(() => [...bots].sort((a, b) => b.rating - a.rating || a.name.localeCompare(b.name)), [bots]);
  const orderedGames = useMemo(() => tournament ? [...tournament.games].sort((a, b) => a.round - b.round) : [], [tournament]);

  const toggle = (id: string) => {
    if (mode === 'gauntlet' && id === hero?.id) return;
    setPicked(selected.includes(id) ? selected.filter((item) => item !== id) : [...selected, id]);
  };

  function begin() {
    const invalid = validateTimeControl(control) || (humanMode ? validateTimeControl(humanControl) : null);
    if (invalid) return notify(invalid, true);
    if (mode === 'gauntlet') {
      if (!hero || opponents.length < 1) return notify('A gauntlet needs a hero and at least one opponent.', true);
      return runner.start({
        botIds: [hero.id, ...opponents], mode, heroId: hero.id, gamesPerOpponent: Math.max(1, gamesPerOpponent),
        control, searchCapMs: speed, maxMoves: Math.max(10, Math.min(300, maxMoves)), concurrency: parallel, speedScale,
      });
    }
    if (mode === 'arena') {
      if (selected.length < 2) return notify('Pick at least two bots for the arena.', true);
      return runner.start({
        botIds: selected, mode, arenaGames: Math.max(0, arenaGames),
        control, searchCapMs: speed, maxMoves: Math.max(10, Math.min(300, maxMoves)), concurrency: parallel, speedScale,
      });
    }
    if (selected.length < 2) return notify('Pick at least two bots.', true);
    runner.start({
      botIds: selected, mode, includeHuman: humanMode, humanControl,
      control, searchCapMs: speed, maxMoves: Math.max(10, Math.min(300, maxMoves)), concurrency: parallel, speedScale,
    });
  }

  const heroGames = hero?.games_played ?? 0;
  const formatText = tournament?.mode === 'gauntlet'
    ? `Gauntlet: ${tournament.entrants.find((e) => e.id === tournament.heroId)?.name ?? ''} vs ${tournament.entrants.length - 1} opponents`
    : tournament?.mode === 'arena'
      ? `Bot Arena · ${tournament.games.length} games played`
      : tournament?.includeHuman
        ? `${tournament.mode === 'double' ? 'Double' : 'Single'} round robin with ${tournament.entrants.find((e) => e.isHuman)?.name ?? user.username}`
        : `${tournament?.mode === 'double' ? 'Double' : 'Single'} round robin`;
  const formatHint = mode === 'single'
    ? 'Each selected pair meets once.'
    : mode === 'double'
      ? 'Each pair meets twice, swapping colours.'
      : mode === 'gauntlet'
        ? 'One hero bot faces every selected opponent.'
        : 'Bots are repeatedly matched by nearby rating.';

  const detail = mode === 'gauntlet'
    ? 'One hero bot plays a gauntlet against the selected opponents to find its rating quickly.'
    : mode === 'arena'
      ? 'Bots play each other in closest-rating random pairings. Every game recalibrates both ratings.'
      : humanMode
        ? 'You join the round robin. Bot games run while you play; the next round waits until your game finishes.'
        : 'Every selected bot plays every other bot. Ratings update after each game.';

  return (
    <div className="arena-grid">
      <div className="arena-main">
        <section className={`builder-section identity-section ${!tournament ? 'last-section' : ''}`}>
          <SectionHeading number="01" title="Set up the event" detail={detail} />
          <div className="chip-header">
            <div className="chip-label">{mode === 'gauntlet' ? `OPPONENTS (${opponents.length})` : mode === 'arena' ? `BOT POOL (${selected.length})` : `PARTICIPANTS (${selected.length})`}</div>
            {bots.length > 2 && (
              <div className="inline-links">
                <button type="button" className="mini-link" disabled={active || selected.length === bots.length} onClick={() => setPicked(bots.map((bot) => bot.id))}>Select all</button>
                <button type="button" className="mini-link" disabled={active || selected.length === 0} onClick={() => setPicked([])}>Clear</button>
              </div>
            )}
          </div>
          <div className="bot-chips">
            {bots.map((bot) => {
              const isHero = mode === 'gauntlet' && bot.id === hero?.id;
              return (
                <label key={bot.id} className={`chip ${selected.includes(bot.id) ? 'on' : ''} ${isHero ? 'hero' : ''}`}>
                  <input type="checkbox" checked={selected.includes(bot.id)} onChange={() => toggle(bot.id)} disabled={active || isHero} />
                  {nameOf.get(bot.id)} <small>{Math.round(bot.rating)}</small>{isHero && <em className="hero-tag">HERO</em>}
                </label>
              );
            })}
          </div>
          {(mode === 'single' || mode === 'double') && (
            <label className="checkbox-field include-human">
              <input type="checkbox" checked={includeHuman} onChange={(event) => setIncludeHuman(event.target.checked)} disabled={active} />
              Include me — {user.username} ({Math.round(user.rating)} · {user.games_played} rated games)
            </label>
          )}
          <div className="arena-options">
            <div className="form-field"><span>FORMAT</span>
              <div className="segmented format-toggle" role="radiogroup" aria-label="Tournament format">
                <button type="button" role="radio" aria-label="Single" title="Single round robin: each pair plays once." aria-checked={mode === 'single'} className={mode === 'single' ? 'active' : ''} onClick={() => setMode('single')} disabled={active}><Repeat size={16} /></button>
                <button type="button" role="radio" aria-label="Double" title="Double round robin: each pair plays twice, swapping colours." aria-checked={mode === 'double'} className={mode === 'double' ? 'active' : ''} onClick={() => setMode('double')} disabled={active}><Repeat2 size={16} /></button>
                <button type="button" role="radio" aria-label="Gauntlet" title="Gauntlet: one selected hero plays every opponent." aria-checked={mode === 'gauntlet'} className={mode === 'gauntlet' ? 'active' : ''} onClick={() => setMode('gauntlet')} disabled={active}><Target size={16} /></button>
                <button type="button" role="radio" aria-label="Bot Arena" title="Bot Arena: random closest-rating pairings; games continue to the chosen limit." aria-checked={mode === 'arena'} className={mode === 'arena' ? 'active' : ''} onClick={() => setMode('arena')} disabled={active}><Shuffle size={16} /></button>
              </div>
              <small className="format-hint" aria-live="polite">{formatHint}</small>
            </div>
            {mode === 'gauntlet' ? (
              <>
                <label className="form-field"><span>HERO BOT</span>
                  <select aria-label="Hero bot" value={hero?.id ?? ''} disabled={active} onChange={(event) => { setHeroPick(event.target.value); if (!selected.includes(event.target.value)) setPicked([...selected, event.target.value]); }}>
                    {bots.map((bot) => <option key={bot.id} value={bot.id}>{nameOf.get(bot.id)}</option>)}
                  </select>
                </label>
                <label className="form-field"><span>GAMES EACH</span>
                  <select aria-label="Games per opponent" value={gamesPerOpponent} onChange={(event) => setGamesPerOpponent(Number(event.target.value))} disabled={active}>{[2, 4, 6, 10].map((n) => <option key={n} value={n}>{n} games</option>)}</select>
                </label>
              </>
            ) : mode === 'arena' ? (
              <label className="form-field"><span>GAMES TO PLAY</span>
                <select aria-label="Arena games" value={arenaGames} onChange={(event) => setArenaGames(Number(event.target.value))} disabled={active}>
                  {[2, 4, 10, 20, 50, 100].map((n) => <option key={n} value={n}>{n} games</option>)}
                  <option value={0}>Until stopped</option>
                </select>
              </label>
            ) : <div className="arena-spacer" />}
            <label className="form-field"><span>MOVE LIMIT</span><input type="number" min="10" max="300" value={maxMoves} onChange={(event) => setMaxMoves(Number(event.target.value))} disabled={active} /></label>
            <label className="form-field" title="Per-move real search budget. A v2 bot gets at least 2.5 s per move because its whole policy is one ranked pass — a starved pass plays a different move, not a faster one."><span>BOT THINK TIME</span><select value={speed} onChange={(event) => setSpeed(Number(event.target.value))} disabled={active}>{SPEEDS.map((item) => <option key={item.ms} value={item.ms}>{item.ms === 0 ? 'Time control (use the clock)' : `${item.label} (${item.ms} ms cap)`}</option>)}</select></label>
            <label className="form-field" title="Scales real search time only; the simulated clock still follows the time control."><span>SIMULATION SPEED</span><select value={speedScale} onChange={(event) => setSpeedScale(Number(event.target.value))} disabled={active}>{[1, 2, 4].map((n) => <option key={n} value={n}>{n}× real time</option>)}</select></label>
            <label className="form-field"><span>PARALLEL GAMES</span><select value={parallel} onChange={(event) => setParallel(Number(event.target.value))} disabled={active}>{[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n}</option>)}</select></label>
          </div>
          {mode === 'gauntlet' && hero && (
            <p className="study-hint hero-note">
              Hero <strong>{nameOf.get(hero.id)}</strong> is at Elo {Math.round(hero.rating)} after {heroGames} rated game{heroGames === 1 ? '' : 's'}.
              {heroGames < 20 ? ' Still provisional: K 40 until 20 games, so its rating moves quickly.' : ' Established: K 20.'} Every game updates both bots.
            </p>
          )}
          {humanMode && (
            <div className="time-box-grid">
              <div className="time-box"><div className="time-heading"><span>YOUR GAMES · LIVE</span><span>{timeControlTag(humanControl)}</span></div><TimeControlEditor control={humanControl} onChange={setHumanControl} /></div>
              <div className="time-box"><div className="time-heading"><span>BOT vs BOT · SIMULATED</span><span>{timeControlTag(control)}</span></div><TimeControlEditor control={control} onChange={setControl} /></div>
            </div>
          )}
          {!humanMode && <div className="time-box"><div className="time-heading"><span>{mode === 'arena' ? 'BOT ARENA TIME CONTROL' : 'SIMULATED TIME CONTROL'}</span><span>{timeControlTag(control)}</span></div><TimeControlEditor control={control} onChange={setControl} /></div>}
          <div className="study-action-row">
            {!active && <button type="button" className="primary-button" onClick={begin} disabled={mode === 'gauntlet' ? opponents.length < 1 : selected.length < 2}><Trophy size={16} /> Start {mode === 'gauntlet' ? 'gauntlet' : mode === 'arena' ? 'arena' : 'tournament'} ({mode === 'arena' && arenaGames === 0 ? '∞ games' : `${pairCount} games`})</button>}
            {tournament?.status === 'running' && !runner.draining && <button type="button" className="outline-button" onClick={runner.pause}><Pause size={15} /> Pause</button>}
            {tournament?.status === 'paused' && <button type="button" className="outline-button" onClick={runner.resume}><Play size={15} /> Resume</button>}
            {active && !runner.draining && <button type="button" className="outline-button" title="No new games start; the games in play are finished and counted." onClick={() => { if (window.confirm('End this event? No new games will start, and the games currently in play will finish and be counted.')) runner.end(); }}><StopIcon size={14} /> End {(tournament?.mode ?? mode) === 'arena' ? 'arena' : 'tournament'}</button>}
            {active && runner.draining && <button type="button" className="outline-button" title="Abandon the games still in play. They are not counted." onClick={() => { if (window.confirm('Stop now? The games still in play will be abandoned and not counted.')) runner.stop(); }}><StopIcon size={14} /> Stop now</button>}
            {active && tournament?.includeHuman && !runner.withdrawnHuman && <button type="button" className="outline-button" onClick={() => { if (window.confirm('Withdraw from the tournament? Any remaining games will be forfeited.')) runner.withdrawHuman(); }}><X size={14} /> Withdraw</button>}
            <span className="study-hint">{humanMode ? 'Bot games run in the background while you play. The next round starts when your game finishes — or withdraw to forfeit your remaining games.' : speed === 0 ? `Simulated clocks follow the time control, so a ${timeControlTag(control)} game takes roughly that long in real time (several minutes each). Raise Simulation speed or pick a ms cap to finish sooner. Elo: start 1500, K 40 for the first 20 games, then 20.` : 'Bots use simulated clocks: caps keep games quick. Elo: start 1500, K 40 for the first 20 games, then 20.'}</span>
          </div>
        </section>

        {pendingHuman && (
          <section className="builder-section human-pending-section">
            <SectionHeading number="·" title="Your tournament game is ready" detail={`Round ${pendingHuman.pairing.round}: ${pendingHuman.whiteName} vs ${pendingHuman.blackName}. Bot games are paused until you finish.`} />
            <div className="study-action-row">
              <button type="button" className="primary-button" onClick={() => onPlayHumanGame(pendingHuman)}>
                <Play size={15} fill="currentColor" /> Play your game vs {pendingHuman.whiteName === user.username ? pendingHuman.blackName : pendingHuman.whiteName}
              </button>
              <button type="button" className="delete-link" onClick={() => { if (window.confirm('Withdraw from the tournament? Any remaining games will be forfeited.')) runner.withdrawHuman(); }}><X size={14} /> Withdraw (forfeit remaining games)</button>
            </div>
          </section>
        )}

        {tournament && (
          <>
            <section className="builder-section">
              <SectionHeading number="02" title="Standings" detail={`${formatText} / ${timeControlTag(tournament.control)}. Ties break by Sonneborn-Berger, then wins.`} />
              <div className="tourney-status">
                <span className={`status-pill ${tournament.status}`}>{active && <LoaderCircle size={12} className={tournament.status === 'running' ? 'spin' : ''} />} {tournament.status.toUpperCase()}</span>
                <span>{tournament.games.length}{tournament.total > 0 ? ` of ${tournament.total}` : ''} games</span>
                {active && runner.warming && <span className="study-hint"><LoaderCircle size={12} className="spin" /> Preparing engines…</span>}
                {active && runner.draining && (
                  <span className="study-hint">
                    Ending — {runner.activeGames ?? 0} game{(runner.activeGames ?? 0) === 1 ? '' : 's'} still in play, no new pairings
                  </span>
                )}
                {active && !runner.draining && !runner.warming && (
                  <span className="study-hint">
                    {runner.activeGames ?? 0} in play{runner.activeGames && runner.activePly ? ` · move ${Math.ceil((runner.activePly ?? 0) / 2)}` : ''}
                    {tournament.total > 0 ? ` · ${Math.max(0, tournament.total - tournament.games.length - (runner.activeGames ?? 0))} queued` : ''}
                  </span>
                )}
                {tournament.total > 0 && <div className="progress-track grow"><span style={{ width: `${Math.round(tournament.games.length / Math.max(1, tournament.total) * 100)}%` }} /></div>}
              </div>
              <div className="data-table standings" role="table" aria-label="Standings">
                <div className="data-row head" role="row">
                  <span title="Place">#</span><span>Bot</span><span title="Current Elo rating">Elo</span>
                  <span title="Games played">P</span><span title="Wins">W</span><span title="Draws">D</span><span title="Losses">L</span>
                  <span title="Tournament points">Pts</span><span title="Sonneborn–Berger tie-break">SB</span>
                </div>
                {table.map((row, index) => {
                  const bot = bots.find((item) => item.id === row.id);
                  const currentRating = row.id === 'user' ? user.rating : bot?.rating;
                  const delta = Math.round((currentRating ?? 0) - (startRating.get(row.id) ?? 0));
                  const isHero = row.id === tournament.heroId;
                  const isHumanRow = row.id === 'user';
                  return (
                    <div className={`data-row ${isHero ? 'hero-row' : ''} ${isHumanRow ? 'human-row' : ''}`} role="row" key={row.id}>
                      <span>{index + 1}</span><strong>{row.name}{isHero && <em className="hero-tag">HERO</em>}{isHumanRow && <em className="hero-tag">YOU</em>}</strong>
                      <span>{currentRating !== undefined ? Math.round(currentRating) : '-'} <em className={delta > 0 ? 'up' : delta < 0 ? 'down' : ''}>{delta > 0 ? `+${delta}` : delta === 0 ? '' : delta}</em></span>
                      <span>{row.played}</span><span>{row.wins}</span><span>{row.draws}</span><span>{row.losses}</span><b>{row.points}</b><span>{row.sb.toFixed(2)}</span>
                    </div>
                  );
                })}
              </div>
              <div className="study-action-row">
                <button type="button" className="export-link" disabled={!tournament.games.length} onClick={() => downloadFile(orderedGames.map((game) => game.pgn).join('\n\n'), `motif-tournament-${tournament.startedAt.slice(0, 10)}.pgn`, 'application/x-chess-pgn')}><Download size={15} /> Download PGN ({tournament.games.length})</button>
                {!active && <button type="button" className="delete-link" onClick={runner.clear}><Trash2 size={14} /> Clear results</button>}
              </div>
            </section>

            <section className="builder-section last-section">
              <SectionHeading number="03" title="Game review" detail="Select any game and step through it with clocks." />
              <ReviewPanel games={orderedGames} showRound emptyText="Finished games will appear here." />
            </section>
          </>
        )}
      </div>

      <aside className="arena-side">
        <div className="side-title"><span className="eyebrow">ELO LEADERBOARD</span><span>{bots.length} BOTS</span></div>
        <p className="side-caption">Saved locally with each bot and included in workspace backups.</p>
        <div className="data-table ladder" role="table" aria-label="Elo ratings">
          <div className="data-row head" role="row"><span>#</span><span>Bot</span><span>Rating</span><span>Games</span></div>
          {ladder.map((bot, index) => (
            <div className={`data-row ${mode === 'gauntlet' && bot.id === hero?.id ? 'hero-row' : ''}`} role="row" key={bot.id}>
              <span>{index + 1}</span><strong>{nameOf.get(bot.id)}</strong><b>{Math.round(bot.rating)}</b><span>{bot.games_played}</span>
            </div>
          ))}
        </div>
        <div className="study-action-row">
          <button type="button" className="delete-link" onClick={onResetRatings} disabled={active}><RotateCcw size={14} /> Reset all ratings to 1500</button>
        </div>
      </aside>
    </div>
  );
}

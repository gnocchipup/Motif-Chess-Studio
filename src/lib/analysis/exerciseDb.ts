import { Chess } from 'chess.js';
import type { Database, SqlJsStatic, SqlValue } from 'sql.js';
import initSqlJs from 'sql.js/dist/sql-wasm-inline.js';
import { openDB } from 'idb';
import type { Color, MaterialLoss, MotifScore } from './types';
import { normalizeFenKey } from './pgnMiner';
import type {
  ExerciseFilter,
  ExerciseRecord,
  ExerciseSort,
  MotifRelaxationHint,
  PiecePresenceSummary,
} from './exercises';

import { PAGE_SIZE, PIECE_KEYS, MAIN_MOTIF_COUNT_TICKS, EMERGENT_MOTIF_COUNT_TICKS } from './positionFilters';
export { DEFAULT_EXERCISE_FILTER, buildFindSimilarFilter } from './positionFilters';

/** Stable per-row pseudo-random key: adding rows or reselecting never reshuffles existing ones. */
function shuffleKey(id: number, seed: number): number {
  let h = (id ^ Math.imul(seed | 0, 0x9e3779b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

function orderBySql(sort: ExerciseSort, anyOverlap: boolean, emergentOverlap = false): string {
  switch (sort) {
    case 'winDrop':
      return 'e.win_drop DESC, e.id DESC';
    case 'swing':
      return 'e.eval_swing DESC, e.id DESC';
    case 'evalHigh':
      return 'e.eval_pawns DESC, e.id DESC';
    case 'evalLow':
      return 'e.eval_pawns ASC, e.id DESC';
    case 'random':
      return 'shuffle_key(e.id, ?) ASC, e.id ASC';
    case 'recent':
      return 'e.id DESC';
    case 'best':
    default:
      if (emergentOverlap && anyOverlap) return 'emergent_overlap DESC, overlap_cnt DESC, e.win_drop DESC, e.id DESC';
      if (emergentOverlap) return 'emergent_overlap DESC, e.win_drop DESC, e.id DESC';
      return anyOverlap ? 'overlap_cnt DESC, e.win_drop DESC, e.id DESC' : 'e.win_drop DESC, e.id DESC';
  }
}

/** `(count expr) = n OR ...`, where the top tick means "n or more". Returns null when nothing is ticked. */
function countClause(
  expr: string,
  ticks: readonly number[],
  top: number
): { sql: string; params: SqlValue[] } | null {
  const wanted = [...new Set(ticks.filter(n => Number.isInteger(n) && n >= 0))];
  if (!wanted.length) return null;
  const parts = wanted.map(n => (n >= top ? `${expr} >= ?` : `${expr} = ?`));
  return { sql: `(${parts.join(' OR ')})`, params: wanted };
}

const SQLITE_MAGIC = 'SQLite format 3';

/** Validate standard 16-byte SQLite3 binary header. */
export function isValidSqliteBinary(bytes: Uint8Array | ArrayBuffer): boolean {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (view.byteLength < 100) return false;
  let header = '';
  for (let i = 0; i < 15; i++) header += String.fromCharCode(view[i]);
  return header === SQLITE_MAGIC && view[15] === 0;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS exercises (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  fen_key TEXT NOT NULL UNIQUE,
  fen TEXT NOT NULL,
  mover TEXT NOT NULL,
  eval_pawns REAL NOT NULL,
  eval_cp INTEGER NOT NULL,
  eval_mate INTEGER,
  eval_after_pawns REAL NOT NULL,
  eval_swing REAL NOT NULL,
  win_before REAL NOT NULL,
  win_after REAL NOT NULL,
  win_drop REAL NOT NULL,
  classification TEXT NOT NULL,
  material_diff INTEGER NOT NULL,
  mover_material INTEGER NOT NULL,
  opp_material INTEGER NOT NULL,
  has_queens INTEGER NOT NULL,
  has_rooks INTEGER NOT NULL,
  has_bishops INTEGER NOT NULL,
  has_knights INTEGER NOT NULL,
  mover_queens INTEGER NOT NULL,
  opp_queens INTEGER NOT NULL,
  mover_rooks INTEGER NOT NULL,
  opp_rooks INTEGER NOT NULL,
  mover_bishops INTEGER NOT NULL,
  opp_bishops INTEGER NOT NULL,
  mover_knights INTEGER NOT NULL,
  opp_knights INTEGER NOT NULL,
  mover_pawns INTEGER NOT NULL,
  opp_pawns INTEGER NOT NULL,
  piece_tags TEXT NOT NULL,
  best_move_san TEXT NOT NULL,
  best_move_uci TEXT NOT NULL,
  best_pv_uci TEXT NOT NULL,
  best_pv_san TEXT NOT NULL,
  played_move_san TEXT NOT NULL,
  played_move_uci TEXT NOT NULL,
  played_pv_uci TEXT NOT NULL,
  motif_ids TEXT NOT NULL,
  motif_labels TEXT NOT NULL,
  motifs_json TEXT NOT NULL,
  emergent_motifs_json TEXT NOT NULL DEFAULT '[]',
  punishment_json TEXT NOT NULL,
  white TEXT NOT NULL,
  black TEXT NOT NULL,
  white_elo TEXT,
  black_elo TEXT,
  event TEXT,
  site TEXT,
  eco TEXT,
  opening TEXT,
  ply INTEGER NOT NULL,
  move_number INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS exercise_motifs (
  exercise_id INTEGER NOT NULL,
  motif_id TEXT NOT NULL,
  motif_label TEXT NOT NULL,
  family TEXT NOT NULL,
  fit REAL NOT NULL,
  PRIMARY KEY (exercise_id, motif_id)
);

CREATE INDEX IF NOT EXISTS idx_exercises_win_drop ON exercises(win_drop DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_exercises_swing ON exercises(eval_swing DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_exercises_eval ON exercises(eval_pawns);
CREATE INDEX IF NOT EXISTS idx_exercises_mat ON exercises(material_diff);
CREATE INDEX IF NOT EXISTS idx_exercises_mover ON exercises(mover);
CREATE INDEX IF NOT EXISTS idx_exercises_class ON exercises(classification);
CREATE INDEX IF NOT EXISTS idx_exercise_motifs_id ON exercise_motifs(motif_id);

CREATE TABLE IF NOT EXISTS exercise_emergent_motifs (
  exercise_id INTEGER NOT NULL,
  motif_id TEXT NOT NULL,
  motif_label TEXT NOT NULL,
  family TEXT NOT NULL,
  fit REAL NOT NULL,
  PRIMARY KEY (exercise_id, motif_id)
);
CREATE INDEX IF NOT EXISTS idx_exercise_emergent_motifs_id ON exercise_emergent_motifs(motif_id);
`;

let sqlPromise: Promise<SqlJsStatic> | null = null;
function getSqlRuntime(): Promise<SqlJsStatic> {
  if (!sqlPromise) {
    const fn = (initSqlJs as unknown as { default?: typeof initSqlJs }).default ?? initSqlJs;
    sqlPromise = fn();
  }
  return sqlPromise;
}

type Change = { append: ExerciseRecord[] } | { remove: number };

async function storage() {
  return openDB('motif-studio-exercises', 2, {
    upgrade(db, oldVersion) {
      if (oldVersion < 1) db.createObjectStore('files');
      db.createObjectStore('changes', { autoIncrement: true });
    },
  });
}

function rowToExercise(cols: string[], row: SqlValue[]): ExerciseRecord {
  const obj: Record<string, SqlValue> = {};
  for (let i = 0; i < cols.length; i++) obj[cols[i]] = row[i];

  let motifs: MotifScore[] = [];
  try {
    motifs = JSON.parse(String(obj.motifs_json || '[]')) as MotifScore[];
  } catch {
    motifs = [];
  }

  let emergentMotifs: MotifScore[] = [];
  try {
    emergentMotifs = JSON.parse(String(obj.emergent_motifs_json || '[]')) as MotifScore[];
  } catch {
    emergentMotifs = [];
  }

  let punishmentMotifs: MotifScore[] = [];
  let analysis: ExerciseRecord['analysis'];
  let materialLoss: MaterialLoss | undefined;
  try {
    const parsed = JSON.parse(String(obj.punishment_json || '{}')) as {
      motifs?: MotifScore[];
      analysis?: ExerciseRecord['analysis'];
      materialLoss?: MaterialLoss;
    };
    punishmentMotifs = parsed.motifs ?? [];
    analysis = parsed.analysis;
    materialLoss = parsed.materialLoss;
  } catch {
    punishmentMotifs = [];
  }

  let motifIds: string[] = [];
  let motifLabels: string[] = [];
  try {
    motifIds = JSON.parse(String(obj.motif_ids || '[]')) as string[];
    motifLabels = JSON.parse(String(obj.motif_labels || '[]')) as string[];
  } catch {
    motifIds = motifs.map(m => m.id);
    motifLabels = motifs.map(m => m.label);
  }

  const pieces: PiecePresenceSummary = {
    hasQueens: Number(obj.has_queens) === 1,
    hasRooks: Number(obj.has_rooks) === 1,
    hasBishops: Number(obj.has_bishops) === 1,
    hasKnights: Number(obj.has_knights) === 1,
    moverQueens: Number(obj.mover_queens ?? 0),
    oppQueens: Number(obj.opp_queens ?? 0),
    moverRooks: Number(obj.mover_rooks ?? 0),
    oppRooks: Number(obj.opp_rooks ?? 0),
    moverBishops: Number(obj.mover_bishops ?? 0),
    oppBishops: Number(obj.opp_bishops ?? 0),
    moverKnights: Number(obj.mover_knights ?? 0),
    oppKnights: Number(obj.opp_knights ?? 0),
    moverPawns: Number(obj.mover_pawns ?? 0),
    oppPawns: Number(obj.opp_pawns ?? 0),
    moverMaterial: Number(obj.mover_material ?? 0),
    oppMaterial: Number(obj.opp_material ?? 0),
    materialDiff: Number(obj.material_diff ?? 0),
    pieceTags: String(obj.piece_tags || ''),
  };

  return {
    id: Number(obj.id),
    fenKey: String(obj.fen_key),
    fen: String(obj.fen),
    mover: (obj.mover === 'b' ? 'b' : 'w') as Color,
    evalPawns: Number(obj.eval_pawns ?? 0),
    evalCp: Number(obj.eval_cp ?? 0),
    evalMate: obj.eval_mate === null || obj.eval_mate === undefined ? null : Number(obj.eval_mate),
    evalAfterPawns: Number(obj.eval_after_pawns ?? 0),
    evalSwing: Number(obj.eval_swing ?? 0),
    winBefore: Number(obj.win_before ?? 50),
    winAfter: Number(obj.win_after ?? 50),
    winDrop: Number(obj.win_drop ?? 0),
    classification: (obj.classification as ExerciseRecord['classification']) || 'mistake',
    materialDiff: Number(obj.material_diff ?? 0),
    moverMaterial: Number(obj.mover_material ?? 0),
    oppMaterial: Number(obj.opp_material ?? 0),
    pieces,
    bestMoveSan: String(obj.best_move_san || '—'),
    bestMoveUci: String(obj.best_move_uci || ''),
    bestPvUci: String(obj.best_pv_uci || '')
      .split(/\s+/)
      .filter(Boolean),
    bestPvSan: String(obj.best_pv_san || ''),
    playedMoveSan: String(obj.played_move_san || '—'),
    playedMoveUci: String(obj.played_move_uci || ''),
    playedPvUci: String(obj.played_pv_uci || '')
      .split(/\s+/)
      .filter(Boolean),
    motifIds,
    motifLabels,
    motifs,
    emergentMotifs,
    punishmentMotifs,
    analysis, materialLoss,
    white: String(obj.white || 'White'),
    black: String(obj.black || 'Black'),
    whiteElo: obj.white_elo ? String(obj.white_elo) : '',
    blackElo: obj.black_elo ? String(obj.black_elo) : '',
    event: obj.event ? String(obj.event) : '',
    site: obj.site ? String(obj.site) : '',
    eco: obj.eco ? String(obj.eco) : '',
    opening: obj.opening ? String(obj.opening) : '',
    ply: Number(obj.ply ?? 1),
    moveNumber: Number(obj.move_number ?? 1),
    createdAt: String(obj.created_at || ''),
  };
}

/** Upgrade SQLite files created before emergent motifs were persisted. */
function ensureEmergentSchema(db: Database): void {
  const columns = db.exec('PRAGMA table_info(exercises)')[0]?.values ?? [];
  const hasEmergentColumn = columns.some(row => String(row[1]) === 'emergent_motifs_json');
  if (!hasEmergentColumn) {
    db.run("ALTER TABLE exercises ADD COLUMN emergent_motifs_json TEXT NOT NULL DEFAULT '[]'");
  }
  db.run(`
    CREATE TABLE IF NOT EXISTS exercise_emergent_motifs (
      exercise_id INTEGER NOT NULL,
      motif_id TEXT NOT NULL,
      motif_label TEXT NOT NULL,
      family TEXT NOT NULL,
      fit REAL NOT NULL,
      PRIMARY KEY (exercise_id, motif_id)
    );
    CREATE INDEX IF NOT EXISTS idx_exercise_emergent_motifs_id ON exercise_emergent_motifs(motif_id);
  `);
}

export class ExerciseSqliteStore {
  private version = 0;
  private pending = 0;
  private db: Database | null = null;
  private persistEnabled = true;
  private disposed = false;
  dbName = 'motif-exercises.sqlite';

  constructor(opts?: { persist?: boolean }) {
    this.persistEnabled = opts?.persist ?? true;
  }

  /**
   * Release the in-memory database and stop any in-flight init() from creating or persisting.
   * Call this when the owner (e.g. a React effect) discards the store.
   */
  dispose(): void {
    this.disposed = true;
    this.db?.close();
    this.db = null;
  }

  async init(): Promise<void> {
    if (this.db || this.disposed) return;
    const SQL = await getSqlRuntime();
    if (this.disposed) return;
    if (!this.persistEnabled) {
      this.db = new SQL.Database();
      this.db.run(SCHEMA_SQL);
      return;
    }
    const disk = await storage();
    try {
      const tx = disk.transaction(['files', 'changes']);
      const [saved, version, changes] = await Promise.all([
        tx.objectStore('files').get('active'), tx.objectStore('files').get('version'),
        tx.objectStore('changes').getAll() as Promise<Change[]>,
      ]);
      // Version 1 used Uint8Array. Blob snapshots avoid IndexedDB's large value limit.
      const bytes = saved?.bytes instanceof Blob ? new Uint8Array(await saved.bytes.arrayBuffer()) : saved?.bytes;
      if (this.disposed) return;
      this.db = new SQL.Database(bytes);
      this.dbName = saved?.name ?? 'motif-exercises.sqlite';
      this.db.run(SCHEMA_SQL);
      ensureEmergentSchema(this.db);
      this.version = version ?? 0;
      this.pending = 0;
      for (const change of changes) {
        if ('append' in change) this.insertBatchInternal(change.append);
        else this.remove(change.remove);
        this.pending += 'append' in change ? change.append.length : 1;
      }
    } catch (e) {
      this.db?.close();
      this.db = null;
      throw e;
    } finally { disk.close(); }
  }

  private ensureDb(): Database {
    if (!this.db) throw new Error('Exercise SQLite database is not initialized.');
    return this.db;
  }

  // A checkpoint and its journal reset are atomic. A stale tab must never
  // overwrite someone else's snapshot or replay deletes against different IDs.
  private async persist(change?: Change) {
    if (!this.persistEnabled) return;
    const size = change && 'append' in change ? change.append.length : 1;
    const checkpoint = !change || this.pending + size >= Math.max(2000, this.count() / 5);
    const snapshot = checkpoint ? new Blob([this.exportSqliteBytes() as Uint8Array<ArrayBuffer>]) : null;
    const disk = await storage();
    try {
      const tx = disk.transaction(['files', 'changes'], 'readwrite');
      const files = tx.objectStore('files'), changes = tx.objectStore('changes');
      if ((await files.get('version') ?? 0) !== this.version) {
        await tx.done;
        throw new Error('Another tab changed this database. Reload before saving.');
      }
      const writes = snapshot
        ? [files.put({ bytes: snapshot, name: this.dbName }, 'active'), changes.clear()]
        : [changes.add(change)];
      await Promise.all([...writes, files.put(this.version + 1, 'version'), tx.done]);
      this.version++;
      this.pending = snapshot ? 0 : this.pending + size;
    } finally { disk.close(); }
  }

  private async saveChange(change?: Change) {
    try { await this.persist(change); }
    catch (error) {
      // Memory must agree with disk after quota errors or concurrent edits.
      this.db?.close();
      this.db = null;
      await this.init();
      throw error;
    }
  }

  private insertBatchInternal(records: Iterable<ExerciseRecord>): { added: number; skippedDuplicates: number } {
    const db = this.ensureDb();
    let added = 0;
    let skippedDuplicates = 0;

    const checkStmt = db.prepare('SELECT id FROM exercises WHERE fen_key = ? LIMIT 1');
    const insertEx = db.prepare(`
      INSERT INTO exercises (
        fen_key, fen, mover, eval_pawns, eval_cp, eval_mate, eval_after_pawns, eval_swing,
        win_before, win_after, win_drop, classification, material_diff, mover_material, opp_material,
        has_queens, has_rooks, has_bishops, has_knights,
        mover_queens, opp_queens, mover_rooks, opp_rooks, mover_bishops, opp_bishops, mover_knights, opp_knights, mover_pawns, opp_pawns,
        piece_tags, best_move_san, best_move_uci, best_pv_uci, best_pv_san,
        played_move_san, played_move_uci, played_pv_uci,
        motif_ids, motif_labels, motifs_json, emergent_motifs_json, punishment_json,
        white, black, white_elo, black_elo, event, site, eco, opening, ply, move_number, created_at
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      )
    `);
    const insertMotif = db.prepare(`
      INSERT OR IGNORE INTO exercise_motifs (exercise_id, motif_id, motif_label, family, fit)
      VALUES (?, ?, ?, ?, ?)
    `);
    const insertEmergentMotif = db.prepare(`
      INSERT OR IGNORE INTO exercise_emergent_motifs (exercise_id, motif_id, motif_label, family, fit)
      VALUES (?, ?, ?, ?, ?)
    `);

    db.run('BEGIN TRANSACTION');
    try {
      for (const ex of records) {
        const fenKey = ex.fenKey || normalizeFenKey(ex.fen);
        checkStmt.bind([fenKey]);
        const exists = checkStmt.step();
        checkStmt.reset();
        if (exists) {
          skippedDuplicates++;
          continue;
        }

        insertEx.run([
          fenKey,
          ex.fen,
          ex.mover,
          ex.evalPawns,
          ex.evalCp,
          ex.evalMate ?? null,
          ex.evalAfterPawns,
          ex.evalSwing,
          ex.winBefore,
          ex.winAfter,
          ex.winDrop,
          ex.classification,
          ex.materialDiff,
          ex.moverMaterial,
          ex.oppMaterial,
          ex.pieces.hasQueens ? 1 : 0,
          ex.pieces.hasRooks ? 1 : 0,
          ex.pieces.hasBishops ? 1 : 0,
          ex.pieces.hasKnights ? 1 : 0,
          ex.pieces.moverQueens,
          ex.pieces.oppQueens,
          ex.pieces.moverRooks,
          ex.pieces.oppRooks,
          ex.pieces.moverBishops,
          ex.pieces.oppBishops,
          ex.pieces.moverKnights,
          ex.pieces.oppKnights,
          ex.pieces.moverPawns,
          ex.pieces.oppPawns,
          ex.pieces.pieceTags,
          ex.bestMoveSan,
          ex.bestMoveUci,
          ex.bestPvUci.join(' '),
          ex.bestPvSan,
          ex.playedMoveSan,
          ex.playedMoveUci,
          ex.playedPvUci.join(' '),
          JSON.stringify(ex.motifIds),
          JSON.stringify(ex.motifLabels),
          JSON.stringify(ex.motifs),
          JSON.stringify(ex.emergentMotifs ?? []),
          JSON.stringify({ motifs: ex.punishmentMotifs, materialLoss: ex.materialLoss, analysis: ex.analysis }),
          ex.white,
          ex.black,
          ex.whiteElo ?? '',
          ex.blackElo ?? '',
          ex.event ?? '',
          ex.site ?? '',
          ex.eco ?? '',
          ex.opening ?? '',
          ex.ply,
          ex.moveNumber,
          ex.createdAt || new Date().toISOString(),
        ]);

        const idRes = db.exec('SELECT last_insert_rowid()');
        const exId = Number(idRes[0]?.values[0]?.[0] ?? 0);
        if (exId > 0) {
          added++;
          for (const mt of ex.motifs) {
            insertMotif.run([exId, mt.id, mt.label, mt.family, mt.fit]);
          }
          for (const mt of ex.emergentMotifs ?? []) {
            insertEmergentMotif.run([exId, mt.id, mt.label, mt.family, mt.fit]);
          }
        }
      }
      db.run('COMMIT');
    } catch (err) {
      db.run('ROLLBACK');
      throw err;
    } finally {
      checkStmt.free();
      insertEx.free();
      insertMotif.free();
      insertEmergentMotif.free();
    }

    return { added, skippedDuplicates };
  }

  async appendExercises(records: ExerciseRecord[]): Promise<{ added: number; skippedDuplicates: number; total: number }> {
    await this.init();
    const res = this.insertBatchInternal(records);
    if (res.added) await this.saveChange({ append: records });
    return { ...res, total: this.count() };
  }

  // Rebuild links from the exercise records. Never adopt an uploaded database's
  // indexes, views or triggers as the active schema.
  private *readFile(bytes: Uint8Array | ArrayBuffer, SQL: SqlJsStatic) {
    const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (!isValidSqliteBinary(view)) throw new Error('Choose a SQLite exercise database.');
    const source = new SQL.Database(view);
    try {
      const stmt = source.prepare('SELECT * FROM exercises ORDER BY id');
      const columns = stmt.getColumnNames();
      for (const name of ['fen', 'mover', 'best_move_uci', 'played_move_uci', 'motifs_json', 'eval_pawns', 'classification']) {
        if (!columns.includes(name)) throw new Error('Missing column ' + name);
      }
      while (stmt.step()) {
        const row = rowToExercise(columns, stmt.get());
        const board = new Chess(row.fen);
        if (board.turn() !== row.mover) throw new Error('Invalid side to move.');
        row.fenKey = normalizeFenKey(row.fen);
        for (const list of [row.motifs, row.emergentMotifs, row.punishmentMotifs]) {
          if (!Array.isArray(list) || list.some(m => typeof m.id !== 'string' || typeof m.label !== 'string' ||
              (m.evidence?.detail != null && typeof m.evidence.detail !== 'string'))) throw new Error('Invalid motif.');
        }
        yield row;
      }
      stmt.free();
    } catch (error) {
      throw new Error('Incompatible exercise database. ' + String(error));
    } finally { source.close(); }
  }

  async loadSqliteFile(bytes: Uint8Array | ArrayBuffer, fileName = 'imported.sqlite') {
    const replacement = new ExerciseSqliteStore({ persist: false });
    await replacement.init();
    try {
      const result = replacement.insertBatchInternal(this.readFile(bytes, await getSqlRuntime()));
      replacement.version = this.version;
      replacement.dbName = fileName;
      replacement.persistEnabled = this.persistEnabled;
      await replacement.persist();
      this.version = replacement.version;
      this.pending = 0;
      this.db?.close();
      this.db = replacement.db;
      this.dbName = fileName;
      return { ...result, total: this.count() };
    } catch (error) {
      replacement.dispose();
      throw error;
    }
  }

  async appendSqliteFile(bytes: Uint8Array | ArrayBuffer) {
    await this.init();
    const result = this.insertBatchInternal(this.readFile(bytes, await getSqlRuntime()));
    if (result.added) await this.saveChange();
    return { ...result, total: this.count() };
  }

  exportSqliteBytes(): Uint8Array {
    return this.ensureDb().export();
  }

  count(): number {
    const db = this.ensureDb();
    const res = db.exec('SELECT COUNT(*) FROM exercises');
    return Number(res[0]?.values[0]?.[0] ?? 0);
  }

  getExistingFenKeys(keys: string[]) {
    const found = new Set<string>();
    const db = this.ensureDb();
    for (let i = 0; i < keys.length; i += 500) {
      const batch = keys.slice(i, i + 500);
      const sql = 'SELECT fen_key FROM exercises WHERE fen_key IN (' + batch.map(() => '?').join(',') + ')';
      const [result] = db.exec(sql, batch);
      for (const [key] of result?.values ?? []) found.add(String(key));
    }
    return found;
  }

  summary() {
    return { total: this.count(), choices: this.motifChoices() };
  }

  private motifChoices() {
    const rows = this.ensureDb().exec('SELECT motif_id, MAX(motif_label) FROM exercise_motifs GROUP BY motif_id ORDER BY 2');
    return (rows[0]?.values ?? []).map(([id, label]) => ({ id: String(id), label: String(label) }));
  }

  private remove(id: number) {
    const db = this.ensureDb();
    db.run('DELETE FROM exercise_motifs WHERE exercise_id = ?', [id]);
    db.run('DELETE FROM exercise_emergent_motifs WHERE exercise_id = ?', [id]);
    db.run('DELETE FROM exercises WHERE id = ?', [id]);
  }

  async deleteExercise(id: number) {
    this.remove(id);
    await this.saveChange({ remove: id });
  }

  private buildBaseWhere(filter: ExerciseFilter, activeMotifIds: string[], mode: 'all' | 'any') {
    const clauses: string[] = ['1 = 1'];
    const params: SqlValue[] = [];

    if (filter.minEval !== null && Number.isFinite(filter.minEval)) {
      clauses.push('e.eval_pawns >= ?');
      params.push(filter.minEval - 1e-6);
    }
    if (filter.maxEval !== null && Number.isFinite(filter.maxEval)) {
      clauses.push('e.eval_pawns <= ?');
      params.push(filter.maxEval + 1e-6);
    }
    if (filter.minMaterialDiff !== null && Number.isFinite(filter.minMaterialDiff)) {
      clauses.push('e.material_diff >= ?');
      params.push(filter.minMaterialDiff);
    }
    if (filter.maxMaterialDiff !== null && Number.isFinite(filter.maxMaterialDiff)) {
      clauses.push('e.material_diff <= ?');
      params.push(filter.maxMaterialDiff);
    }
    if (filter.mover !== 'any') {
      clauses.push('e.mover = ?');
      params.push(filter.mover);
    }
    if (filter.classification !== 'any') {
      clauses.push('e.classification = ?');
      params.push(filter.classification);
    }

    for (const k of PIECE_KEYS) {
      for (const side of ['mover', 'opp'] as const) {
        const col = `e.${side}_${k}`;
        const r = filter.pieceCounts[k][side];
        if (r.min !== null && Number.isFinite(r.min)) {
          clauses.push(`${col} >= ?`);
          params.push(r.min);
        }
        if (r.max !== null && Number.isFinite(r.max)) {
          clauses.push(`${col} <= ?`);
          params.push(r.max);
        }
      }
    }

    // Motif-count ticks are applied after the fact: mining keeps every position, the filter narrows them.
    const mainCount = countClause(
      '(SELECT COUNT(*) FROM exercise_motifs xm WHERE xm.exercise_id = e.id)',
      filter.mainMotifCounts ?? [],
      MAIN_MOTIF_COUNT_TICKS[0]
    );
    if (mainCount) {
      clauses.push(mainCount.sql);
      params.push(...mainCount.params);
    }
    const emergentCount = countClause(
      '(SELECT COUNT(*) FROM exercise_emergent_motifs xe WHERE xe.exercise_id = e.id)',
      filter.emergentMotifCounts ?? [],
      EMERGENT_MOTIF_COUNT_TICKS[0]
    );
    if (emergentCount) {
      clauses.push(emergentCount.sql);
      params.push(...emergentCount.params);
    }

    const q = filter.searchQuery.trim().toLowerCase();
    if (q) {
      clauses.push(
        '(LOWER(e.white) LIKE ? OR LOWER(e.black) LIKE ? OR LOWER(e.opening) LIKE ? OR LOWER(e.best_move_san) LIKE ? OR LOWER(e.played_move_san) LIKE ? OR LOWER(e.motif_labels) LIKE ? OR LOWER(e.emergent_motifs_json) LIKE ? OR LOWER(e.fen) LIKE ?)'
      );
      const like = `%${q}%`;
      params.push(like, like, like, like, like, like, like, like);
    }

    if (activeMotifIds.length > 0) {
      const placeholders = activeMotifIds.map(() => '?').join(', ');
      if (mode === 'all') {
        clauses.push(
          `e.id IN (SELECT exercise_id FROM exercise_motifs WHERE motif_id IN (${placeholders}) GROUP BY exercise_id HAVING COUNT(DISTINCT motif_id) = ?)`
        );
        params.push(...activeMotifIds, activeMotifIds.length);
      } else {
        clauses.push(`e.id IN (SELECT exercise_id FROM exercise_motifs WHERE motif_id IN (${placeholders}))`);
        params.push(...activeMotifIds);
      }
    }

    return { whereSql: clauses.join(' AND '), params };
  }

  getExercise(id: number) {
    const [result] = this.ensureDb().exec('SELECT * FROM exercises WHERE id = ?', [id]);
    return result && rowToExercise(result.columns, result.values[0]);
  }

  private selection(filter: ExerciseFilter, fields: string) {
    const db = this.ensureDb();
    const activePrimaryIds = filter.selectedMotifs
      .filter(m => m.active && (m.role ?? 'primary') === 'primary')
      .map(m => m.id);
    const activeEmergentIds = filter.selectedMotifs
      .filter(m => m.active && m.role === 'emergent')
      .map(m => m.id);
    const { whereSql, params } = this.buildBaseWhere(filter, activePrimaryIds, filter.motifMatchMode);

    const hasPrimaryOverlap = activePrimaryIds.length > 0 && filter.motifMatchMode === 'any';
    const hasEmergentOverlap = activeEmergentIds.length > 0;
    const selectExtras: string[] = [];
    const selectParams: SqlValue[] = [];
    if (hasPrimaryOverlap) {
      const placeholders = activePrimaryIds.map(() => '?').join(', ');
      selectExtras.push(
        `(SELECT COUNT(DISTINCT em.motif_id) FROM exercise_motifs em WHERE em.exercise_id = e.id AND em.motif_id IN (${placeholders})) AS overlap_cnt`
      );
      selectParams.push(...activePrimaryIds);
    }
    if (hasEmergentOverlap) {
      const placeholders = activeEmergentIds.map(() => '?').join(', ');
      selectExtras.push(
        `(SELECT COUNT(DISTINCT eem.motif_id) FROM exercise_emergent_motifs eem WHERE eem.exercise_id = e.id AND eem.motif_id IN (${placeholders})) AS emergent_overlap`
      );
      selectParams.push(...activeEmergentIds);
    }

    const orderBy = orderBySql(filter.sort, hasPrimaryOverlap, hasEmergentOverlap);
    const sql = `
      SELECT ${fields}${selectExtras.length ? `, ${selectExtras.join(', ')}` : ''}
      FROM exercises e
      WHERE ${whereSql}
      ORDER BY ${orderBy}
    `;
    // sql.js removes registered functions when exporting the database.
    if (filter.sort === 'random') {
      db.create_function('shuffle_key', shuffleKey);
      params.push(filter.shuffleSeed);
    }
    return { sql, bindings: [...selectParams, ...params] };
  }

  exportFens(filter: ExerciseFilter) {
    const { sql, bindings } = this.selection(filter, 'e.fen');
    const stmt = this.ensureDb().prepare(sql, bindings);
    const chunks: string[] = [];
    let text = '';
    try {
      while (stmt.step()) {
        text += stmt.get()[0] + '\n';
        if (text.length > 65536) { chunks.push(text); text = ''; }
      }
      return new Blob([...chunks, text], { type: 'text/plain' });
    } finally { stmt.free(); }
  }

  page(filter: ExerciseFilter, requested: number) {
    const ids = filter.selectedMotifs.filter(m => m.active && m.role !== 'emergent').map(m => m.id);
    const count = this.countForMotifs(filter, ids, filter.motifMatchMode);
    const start = Math.min(requested, Math.floor(Math.max(0, count - 1) / PAGE_SIZE) * PAGE_SIZE);
    return { count, start, rows: count ? this.queryExercises(filter, start) : [],
      hints: count ? [] : this.computeRelaxationHints(filter) };
  }

  queryExercises(filter: ExerciseFilter, offset = 0) {
    const { sql, bindings } = this.selection(filter, 'e.id, e.white, e.black, e.move_number, e.mover, e.classification');
    const stmt = this.ensureDb().prepare(sql + ' LIMIT ? OFFSET ?', [...bindings, PAGE_SIZE, offset]);
    const out = [];
    while (stmt.step()) {
      const [id, white, black, moveNumber, mover, classification] = stmt.get();
      out.push({ id: Number(id), white: String(white), black: String(black),
        moveNumber: Number(moveNumber), mover: String(mover), classification: String(classification) });
    }
    stmt.free();
    return out;
  }

  private countForMotifs(filter: ExerciseFilter, ids: string[], mode: 'all' | 'any'): number {
    const db = this.ensureDb();
    const { whereSql, params } = this.buildBaseWhere(filter, ids, mode);
    const stmt = db.prepare(`SELECT COUNT(*) FROM exercises e WHERE ${whereSql}`);
    stmt.bind(params);
    const count = stmt.step() ? Number(stmt.get()[0] ?? 0) : 0;
    stmt.free();
    return count;
  }

  /**
   * When an `A + B + C` motif combo yields 0 exact matches, compute 1-click motif-loosening
   * subsets (e.g. `A + C`, `A + B`, single motifs, or `Match ANY`) that DO have matches.
   */
  computeRelaxationHints(filter: ExerciseFilter): MotifRelaxationHint[] {
    const active = filter.selectedMotifs.filter(m => m.active && (m.role ?? 'primary') === 'primary');
    if (active.length === 0) return [];
    const hints: MotifRelaxationHint[] = [];

    // 1. Pairwise subsets when 3+ motifs are active
    if (filter.motifMatchMode === 'all' && active.length >= 3) {
      for (let skip = active.length - 1; skip >= 0; skip--) {
        const subset = active.filter((_, i) => i !== skip);
        const ids = subset.map(s => s.id);
        const cnt = this.countForMotifs(filter, ids, 'all');
        if (cnt > 0) {
          hints.push({
            label: subset.map(s => s.label).join(' + '),
            activeIds: ids,
            mode: 'all',
            count: cnt,
          });
        }
      }
    }

    // 2. Single motifs when 2+ motifs are active
    if (filter.motifMatchMode === 'all' && active.length >= 2) {
      for (const single of active) {
        const cnt = this.countForMotifs(filter, [single.id], 'all');
        if (cnt > 0) {
          hints.push({
            label: `Only "${single.label}"`,
            activeIds: [single.id],
            mode: 'all',
            count: cnt,
          });
        }
      }

      // 3. Match ANY of the selected motifs
      const anyCnt = this.countForMotifs(
        filter,
        active.map(a => a.id),
        'any'
      );
      if (anyCnt > 0) {
        hints.push({
          label: `Match ANY of these ${active.length} motifs`,
          activeIds: active.map(a => a.id),
          mode: 'any',
          count: anyCnt,
        });
      }
    }

    return hints.slice(0, 5);
  }
}

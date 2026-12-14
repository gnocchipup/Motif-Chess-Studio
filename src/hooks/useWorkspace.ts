import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { validUsername } from '../lib/identity';
import { createBook } from '../lib/polyglot';
import { downloadFile, parsePgnCollection, STARTER_PGN } from '../lib/pgn';
import { DEFAULT_USER, type BookRecord, type BotProfile, type UserProfile } from '../lib/types';
import type { History } from '../lib/lichessStats';
import {
  type BackupHandle, clearBackupHandle, defaultWorkspaceFromJson, exportWorkspace,
  importWorkspace, loadBackupHandle, loadUser, loadWorkspace, replaceWorkspace,
  saveBackupHandle, saveHistory, starterBots, updateProfile, watchProfile, writeBackupHandle,
  watchBackup, withBackupLock,
} from '../lib/storage';

type AutosaveState = { status: 'off' | 'on' | 'needs-permission' | 'error'; name: string; savedAt: string };
type PickerWindow = Window & { showDirectoryPicker?: () => Promise<FileSystemDirectoryHandle> };
type Workspace = ReturnType<typeof importWorkspace>;

/** The shipped library: 16 fitted v2 personalities and their Polyglot books (`public/defaults/workspace.json`). */
const DEFAULT_WORKSPACE_URL = `${import.meta.env.BASE_URL}defaults/workspace.json`;

let startup: Promise<Workspace> | null = null;
function loadOrSeed() {
  if (!startup) startup = (async () => {
    const saved = await loadWorkspace();
    // `initialized` is the only gate: an existing library is never replaced by a later release.
    if (saved.initialized) return saved;
    let library: { bots: BotProfile[]; books: BookRecord[] };
    try {
      const response = await fetch(DEFAULT_WORKSPACE_URL, { cache: 'force-cache' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      library = defaultWorkspaceFromJson(await response.text());
    } catch {
      const { games } = await parsePgnCollection(STARTER_PGN);
      const book = createBook(games, 'The Classic Collection', 18);
      library = { bots: starterBots(book.id), books: [book] };
    }
    // A failed write must reach the recovery screen, never trigger a second seed.
    if (!await replaceWorkspace(library.bots, library.books, DEFAULT_USER, 'seed')) return loadWorkspace();
    return { ...library, user: DEFAULT_USER };
  })().catch((error) => { startup = null; throw error; });
  return startup;
}

type Options = {
  showNotice: (message: string, error?: boolean) => void;
  onLibrary: (first?: BotProfile) => void;
  onRestore: () => void;
};

/** Owns browser persistence. The caller decides how to reset the board and editor. */
export function useWorkspace({ showNotice, onLibrary, onRestore }: Options) {
  const [bots, setBots] = useState<BotProfile[]>([]);
  const [books, setBooks] = useState<BookRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [user, setUser] = useState<UserProfile>(DEFAULT_USER);
  const [usernameDraft, setUsernameDraft] = useState(DEFAULT_USER.username);
  const [linkedBackup, setLinkedBackup] = useState<BackupHandle | null>(null);
  const [autosave, setAutosave] = useState<AutosaveState>({ status: 'off', name: '', savedAt: '' });
  const booksRef = useRef<BookRecord[]>([]);
  const botsRef = useRef<BotProfile[]>([]);
  const userRef = useRef<UserProfile>(DEFAULT_USER);
  booksRef.current = books;
  botsRef.current = bots;
  userRef.current = user;

  function publishProfile(next: UserProfile) {
    userRef.current = next;
    setUser(next);
  }

  async function saveStats(delta: History) {
    publishProfile(await saveHistory(delta));
  }

  function displayWorkspace({ bots, books, user }: Workspace) {
    botsRef.current = bots;
    booksRef.current = books;
    setBots(bots);
    setBooks(books);
    if (user) {
      publishProfile(user);
      setUsernameDraft(user.username);
    }
    onLibrary(bots[0]);
  }

  async function restore(workspace: Workspace) {
    await replaceWorkspace(workspace.bots, workspace.books, workspace.user);
    onRestore();
    displayWorkspace(workspace);
  }

  useEffect(() => {
    let active = true;
    // `html[data-ready]` is the boot signal the browser suites wait on. It is deliberately name-agnostic: the
    // first-run library is data (`public/defaults/workspace.json`), not a fixed set of starter personalities.
    const ready = () => { document.documentElement.dataset.ready = 'true'; };
    loadOrSeed().then((workspace) => {
      if (!active) return;
      displayWorkspace(workspace);
      setLoading(false);
      ready();
    }).catch(async () => {
      if (!active) return;
      const { games } = await parsePgnCollection(STARTER_PGN);
      const book = createBook(games, 'The Classic Collection', 18);
      const defaults = starterBots(book.id);
      if (!active) return;
      displayWorkspace({ bots: defaults, books: [book], user: null });
      setLoading(false);
      ready();
      showNotice('Could not load the workspace. Linked autosave is suspended. Restore a backup or reload before editing.', true);
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    // Never attach a writable backup to the temporary library shown after a failed boot.
    function refresh() {
      void loadOrSeed().then(() => withBackupLock(async () => {
        if (!active) return;
        const handle = await loadBackupHandle();
        const granted = await handle?.queryPermission?.({ mode: 'readwrite' }) === 'granted';
        if (!active) return;
        setLinkedBackup(handle);
        setAutosave({ status: !handle ? 'off' : granted ? 'on' : 'needs-permission', name: handle?.name ?? '', savedAt: '' });
      })).catch(() => {});
    }
    const unsubscribe = watchBackup(refresh);
    refresh();
    return () => { active = false; unsubscribe(); };
  }, []);

  useEffect(() => {
    if (loading || !linkedBackup || autosave.status === 'needs-permission') return;
    const timer = window.setTimeout(() => { void autosaveNow(linkedBackup); }, 900);
    return () => window.clearTimeout(timer);
  }, [bots, books, user, linkedBackup, loading]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => watchProfile(() => {
    loadUser().then(next => {
      const previous = userRef.current.username;
      publishProfile(next);
      setUsernameDraft(value => value === previous ? next.username : value);
    }).catch(() => showNotice('Could not refresh the player profile.', true));
  }), []);

  async function saveUsername() {
    const problem = validUsername(usernameDraft);
    if (problem) return showNotice(problem, true);
    try {
      const next = await updateProfile(current => ({ ...current, username: usernameDraft.trim() }));
      publishProfile(next);
      setUsernameDraft(next.username);
      showNotice(`Username set to ${next.username}.`);
    } catch { showNotice('Could not save the username.', true); }
  }

  async function autosaveNow(handle: BackupHandle) {
    try {
      await withBackupLock(async () => {
        // Timers and permission prompts can outlive an unlink or a change of file.
        const current = await loadBackupHandle();
        if (!current || !await handle.isSameEntry(current)) return;
        const snapshot = await loadWorkspace();
        if (!snapshot.initialized) throw new Error('Workspace unavailable.');
        const wrote = await writeBackupHandle(handle, exportWorkspace(snapshot.bots, snapshot.books, snapshot.user));
        setAutosave({ status: wrote ? 'on' : 'needs-permission', name: handle.name, savedAt: wrote ? new Date().toISOString() : '' });
      });
    } catch {
      setAutosave((current) => ({ ...current, status: 'error' }));
    }
  }

  async function allowAutosave() {
    if (!linkedBackup) return;
    if ((await linkedBackup.requestPermission?.({ mode: 'readwrite' })) !== 'granted') return showNotice('Autosave still needs permission to write the file.', true);
    await autosaveNow(linkedBackup);
  }

  async function linkBackupFile(kind: 'new' | 'existing') {
    const picker = window as unknown as {
      showSaveFilePicker?: (options: unknown) => Promise<BackupHandle>;
      showOpenFilePicker?: (options: unknown) => Promise<BackupHandle[]>;
    };
    const types = [{ description: 'Motif Studio backup', accept: { 'application/json': ['.json'] } }];
    try {
      let handle: BackupHandle;
      let imported: Workspace | undefined;
      if (kind === 'new') {
        if (!picker.showSaveFilePicker) return showNotice('Autosave needs Chrome or Edge on a secure page. Use Download backup instead.', true);
        handle = await picker.showSaveFilePicker({ suggestedName: 'motif-studio-backup.json', types });
        if ((await handle.requestPermission?.({ mode: 'readwrite' })) !== 'granted') return showNotice('Permission to write that file was not granted.', true);
      } else {
        if (!picker.showOpenFilePicker) return showNotice('Autosave needs Chrome or Edge on a secure page.', true);
        [handle] = await picker.showOpenFilePicker({ types, multiple: false });
        if ((await handle.requestPermission?.({ mode: 'readwrite' })) !== 'granted') return showNotice('Permission to write that file was not granted.', true);
        const file = await handle.getFile!();
        const workspace = importWorkspace(await file.text());
        if (!window.confirm(`Replace the library with ${workspace.bots.length} bots and ${workspace.books.length} books from ${file.name}, and autosave to it from now on?`)) return;
        imported = workspace;
      }
      await withBackupLock(async () => {
        if (await loadBackupHandle()) return showNotice('A backup is already linked. Unlink it before choosing another file.', true);
        if (imported) await restore(imported);
        else {
          const snapshot = await loadWorkspace();
          if (!snapshot.initialized || !await writeBackupHandle(handle, exportWorkspace(snapshot.bots, snapshot.books, snapshot.user))) {
            return showNotice('The file could not be written.', true);
          }
        }
        await saveBackupHandle(handle);
        setLinkedBackup(handle);
        setAutosave({ status: 'on', name: handle.name, savedAt: new Date().toISOString() });
        showNotice(`Autosave is on: every bot and rating change is written to ${handle.name}.`);
      });
    } catch (error) {
      if ((error as Error).name !== 'AbortError') showNotice(error instanceof Error ? error.message : 'Could not link the backup file.', true);
    }
  }

  async function unlinkBackup() {
    try {
      await withBackupLock(async () => {
        const current = await loadBackupHandle();
        if (current && (!linkedBackup || !await linkedBackup.isSameEntry(current))) {
          return showNotice('Another tab changed the backup file. Check the current link.', true);
        }
        await clearBackupHandle();
        setLinkedBackup(null);
        setAutosave({ status: 'off', name: '', savedAt: '' });
        showNotice('Autosave is off. The browser library is still saved.');
      });
    } catch { showNotice('Could not unlink the backup file.', true); }
  }

  function downloadBackup() {
    downloadFile(exportWorkspace(bots, books, user), `motif-studio-backup-${new Date().toISOString().slice(0, 10)}.json`, 'application/json');
    showNotice('Workspace backup downloaded. It includes bots and complete .bin books.');
  }

  async function backupToFolder() {
    const picker = (window as PickerWindow).showDirectoryPicker;
    if (!picker) return showNotice('Folder access requires Chrome or Edge on HTTPS. Download the JSON backup instead.', true);
    try {
      const folder = await picker();
      const handle = await folder.getFileHandle('motif-studio-backup.json', { create: true });
      const writable = await handle.createWritable();
      await writable.write(exportWorkspace(bots, books, user)); await writable.close();
      showNotice(`Backup saved in ${folder.name}/motif-studio-backup.json.`);
    } catch (error) { if ((error as Error).name !== 'AbortError') showNotice('Could not write to that folder.', true); }
  }

  async function loadBackup(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]; event.target.value = '';
    if (!file) return;
    try {
      const workspace = importWorkspace(await file.text());
      if (!window.confirm(`Replace the local library with ${workspace.bots.length} bots and ${workspace.books.length} books from this backup?`)) return;
      await restore(workspace);
      showNotice('Workspace restored from backup.');
    } catch (error) { showNotice(error instanceof Error ? error.message : 'Could not load backup.', true); }
  }

  return {
    bots, books, user, botsRef, booksRef, userRef, setBots, setBooks, publishProfile,
    loading, usernameDraft, setUsernameDraft, saveUsername, saveStats,
    autosave, linkedBackup, linkBackupFile, unlinkBackup, allowAutosave,
    downloadBackup, backupToFolder, loadBackup,
  };
}

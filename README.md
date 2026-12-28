# Motif Chess Studio

Play against chess bots that learn from real games, review the ideas behind a mistake, and practice the position where it happened. Motif runs in your browser. You can play, analyze, and build bots without an account or a backend.

## Getting started

In **Play a game**, choose one of 16 built-in bots, set your color and clock, then press **Start game**. For a quick pairing, **Random Match** picks a color and an opponent near your local rating. Click, tap, or drag to move. You can queue a premove during the bot’s turn.

To switch pages, hover or tap at the top center of the screen. With a keyboard, Tab to **Menu** and press Enter. Escape closes the menu.

## Long game

Start a game, then select **Long game** beside **Pause clocks**. The dark clock view works with any time control. Keep the tab visible on HTTPS or localhost and look for **Screen awake**. If the device declines the request, the header says **Screen may sleep**. Motif tries again when you return to the tab. **Exit** or Escape returns to the regular board with the clocks running. The regular **Keep screen awake** and **Auto-pause** settings still apply.

The Herald announces each new bot move using locally stored AI voice recordings. Use the slider to adjust the voice or set it to zero to keep just the piece sounds. The speaker button mutes both. The controls fade after five idle seconds. Tap or move the pointer to bring them back.

- **Board** shows the live position. It also appears for 30 seconds after the bot moves and stays open while you select, drag, or promote a piece.
- **Enter move** lets you choose a piece, destination file, and rank. For castling, enter the king’s destination. Choose the starting square if asked and the promotion piece last. The final tap plays the move.
- **Speak a move** opens the microphone on your turn. Say “Echo four”, “Knight F three”, “Bishop takes Charlie six”, or “Castle kingside”. You can include an origin, as in “Knight Alpha one to Bravo three”. Check the readback, then say “go” or “confirm” to play, or “back” to retry. You can also tap **Play** or **Try again**.

Speech recognition runs on your device. Use the browser’s local English (US) pack or choose **Download Vosk** for the optional English engine and model (about 47 MB). Your clock runs during setup. Allow microphone access when prompted. Each listen ends after one utterance, cancellation, loss of focus, or 30 seconds. Clearing site data can require another download.

## Review a game and practice a mistake

1. **Find the turning point.** After a game, choose **Analyze Game** for a depth 20 Stockfish review. Select a point on **Advantage** or a bar on **Move Times** to revisit that move. Copy or download the PGN to keep the game.
2. **Explore the position.** Choose **Open in Game analysis**, or load your own PGN under **Train → Game analysis**. Run **Analyze game** to compare the move played with the best line. Select a motif to highlight the squares behind it. **Game Story** and **Story Graph** show recurring themes even before analysis runs.
3. **Practice it.** Save an explained mistake to **Train → Position Motif DB**. Choose **Practice in Study** to play from the position before the mistake, or **Find similar** to look for related positions. **Train → PGN / FEN study** also accepts your own games and positions.

Blunders can carry two tags. **M** means a missed material win or forced mate. **L** means a material loss or allowing forced mate. A move can earn both tags or neither.

To build a collection from multiple games, open **Data & storage → Position Motif DB → Harvest PGN**. Stockfish checks candidate mistakes. Leaving the page stops the harvest. Wait for saving to finish before closing the tab.

## Build and test bots

- **Bots → Bot builder v2** learns how a player chooses among Stockfish’s candidate moves. Load PGNs or fetch games from Lichess or Chess.com, choose a player and sample size, then select **Build model v2**. Review the results on games held back from training and choose **Save bot**.
- **Bots → Opening books** lets you create a repertoire from PGNs or import Polyglot `.bin` files. Attach a book to a bot to guide its opening moves.
- **Bots → Tournament** runs round robins, gauntlets, and **Bot Arena**. Arena pairs bots with similar local ratings.

## Lichess and tactics

**Train → Tactics** freezes the board so you can visualize the continuation. **Plies back** sets how many half-moves you need to picture. Each setting has its own local rating. Guests can solve puzzles. With puzzle access enabled, Motif submits completed attempts to Lichess as unrated results. Skips and reveals stay local.

**Lichess Stats → Connect Lichess** lets you track blunders over time. **Pull games** checks up to 100 new games per time control (blitz, rapid, and classical). Games without Lichess analysis can take longer to review locally. If you stop an import, Motif keeps completed games.

Sign-in lasts for the current tab unless you select **Remember this device**. Use that option only on a private device. **Disconnect** removes the saved connection and keeps imported history.

## Back up your data

Your library lives in this browser on this site. **Save both the workspace JSON and the position database before clearing site data or switching browsers.**

| What to keep | Where to save it | How to restore it |
| --- | --- | --- |
| Profile, imported Lichess history, bots, ratings, and all opening books | **Data & storage → Download backup** | **Load backup JSON** replaces the workspace |
| Saved positions | **Data & storage → Position Motif DB → Manage database → Export SQLite** | **Merge from SQLite** adds positions. **Replace from SQLite** replaces the collection |
| Bots and their attached books | **Bot library → Save all** | **Load** merges bots into your library |
| One fitted model and its play settings, without a book | **Bot builder v2 → Share bot (.json)** | **Import bot**, then **Save bot** |

Workspace backups exclude Lichess credentials, tournament snapshots, study sessions, and interface preferences. Download any games or study sessions you want to keep separately.

Chrome and Edge can autosave the workspace to a linked JSON file. **Use existing backup** imports the file and links it. Autosave can overwrite external edits. **Unlink** stops autosave across tabs.

## Run locally

Use Node.js 22.12 or later and npm.

```sh
npm ci
npm run dev
```

Open the local URL printed by Vite. Use localhost or HTTPS for Lichess sign-in and file linking. Stockfish 19 Lite runs locally. Selecting **Stockfish 19 Full** in **Data & storage** downloads about 94 MB from unpkg. Engine analysis runs in the browser.

### Checks

```sh
npx tsc --noEmit
node --import tsx --test "tests/*.test.ts"
node --import tsx --test tests/long-game.test.mjs
node --import tsx tests/smoke.ts
node --import tsx tests/positions-scale.ts
```

For browser checks, keep Vite running on port 5173 and run these commands in another terminal.

```sh
npx playwright install chromium
node tests/browser.mjs
node tests/workspace-tabs.mjs
node tests/mobile-review.mjs
node tests/long-game.mjs
node tests/long-game-vosk.mjs
```

### Deployment

Run `npm run build` and `npm run preview` to check the production build. Publish the entire `dist/` folder, including `defaults/`, `pieces/`, and `voice/`. The [GitHub Pages workflow](.github/workflows/deploy.yml) deploys on pushes to `main` or by manual dispatch.

## Acknowledgements

Thanks to Arena AI, Google AI Studio, Claude Chat, ChatGPT Chat, Cline × DeepSeek, and Codex × Astra for helping bring Motif Chess Studio to life.

- Long game adapts Cadence Chess Bots’ clock view, move entry, local recognition, and Herald voice pack. The optional speech pack uses [vosk-browser 0.0.8](https://github.com/ccoreilly/vosk-browser) and [vosk-model-small-en-us-0.15](https://alphacephei.com/vosk/models). Keep the [Apache 2.0 license](public/voice/LICENSE.txt) and [third-party notices](public/voice/NOTICE.txt) with the distribution.
- [BinProp](https://github.com/oripress/BinProp) by Ori Press and Alexander Golubev for motif concepts and names.
- [Stockfish.js](https://github.com/nmrugg/stockfish.js) for browser analysis ([GPLv3](public/stockfish/Copying.txt)).
- [chess.js](https://github.com/jhlywa/chess.js), [GigaChess](https://github.com/itshak/gigachess) ([license](public/licenses/gigachess.txt)), and [Chess-Analysis-Lite](https://github.com/gnocchipup/Chess-Analysis-Lite) for chess rules, move generation, and material search.
- Lichess for its [puzzle database](https://database.lichess.org/#puzzles) (CC0) and [cburnett pieces](https://github.com/lichess-org/lila/tree/master/public/piece/cburnett).

# Motif Chess Studio

Play against chess bots that learn from real games, review the ideas behind a mistake, and practice the position where it happened. Motif runs in your browser. You can play, analyze, and build bots without an account or a backend.

## Getting started

In **Play a game**, choose one of 16 built-in bots, set your color and clock, then press **Start game**. For a quick pairing, **Random Match** picks a color and an opponent near your local rating. Click, tap, or drag to move. You can queue a premove during the bot’s turn.

To switch pages, hover or tap at the top center of the screen. With a keyboard, Tab to **Menu** and press Enter. Escape closes the menu.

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
node --import tsx tests/smoke.ts
node --import tsx tests/positions-scale.ts
```

For browser checks, keep Vite running on port 5173 and run these commands in another terminal.

```sh
npx playwright install chromium
node tests/browser.mjs
node tests/workspace-tabs.mjs
node tests/mobile-review.mjs
```

### Deployment

Run `npm run build` and `npm run preview` to check the production build. Publish the entire `dist/` folder, including `defaults/` and `pieces/`. The [GitHub Pages workflow](.github/workflows/deploy.yml) deploys on pushes to `main` or by manual dispatch.

## Acknowledgements

Thanks to Arena AI, Google AI Studio, Claude Chat, ChatGPT Chat, Cline × DeepSeek, and Codex × Astra for helping bring Motif Chess Studio to life.

- [BinProp](https://github.com/oripress/BinProp) by Ori Press and Alexander Golubev for motif concepts and names.
- [Stockfish.js](https://github.com/nmrugg/stockfish.js) for browser analysis ([GPLv3](public/stockfish/Copying.txt)).
- [chess.js](https://github.com/jhlywa/chess.js), [GigaChess](https://github.com/itshak/gigachess) ([license](public/licenses/gigachess.txt)), and [Chess-Analysis-Lite](https://github.com/gnocchipup/Chess-Analysis-Lite) for chess rules, move generation, and material search.
- Lichess for its [puzzle database](https://database.lichess.org/#puzzles) (CC0) and [cburnett pieces](https://github.com/lichess-org/lila/tree/master/public/piece/cburnett).

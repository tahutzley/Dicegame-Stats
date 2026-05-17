# Beer Die Stats

CSV-powered beer die analytics dashboard.

## Setup

**Requires: Node.js 18+**

```bash
npm install
npm run dev
```

Then open http://localhost:5173 in your browser.

## Project Structure

```
beer-die-stats/
├── index.html          # HTML entry point
├── vite.config.js      # Vite config (React plugin)
├── package.json
└── src/
    ├── main.jsx        # React root mount
    └── App.jsx         # All app logic and UI
```

All logic lives in `src/App.jsx` — single file, no external state libraries, no CSS files.

## How it works

Drop a CSV export from your beer die app onto the page. The parser reads:
- Player names from `gameState.teamA/B.players[0|1].name`
- Stats from `gameState.teamA/B.players[0|1].stats.*`
- Winner from `gameState.winner`

Only `status=completed` rows are processed. All computed stats derive directly from CSV values.

## Polishing with Claude Code

```bash
# Install Claude Code globally if not already installed
npm install -g @anthropic-ai/claude-code

# Run from the project root
cd beer-die-stats
claude
```

Useful prompts to get started:
- "Add a dark/light mode toggle"
- "Add a game log table showing each game with date, teams, and score"
- "Add player head-to-head comparison view"
- "Add charts for win rate over time using recharts"
- "Add a search/filter bar for player names"

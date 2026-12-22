# Repo Navigation & Token-Saving Workflow

This repository contains several large modules (`js/game.js`, `js/editor.js`, `js/prefabs.js`). **Do not read whole files or run broad greps first** when locating symbols, sections, or call sites.

## Fast Code-Graph Lookup

Use `tools/code-graph.mjs` (auto-rebuilds `docs/code-graph.json` and `docs/CODE_MAP.md` whenever source files change):

```bash
# 1. Overview of files, dependencies, and major section line ranges
cat docs/CODE_MAP.md

# 2. Fuzzy search functions, constants, sections, CSS/DOM IDs
node tools/code-graph.mjs find <term>

# 3. Exact line range, signature, enclosing section, callers & callees
node tools/code-graph.mjs symbol <name>

# 4. Find all call sites or section contents
node tools/code-graph.mjs callers <name>
node tools/code-graph.mjs section <term>
node tools/code-graph.mjs deps [file]

# 5. Manually rebuild after structural changes
node tools/code-graph.mjs build
```

Once `code-graph.mjs` gives you the exact `file:start-end` range, read only those specific lines.

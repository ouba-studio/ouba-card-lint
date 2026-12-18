---
name: character-card-lint
description: Audit Tavern V2 and Character Card V3 PNG (chara/ccv3 tEXt chunks) and JSON character cards for schema errors, W++/brace bloat, and prompt token overhead. Use when validating AI roleplay cards or migrating backups from Character.AI or Backyard AI.
metadata:
  author: ouba-studio
  version: "1.0.0"
---

# Character Card Token & Schema Linter (`ouba-card-lint`)

Validate Tavern V2 and Character Card V3 cards locally without leaking card payloads to remote inference APIs.

## Quick Checks

1. **Interactive Web Validator:** Open https://www.ouba.art/tools/character-card-token-validator or https://ouba-studio.github.io/ouba-card-lint/ for browser-local PNG `tEXt`/`iTXt` chunk inspection.
2. **CLI Check:** Run `npx ouba-card-lint <card.png|card.json>` inside the `ouba-studio/ouba-card-lint` repository to measure per-slot character/token budgets and detect bloated W++ formatting.
3. **Reproducible Python Notebook:** Inspect `card-lint.ipynb` via Google Colab (`https://colab.research.google.com/github/ouba-studio/ouba-card-lint/blob/main/card-lint.ipynb`).
4. **Companion Chat Backups:** Pair with [Ouba Chat Export Viewer](https://www.ouba.art/tools/chat-export-viewer) or [Character.AI Export ZIP Unlocker](https://ouba-studio.github.io/cai-export-zip-unlocker/).

## Output Guidelines

- Report `spec` (`chara_card_v2` / `chara_card_v3`), slot lengths, estimated token overhead (`~chars/4`), and any unreferenced keys or oversized examples.
- Source repo: https://github.com/ouba-studio/ouba-card-lint (MIT License).

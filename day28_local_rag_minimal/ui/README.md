# Day 28 minimal — chat UI + side panel

No React, no DSH web app, no build step. The page is served by
`@ilyalivingstone/dsh-day28-minimal-gateway` on `127.0.0.1:3096`.

## Files

| File | Role |
|---|---|
| `index.html` | Day27-like shell: header → `main#chat` + `aside#panel` → composer footer; body-level `#results-dialog` with the `<!-- SERVER_RENDER_RESULTS -->` marker |
| `app.js` | browser controller: chat streaming (`/agent/chat`, `/agent/cancel`), scenario buttons, cancel/clear, SSE `/events` + 1 s polling fallback, dialog open/close/focus, `#results-content`-only refresh |
| `table-render.js` | pure answer renderer from the additive `answers` model: summary table, variants table, computed «Вывод»; shared by browser and server-render |
| `server-render.mjs` | Node helper used by gateway `src/render.js`: injects the same dialog content/provenance into `GET /` |
| `styles.css` | Day27 dark chat/panel layout, compact dialog tables, drawer at <900 px, panel below chat on phones (<600 px), full-screen dialog |
| `test/` | real-report fixture + layout/modal/table/conclusion/parity tests |

## Data contract

`app.js` consumes only the gateway:

- `GET /day28-minimal/api/results?view=auto` → §7.8 model **plus** the additive
  `answers` block (contract §9). The UI never aggregates results itself and
  never contains result numbers.
- Summary table (`#summary-table`): four fixed rows (local/cloud × control/traps)
  and seven answer columns — context fit/budget, format+quotes, abstain/fabricated,
  retries/exhausted, correct/10, seconds.
- Variants table (`#variants-table`): `full`/`topk3`/`truncate`/`extractive`
  with only correct, lost vs full, gained vs full, status.
- `#conclusion[data-computed="true"]` is generated from
  `answers.conclusion` (`localEnough`, `cloudNeeded`, causes, profile,
  failures) and changes when the data changes.
- Missing values render as `n/a` / `—`; `partial`/`not_run` never becomes `0`.

## Results dialog

`#results-dialog` is a direct child of `<body>`. Open with «Результаты»,
close with × / Escape / backdrop. Focus goes to `#results-close` and returns to
`#open-results`; the page body does not scroll while open. Opening, closing or
updating the dialog never reloads the page, never touches `#messages`/the
composer draft and never cancels a run. Updates re-render only
`#results-content` and keep the dialog scroll position.

## Endpoints used

- `GET /events` — SSE `hello`, `run-start`, `item`, `progress`, `run-complete`,
  `run-cancelled`, `import`, `error` + agent lane `state/delta/done/cancelled/failure`.
- `POST /day28-minimal/api/runs {scenario}`; `POST /runs/{runId}/cancel`.
- `POST /clear` (live only, import preserved), `POST /import {force:true}`.
- Chat: `POST /agent/chat {text}`, `POST /agent/cancel`.

Cloud stays disabled unless `/status` (or `/scenarios`) reports the gate open;
imported cloud values are marked historical in the dialog provenance.

## Server render / no-JS

`ui/server-render.mjs` replaces `<!-- SERVER_RENDER_RESULTS -->` inside
`#results-content` and `<!-- SERVER_RENDER_PROVENANCE -->` in the dialog header,
sets `data-imported`, and throws if the mandatory marker is lost. Tables and
«Вывод» are in the HTML before `app.js`; `<noscript>` displays the dialog
statically. There is no second table implementation in `src/render.js`.

## Verify

```bash
cd day28_local_rag_minimal/ui
npm test                       # 19 UI tests (layout, modal, drawer, empty state, tables, conclusion, parity)
cd ..
npm test                       # 97 gateway tests
node scripts/check-syntax.mjs
node scripts/check-import.mjs  # imported values unchanged
node scripts/check-privacy.mjs
```

`ui/test/fixtures/build-imported-model.mjs` builds the real Day 28 report model
and attaches `answers` via the gateway's `buildAnswersView`, so UI tests render
the same compact contract as production.

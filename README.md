# mesh

Mesh is a visual meeting intelligence MVP inspired by the Context Map research report.

It turns pasted or uploaded meeting transcripts into:

- concise summaries
- decisions
- action items
- people, projects, topics, questions, and blockers
- an auto-selected diagram
- a connected context graph across meetings
- local semantic-style search

The current build is intentionally dependency-free so it runs in this repo without package installation. The product seams mirror the intended production stack:

- Gemini structured extraction -> `POST /api/extract` with local heuristic fallback
- tldraw renderer -> SVG board renderer
- Pinecone memory -> local searchable memory index
- Prisma/SQLite canonical store -> localStorage meeting store

## Run

No install step is required.

```bash
/Users/nicky/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node server.js
```

Then open:

```text
http://localhost:4173
```

You can also open `index.html` directly in a browser.

## Gemini Setup

The app works without credentials. When `GEMINI_API_KEY` is missing or the Gemini request fails, `POST /api/extract` returns the same normalized meeting shape using the built-in heuristic extractor.

To enable Gemini structured extraction:

```bash
cp .env.example .env
# Edit .env and set GEMINI_API_KEY.
/Users/nicky/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node server.js
```

The server loads `.env` directly, then uses native `fetch`, the Gemini `generateContent` REST endpoint, and structured JSON response instructions. No Gemini SDK or package install is needed.

## Demo Flow

1. Open the app.
2. Click `Load Demo`.
3. Choose the `Graph` view to see shared context across meetings.
4. Open a meeting and switch between `Notes` and `Diagram`.
5. Search for `pricing`, `CRM`, `migration`, or `risk`.
6. Paste a new transcript and click `Generate Context Map`.

## Test

Syntax-check the dependency-free app:

```bash
/Users/nicky/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node --check server.js
/Users/nicky/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node --check lib/config.js
/Users/nicky/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node --check lib/extraction.js
```

Run a no-key fallback extraction:

```bash
curl -s http://localhost:4173/api/extract \
  -H 'Content-Type: application/json' \
  -d '{"title":"Fallback Test","transcript":"Maya: Decision: ship the beta because customers asked. Leo: Action item: Maya owns launch note by Friday."}'
```

## Production Upgrade Path

The research report recommends Next.js, TypeScript, Prisma, tldraw, Gemini, Pinecone, LangGraph, and Zoom RTMS. This MVP keeps the same product behavior while avoiding setup friction.

Next upgrade steps:

1. Replace heuristic extraction with Gemini structured JSON outputs.
2. Persist canonical objects in Prisma + SQLite/Postgres.
3. Replace the SVG board with tldraw shapes and bindings.
4. Index transcript chunks, decisions, and entity cards in Pinecone.
5. Add LangGraph workers for extraction, diagram planning, KG updates, retrieval, and follow-up drafting.
6. Add Zoom RTMS as the live transcript ingestion path.

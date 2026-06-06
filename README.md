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
- grounded voice/Q&A with cited meeting context

The current build is intentionally dependency-free so it runs in this repo without package installation. The product seams mirror the intended production stack:

- Gemini structured extraction -> `scripts/app.js` extraction pipeline
- tldraw renderer -> SVG board renderer
- Pinecone memory -> local searchable memory index
- Prisma/SQLite canonical store -> localStorage meeting store
- Gemini grounded answers -> `/api/ask` with deterministic local retrieval fallback

## Run

```bash
/Users/nicky/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node server.js
```

Then open:

```text
http://localhost:4173
```

You can also open `index.html` directly in a browser.

## Gemini Ask Setup

The Ask panel works without credentials. With no `GEMINI_API_KEY`, `/api/ask` uses deterministic local retrieval over meeting summaries, decisions, actions, blockers, and transcript chunks, then returns cited source cards.

To try Gemini-grounded answering, set an API key before starting the server:

```bash
GEMINI_API_KEY=your_key_here /Users/nicky/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node server.js
```

Optional:

```bash
GEMINI_MODEL=gemini-2.5-flash
```

Browser speech synthesis is the reliable TTS path. Push-to-talk uses the browser Web Speech recognition API when available; typed questions remain the primary path in every browser.

## Demo Flow

1. Open the app.
2. Click `Load Demo`.
3. Choose the `Graph` view to see shared context across meetings.
4. Open a meeting and switch between `Notes` and `Diagram`.
5. Open `Search` and ask:
   - `What decisions did we make?`
   - `Who owns the CRM migration task?`
   - `What changed since pricing?`
6. Use `Speak Answer` to read the cited answer aloud, or hold `Hold to Talk` if speech recognition is available.
7. Search for `pricing`, `CRM`, `migration`, or `risk`.
8. Paste a new transcript and click `Generate Context Map`.

## Production Upgrade Path

The research report recommends Next.js, TypeScript, Prisma, tldraw, Gemini, Pinecone, LangGraph, and Zoom RTMS. This MVP keeps the same product behavior while avoiding setup friction.

Next upgrade steps:

1. Replace heuristic extraction with Gemini structured JSON outputs.
2. Persist canonical objects in Prisma + SQLite/Postgres.
3. Replace the SVG board with tldraw shapes and bindings.
4. Index transcript chunks, decisions, and entity cards in Pinecone.
5. Add LangGraph workers for extraction, diagram planning, KG updates, retrieval, and follow-up drafting.
6. Add Zoom RTMS as the live transcript ingestion path.

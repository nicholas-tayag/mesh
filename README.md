# Mesh

Mesh is a meeting companion that turns conversations into a shared picture of what happened: the key ideas, decisions, action items, people, and open questions.

## Why I built it

Important meeting context is often scattered across notes, chat messages, and individual memories. I built Mesh to make that context easier to revisit and connect across meetings, while keeping the app useful even when external services are unavailable.

## What you can try

- Load the demo meeting and explore its summary, diagram, and connected context.
- Search for topics, risks, projects, or owners across meeting memory.
- Paste a transcript and generate a structured context map.
- Try the Live view for spoken updates and a generated recap.

## Architecture

```mermaid
flowchart LR
    A[Transcript or live updates] --> B[Structured meeting context]
    B --> C[Summary, decisions, and actions]
    B --> D[Diagram and context graph]
    B --> E[Searchable meeting memory]
    F[AI services] -. optional .-> B
    G[Local fallbacks] --> B
```

## Run locally

No package installation is required.

```bash
node server.js
```

Open `http://localhost:4173`. The demo works without API credentials through local fallbacks. Optional Gemini and Pinecone integrations can be enabled with the variables in `.env.example`.

## Project status

Mesh is an actively evolving MVP focused on making meeting follow-through more visible and useful.

const STORE_KEY = "mesh.meetings.v1";

const state = {
  meetings: loadMeetings(),
  selectedMeetingId: null,
  activeView: "workspace",
  activeTab: "notes"
};

const els = {
  meetingList: document.querySelector("#meetingList"),
  meetingCount: document.querySelector("#meetingCount"),
  entityCount: document.querySelector("#entityCount"),
  pageTitle: document.querySelector("#pageTitle"),
  titleInput: document.querySelector("#meetingTitle"),
  transcriptInput: document.querySelector("#transcriptInput"),
  fileInput: document.querySelector("#fileInput"),
  generateButton: document.querySelector("#generateButton"),
  extractStatus: document.querySelector("#extractStatus"),
  loadDemoButton: document.querySelector("#loadDemoButton"),
  clearButton: document.querySelector("#clearButton"),
  detailTitle: document.querySelector("#detailTitle"),
  detailMeta: document.querySelector("#detailMeta"),
  notesTab: document.querySelector("#notesTab"),
  diagramTab: document.querySelector("#diagramTab"),
  jsonTab: document.querySelector("#jsonTab"),
  graphCanvas: document.querySelector("#graphCanvas"),
  searchInput: document.querySelector("#searchInput"),
  typeFilter: document.querySelector("#typeFilter"),
  searchResults: document.querySelector("#searchResults")
};

function loadMeetings() {
  try {
    return JSON.parse(localStorage.getItem(STORE_KEY) || "[]");
  } catch {
    return [];
  }
}

function saveMeetings() {
  localStorage.setItem(STORE_KEY, JSON.stringify(state.meetings));
}

function uid(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function sentenceCase(text) {
  const cleaned = text.trim().replace(/\s+/g, " ");
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

function splitTranscript(transcript) {
  return transcript
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((text, index) => {
      const match = text.match(/^([^:]{2,40}):\s*(.*)$/);
      return {
        id: uid("chunk"),
        index,
        speaker: match ? match[1].trim() : "Unknown",
        text: match ? match[2].trim() : text
      };
    });
}

function unique(values) {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

function extractNames(chunks) {
  const speakers = chunks.map((chunk) => chunk.speaker).filter((name) => name !== "Unknown");
  const ownerMatches = chunks.flatMap((chunk) =>
    [...chunk.text.matchAll(/\b(?:owner|owns|owned by)\s+([A-Z][a-z]+)\b/g)].map((match) => match[1])
  );
  return unique([...speakers, ...ownerMatches]).map((name) => ({ id: uid("person"), name, role: "Participant" }));
}

function extractTopics(chunks) {
  const explicit = chunks.flatMap((chunk) =>
    [...chunk.text.matchAll(/\bTopic:\s*([^.\n]+)/gi)].map((match) => match[1])
  );
  const inferred = chunks
    .filter((chunk) => /pricing|migration|crm|sales|customer|launch|project/i.test(chunk.text))
    .map((chunk) => {
      if (/pricing/i.test(chunk.text)) return "Pricing Strategy";
      if (/crm|migration/i.test(chunk.text)) return "CRM Migration";
      if (/sales/i.test(chunk.text)) return "Sales Operations";
      if (/customer/i.test(chunk.text)) return "Customer Migration";
      if (/launch/i.test(chunk.text)) return "Launch Readiness";
      if (/project/i.test(chunk.text)) return "Project Planning";
      return "";
    });
  return unique([...explicit.flatMap((topic) => topic.split(/\s+and\s+|,/i)), ...inferred]).map((name) => ({
    id: uid("topic"),
    name: sentenceCase(name)
  }));
}

function extractProjects(chunks) {
  const names = chunks.flatMap((chunk) =>
    [...chunk.text.matchAll(/\bProject\s+([A-Z][A-Za-z0-9-]+)/g)].map((match) => `Project ${match[1]}`)
  );
  return unique(names).map((name) => ({ id: uid("project"), name }));
}

function extractDecisions(chunks) {
  return chunks
    .filter((chunk) => /\bDecision:/i.test(chunk.text))
    .map((chunk) => {
      const text = chunk.text.replace(/^Decision:\s*/i, "");
      const [decision, rationale] = text.split(/\s+because\s+/i);
      return {
        id: uid("decision"),
        title: sentenceCase(decision),
        rationale: rationale ? sentenceCase(rationale) : "Captured from meeting transcript.",
        confidence: rationale ? 0.86 : 0.72,
        source: chunk.text
      };
    });
}

function extractActions(chunks) {
  return chunks
    .filter((chunk) => /action item|owner|owns|due|by (monday|tuesday|wednesday|thursday|friday|saturday|sunday)/i.test(chunk.text))
    .map((chunk) => {
      const owner = chunk.text.match(/\b([A-Z][a-z]+)\s+owns\b/)?.[1] || chunk.text.match(/\bOwner\s+([A-Z][a-z]+)\b/i)?.[1] || "Unassigned";
      const due = chunk.text.match(/\b(?:due|by)\s+([^.,]+)$/i)?.[1] || "No due date";
      return {
        id: uid("action"),
        title: sentenceCase(chunk.text.replace(/^Action item:\s*/i, "")),
        ownerName: owner,
        dueDateText: sentenceCase(due),
        status: "open"
      };
    });
}

function extractQuestions(chunks) {
  return chunks
    .filter((chunk) => /\bQuestion:|\?/.test(chunk.text))
    .map((chunk) => ({
      id: uid("question"),
      text: sentenceCase(chunk.text.replace(/^Question:\s*/i, ""))
    }));
}

function extractBlockers(chunks) {
  return chunks
    .filter((chunk) => /\bblocker|blocked|risk|dependency/i.test(chunk.text))
    .map((chunk) => ({
      id: uid("blocker"),
      text: sentenceCase(chunk.text.replace(/^Blocker:\s*/i, "")),
      severity: /risk|uncertain|not approved/i.test(chunk.text) ? "high" : "medium"
    }));
}

function summarize(chunks, decisions, actions, blockers) {
  const subjects = unique(chunks.flatMap((chunk) => chunk.text.match(/\b(Pricing Strategy|CRM Migration|Sales Operations|Customer Migration|Project Atlas)\b/gi) || []));
  const focus = subjects.length ? subjects.slice(0, 3).join(", ") : "the meeting";
  return `The meeting focused on ${focus}. The team captured ${decisions.length} decision${decisions.length === 1 ? "" : "s"}, ${actions.length} action item${actions.length === 1 ? "" : "s"}, and ${blockers.length} blocker${blockers.length === 1 ? "" : "s"} that should stay connected across future discussions.`;
}

function chooseDiagram(chunks, topics) {
  const text = chunks.map((chunk) => chunk.text).join(" ");
  if (/step|then|first|second|flowchart|sequential|import|export/i.test(text)) {
    return {
      shouldVisualize: true,
      visualizationType: "flowchart",
      confidence: 0.9,
      reason: "The transcript describes ordered work and dependencies, so a flowchart is clearer than notes alone.",
      suggestedTitle: "Meeting Flow"
    };
  }
  if (/compare|comparison|option|starter|pro|business/i.test(text)) {
    return {
      shouldVisualize: true,
      visualizationType: "comparison",
      confidence: 0.82,
      reason: "The discussion compares packaging options, so a comparison board makes the tradeoffs easier to scan.",
      suggestedTitle: "Options Board"
    };
  }
  if (topics.length > 1) {
    return {
      shouldVisualize: true,
      visualizationType: "relationship_map",
      confidence: 0.76,
      reason: "Multiple topics, owners, and blockers are connected across the meeting.",
      suggestedTitle: "Context Map"
    };
  }
  return {
    shouldVisualize: false,
    visualizationType: "relationship_map",
    confidence: 0.42,
    reason: "The transcript does not contain enough structure to require a visual.",
    suggestedTitle: "Context Map"
  };
}

function createEdges(meeting, people, topics, projects, decisions, actions, blockers) {
  const edges = [];
  for (const topic of topics) edges.push(edge(meeting.id, "meeting", topic.id, "topic", "discussed"));
  for (const project of projects) edges.push(edge(meeting.id, "meeting", project.id, "project", "covers"));
  for (const decision of decisions) edges.push(edge(meeting.id, "meeting", decision.id, "decision", "decided"));
  for (const blocker of blockers) edges.push(edge(meeting.id, "meeting", blocker.id, "blocker", "blocked_by"));
  for (const action of actions) {
    edges.push(edge(meeting.id, "meeting", action.id, "action", "created"));
    const owner = people.find((person) => person.name === action.ownerName);
    if (owner) edges.push(edge(owner.id, "person", action.id, "action", "owns"));
  }
  for (const person of people) edges.push(edge(person.id, "person", meeting.id, "meeting", "attended"));
  return edges;
}

function edge(sourceId, sourceType, targetId, targetType, relationType) {
  return { id: uid("edge"), sourceId, sourceType, targetId, targetType, relationType };
}

function planDiagram(meeting) {
  const nodes = [];
  const edges = [];
  if (meeting.diagramIntent.visualizationType === "flowchart") {
    const steps = meeting.chunks
      .filter((chunk) => /export|normalize|import|sandbox|production|approve|draft|review/i.test(chunk.text))
      .slice(0, 5);
    steps.forEach((chunk, index) => {
      nodes.push({
        id: `step_${index}`,
        label: chunk.text.replace(/^Action item:\s*/i, ""),
        kind: index === 0 ? "start" : index === steps.length - 1 ? "outcome" : "step",
        x: 120 + index * 220,
        y: 220
      });
      if (index > 0) edges.push({ source: `step_${index - 1}`, target: `step_${index}`, label: "then" });
    });
  } else if (meeting.diagramIntent.visualizationType === "comparison") {
    ["Starter", "Pro", "Business"].forEach((label, index) => {
      nodes.push({ id: `option_${index}`, label, kind: "option", x: 150 + index * 260, y: 170 });
    });
    meeting.decisions.slice(0, 3).forEach((decision, index) => {
      nodes.push({ id: `decision_${index}`, label: decision.title, kind: "decision", x: 150 + index * 260, y: 340 });
      edges.push({ source: `option_${Math.min(index, 2)}`, target: `decision_${index}`, label: "informs" });
    });
  } else {
    nodes.push({ id: "meeting", label: meeting.title, kind: "meeting", x: 520, y: 260 });
    meeting.topics.slice(0, 4).forEach((topic, index) => {
      const point = radialPoint(index, meeting.topics.length, 280, 520, 260);
      nodes.push({ id: topic.id, label: topic.name, kind: "topic", x: point.x, y: point.y });
      edges.push({ source: "meeting", target: topic.id, label: "topic" });
    });
    meeting.people.slice(0, 4).forEach((person, index) => {
      const point = radialPoint(index + 4, 8, 210, 520, 260);
      nodes.push({ id: person.id, label: person.name, kind: "person", x: point.x, y: point.y });
      edges.push({ source: person.id, target: "meeting", label: "attended" });
    });
  }
  return {
    title: meeting.diagramIntent.suggestedTitle,
    type: meeting.diagramIntent.visualizationType,
    nodes,
    edges,
    annotations: meeting.blockers.slice(0, 2).map((blocker, index) => ({
      id: blocker.id,
      text: blocker.text,
      x: 70,
      y: 430 + index * 72
    }))
  };
}

function radialPoint(index, total, radius, cx, cy) {
  const angle = (Math.PI * 2 * index) / Math.max(total, 1) - Math.PI / 2;
  return { x: cx + Math.cos(angle) * radius, y: cy + Math.sin(angle) * radius };
}

function ingestMeeting(title, transcript) {
  addMeeting(buildLocalMeeting(title, transcript));
}

function buildLocalMeeting(title, transcript) {
  const chunks = splitTranscript(transcript);
  const people = extractNames(chunks);
  const topics = extractTopics(chunks);
  const projects = extractProjects(chunks);
  const decisions = extractDecisions(chunks);
  const actions = extractActions(chunks);
  const questions = extractQuestions(chunks);
  const blockers = extractBlockers(chunks);
  const meeting = {
    id: uid("meeting"),
    title: title || `Meeting ${state.meetings.length + 1}`,
    createdAt: new Date().toISOString(),
    chunks,
    people,
    topics,
    projects,
    decisions,
    actions,
    questions,
    blockers,
    diagramIntent: chooseDiagram(chunks, topics)
  };
  meeting.summary = summarize(chunks, decisions, actions, blockers);
  meeting.edges = createEdges(meeting, people, topics, projects, decisions, actions, blockers);
  meeting.diagram = planDiagram(meeting);
  return meeting;
}

function addMeeting(meeting) {
  ensureRenderableMeeting(meeting);
  state.meetings.unshift(meeting);
  state.selectedMeetingId = meeting.id;
  saveMeetings();
  render();
}

function ensureRenderableMeeting(meeting) {
  meeting.id ||= uid("meeting");
  meeting.createdAt ||= new Date().toISOString();
  meeting.chunks ||= [];
  meeting.people ||= [];
  meeting.topics ||= [];
  meeting.projects ||= [];
  meeting.decisions ||= [];
  meeting.actions ||= [];
  meeting.questions ||= [];
  meeting.blockers ||= [];
  meeting.keyTakeaways ||= [];
  meeting.entityEdges ||= [];
  meeting.summary ||= summarize(meeting.chunks, meeting.decisions, meeting.actions, meeting.blockers);
  meeting.diagramIntent ||= chooseDiagram(meeting.chunks, meeting.topics);
  meeting.edges ||= createEdges(meeting, meeting.people, meeting.topics, meeting.projects, meeting.decisions, meeting.actions, meeting.blockers);
  meeting.diagram ||= planDiagram(meeting);
}

function currentMeeting() {
  return state.meetings.find((meeting) => meeting.id === state.selectedMeetingId) || state.meetings[0] || null;
}

function render() {
  if (!state.selectedMeetingId && state.meetings[0]) state.selectedMeetingId = state.meetings[0].id;
  renderCounts();
  renderMeetingList();
  renderViews();
  renderMeetingDetail();
  renderGraph();
  renderSearch();
}

function renderCounts() {
  const entityTotal = state.meetings.reduce(
    (sum, meeting) => sum + meeting.people.length + meeting.topics.length + meeting.projects.length + meeting.decisions.length + meeting.actions.length + meeting.blockers.length,
    0
  );
  els.meetingCount.textContent = `${state.meetings.length} meeting${state.meetings.length === 1 ? "" : "s"}`;
  els.entityCount.textContent = `${entityTotal} entities`;
}

function renderMeetingList() {
  if (!state.meetings.length) {
    els.meetingList.innerHTML = `<small>No meetings yet.</small>`;
    return;
  }
  els.meetingList.innerHTML = state.meetings
    .map(
      (meeting) => `<button class="${meeting.id === state.selectedMeetingId ? "active" : ""}" data-meeting-id="${meeting.id}">
        <strong>${escapeHtml(meeting.title)}</strong>
        <small>${meeting.topics.map((topic) => topic.name).slice(0, 2).join(", ") || "Transcript meeting"}</small>
      </button>`
    )
    .join("");
}

function renderViews() {
  document.querySelectorAll(".view").forEach((view) => view.classList.toggle("active", view.id === `${state.activeView}View`));
  document.querySelectorAll(".nav-item").forEach((button) => button.classList.toggle("active", button.dataset.view === state.activeView));
  const titles = { workspace: "Context Map Workspace", graph: "Connected Context Graph", search: "Meeting Memory Search" };
  els.pageTitle.textContent = titles[state.activeView];
}

function renderMeetingDetail() {
  const meeting = currentMeeting();
  document.querySelectorAll(".segment").forEach((button) => button.classList.toggle("active", button.dataset.tab === state.activeTab));
  document.querySelectorAll(".tab").forEach((tab) => tab.classList.toggle("active", tab.id === `${state.activeTab}Tab`));
  if (!meeting) {
    els.detailTitle.textContent = "No meeting selected";
    els.detailMeta.textContent = "Load demo data or create a meeting to begin.";
    els.notesTab.innerHTML = document.querySelector("#emptyStateTemplate").innerHTML;
    els.diagramTab.innerHTML = document.querySelector("#emptyStateTemplate").innerHTML;
    els.jsonTab.textContent = "";
    return;
  }
  els.detailTitle.textContent = meeting.title;
  els.detailMeta.textContent = `${meeting.chunks.length} chunks · ${meeting.decisions.length} decisions · ${meeting.actions.length} actions`;
  els.notesTab.innerHTML = notesHtml(meeting);
  els.diagramTab.innerHTML = diagramHtml(meeting);
  els.jsonTab.textContent = JSON.stringify(meeting, null, 2);
}

function notesHtml(meeting) {
  return `
    <p class="summary-block">${escapeHtml(meeting.summary)}</p>
    <div class="card-grid">
      ${listCard("Decisions", meeting.decisions.map((item) => `${item.title} (${Math.round(item.confidence * 100)}% confidence)`))}
      ${listCard("Action Items", meeting.actions.map((item) => `${item.ownerName}: ${item.title} · ${item.dueDateText}`))}
      ${listCard("Blockers", meeting.blockers.map((item) => `${item.severity}: ${item.text}`))}
      ${listCard("Questions", meeting.questions.map((item) => item.text))}
    </div>
    <div class="info-card" style="margin-top:12px">
      <h4>Entities</h4>
      <div class="chip-row">
        ${[...meeting.people, ...meeting.projects, ...meeting.topics].map((item) => `<span class="chip">${escapeHtml(item.name)}</span>`).join("")}
      </div>
    </div>
  `;
}

function listCard(title, items) {
  return `<article class="info-card">
    <h4>${title}</h4>
    ${items.length ? `<ul>${items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>` : `<p>None captured.</p>`}
  </article>`;
}

function diagramHtml(meeting) {
  if (!meeting.diagramIntent.shouldVisualize) {
    return `<div class="empty-state"><h4>No visual generated</h4><p>${escapeHtml(meeting.diagramIntent.reason)}</p></div>`;
  }
  return `<div class="diagram-wrap">
    <div class="why-box"><strong>Why this visual?</strong> ${escapeHtml(meeting.diagramIntent.reason)}</div>
    ${renderBoard(meeting.diagram)}
  </div>`;
}

function renderBoard(diagram) {
  const nodeMap = Object.fromEntries(diagram.nodes.map((node) => [node.id, node]));
  const edges = diagram.edges
    .map((edgeItem) => {
      const source = nodeMap[edgeItem.source];
      const target = nodeMap[edgeItem.target];
      if (!source || !target) return "";
      return `<line x1="${source.x}" y1="${source.y}" x2="${target.x}" y2="${target.y}" stroke="#7c8a99" stroke-width="2" marker-end="url(#arrow)" />
        <text x="${(source.x + target.x) / 2}" y="${(source.y + target.y) / 2 - 8}" text-anchor="middle" fill="#64717f" font-size="12">${escapeHtml(edgeItem.label)}</text>`;
    })
    .join("");
  const nodes = diagram.nodes
    .map((node) => {
      const color = node.kind === "decision" ? "#dff7ea" : node.kind === "person" ? "#e8efff" : node.kind === "topic" ? "#fff2d6" : node.kind === "outcome" ? "#e9f8fa" : "#ffffff";
      return `<g>
        <rect x="${node.x - 86}" y="${node.y - 38}" width="172" height="76" rx="8" fill="${color}" stroke="#2f3b46" stroke-width="1.5" />
        <text x="${node.x}" y="${node.y - 6}" text-anchor="middle" fill="#1d2329" font-size="13" font-weight="700">${wrapSvgText(node.label, node.x, node.y)}</text>
      </g>`;
    })
    .join("");
  const annotations = diagram.annotations
    .map(
      (annotation) => `<g>
        <rect x="${annotation.x}" y="${annotation.y}" width="260" height="54" rx="8" fill="#fff8e8" stroke="#a46000" />
        <text x="${annotation.x + 130}" y="${annotation.y + 22}" text-anchor="middle" fill="#614000" font-size="12">${wrapSvgText(annotation.text, annotation.x + 130, annotation.y + 22, 28)}</text>
      </g>`
    )
    .join("");
  return `<svg class="board" viewBox="0 0 1120 620" role="img" aria-label="${escapeHtml(diagram.title)}">
    <defs>
      <marker id="arrow" markerWidth="10" markerHeight="10" refX="8" refY="3" orient="auto" markerUnits="strokeWidth">
        <path d="M0,0 L0,6 L9,3 z" fill="#7c8a99" />
      </marker>
    </defs>
    <text x="38" y="48" fill="#1d2329" font-size="24" font-weight="800">${escapeHtml(diagram.title)}</text>
    ${edges}
    ${nodes}
    ${annotations}
  </svg>`;
}

function wrapSvgText(text, x, y, maxChars = 22) {
  const words = escapeHtml(text).split(" ");
  const lines = [];
  let line = "";
  for (const word of words) {
    if (`${line} ${word}`.trim().length > maxChars) {
      lines.push(line.trim());
      line = word;
    } else {
      line = `${line} ${word}`;
    }
  }
  if (line) lines.push(line.trim());
  return lines
    .slice(0, 3)
    .map((lineText, index) => `<tspan x="${x}" dy="${index === 0 ? 0 : 16}">${lineText}</tspan>`)
    .join("");
}

function renderGraph() {
  if (!state.meetings.length) {
    els.graphCanvas.innerHTML = document.querySelector("#emptyStateTemplate").innerHTML;
    return;
  }
  const graph = buildGraph();
  const nodeMap = Object.fromEntries(graph.nodes.map((node) => [node.id, node]));
  const edgeSvg = graph.edges
    .map((edgeItem) => {
      const source = nodeMap[edgeItem.sourceId];
      const target = nodeMap[edgeItem.targetId];
      if (!source || !target) return "";
      return `<line x1="${source.x}" y1="${source.y}" x2="${target.x}" y2="${target.y}" stroke="#b3bec9" stroke-width="1.5" />`;
    })
    .join("");
  const nodeSvg = graph.nodes
    .map((node) => {
      const fill = { meeting: "#e8efff", person: "#e9f8fa", topic: "#fff2d6", decision: "#dff7ea", blocker: "#ffe9e7", project: "#f0ecff", diagram: "#eef2f5" }[node.type] || "#fff";
      return `<g>
        <circle cx="${node.x}" cy="${node.y}" r="${node.type === "meeting" ? 42 : 32}" fill="${fill}" stroke="#2f3b46" />
        <text x="${node.x}" y="${node.y + 4}" text-anchor="middle" fill="#1d2329" font-size="11" font-weight="700">${escapeHtml(shortLabel(node.label))}</text>
      </g>`;
    })
    .join("");
  els.graphCanvas.innerHTML = `<svg viewBox="0 0 1120 680" role="img" aria-label="Context graph">${edgeSvg}${nodeSvg}</svg>`;
}

function buildGraph() {
  const nodes = [];
  const edges = [];
  const byKey = new Map();
  state.meetings.forEach((meeting, meetingIndex) => {
    const angle = (Math.PI * 2 * meetingIndex) / Math.max(state.meetings.length, 1) - Math.PI / 2;
    nodes.push({ id: meeting.id, type: "meeting", label: meeting.title, x: 560 + Math.cos(angle) * 110, y: 330 + Math.sin(angle) * 90 });
    const all = [
      ...meeting.people.map((item) => ({ ...item, type: "person" })),
      ...meeting.projects.map((item) => ({ ...item, type: "project" })),
      ...meeting.topics.map((item) => ({ ...item, type: "topic" })),
      ...meeting.decisions.map((item) => ({ ...item, type: "decision", name: item.title })),
      ...meeting.blockers.map((item) => ({ ...item, type: "blocker", name: item.text })),
      { id: `${meeting.id}_diagram`, type: "diagram", name: meeting.diagram.title }
    ];
    all.forEach((item) => {
      const key = `${item.type}:${item.name.toLowerCase()}`;
      if (!byKey.has(key)) {
        const point = radialPoint(byKey.size, 18, 265, 560, 330);
        byKey.set(key, { id: key, type: item.type, label: item.name, x: point.x, y: point.y });
        nodes.push(byKey.get(key));
      }
      edges.push({ sourceId: meeting.id, targetId: byKey.get(key).id });
    });
  });
  return { nodes, edges };
}

function shortLabel(label) {
  return label.length > 20 ? `${label.slice(0, 18)}...` : label;
}

function renderSearch() {
  const query = els.searchInput.value.trim().toLowerCase();
  const type = els.typeFilter.value;
  const docs = buildMemoryDocs();
  const filtered = docs
    .map((doc) => ({ ...doc, score: scoreDoc(doc, query) }))
    .filter((doc) => (type === "all" || doc.type === type) && (!query || doc.score > 0))
    .sort((a, b) => b.score - a.score)
    .slice(0, 20);
  if (!state.meetings.length) {
    els.searchResults.innerHTML = document.querySelector("#emptyStateTemplate").innerHTML;
    return;
  }
  if (!filtered.length) {
    els.searchResults.innerHTML = `<div class="empty-state"><h4>No matches</h4><p>Try a topic, owner, decision, or blocker.</p></div>`;
    return;
  }
  els.searchResults.innerHTML = filtered
    .map(
      (doc) => `<article class="result-card">
        <strong>${escapeHtml(doc.title)}</strong>
        <p>${escapeHtml(doc.text)}</p>
        <span class="chip">${escapeHtml(doc.type)} · ${escapeHtml(doc.meetingTitle)}</span>
      </article>`
    )
    .join("");
}

function buildMemoryDocs() {
  return state.meetings.flatMap((meeting) => [
    { type: "summary", title: "Summary", text: meeting.summary, meetingTitle: meeting.title },
    ...meeting.decisions.map((item) => ({ type: "decision", title: item.title, text: item.rationale, meetingTitle: meeting.title })),
    ...meeting.actions.map((item) => ({ type: "action", title: item.title, text: `${item.ownerName} · ${item.dueDateText}`, meetingTitle: meeting.title })),
    ...meeting.topics.map((item) => ({ type: "topic", title: item.name, text: meeting.summary, meetingTitle: meeting.title })),
    ...meeting.chunks.map((item) => ({ type: "chunk", title: item.speaker, text: item.text, meetingTitle: meeting.title }))
  ]);
}

function scoreDoc(doc, query) {
  if (!query) return 1;
  const haystack = `${doc.title} ${doc.text} ${doc.meetingTitle}`.toLowerCase();
  return query
    .split(/\s+/)
    .filter(Boolean)
    .reduce((score, term) => score + (haystack.includes(term) ? 1 : 0), 0);
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

document.addEventListener("click", (event) => {
  const nav = event.target.closest(".nav-item");
  if (nav) {
    state.activeView = nav.dataset.view;
    render();
  }
  const meetingButton = event.target.closest("[data-meeting-id]");
  if (meetingButton) {
    state.selectedMeetingId = meetingButton.dataset.meetingId;
    state.activeView = "workspace";
    render();
  }
  const segment = event.target.closest(".segment");
  if (segment) {
    state.activeTab = segment.dataset.tab;
    render();
  }
});

async function generateMeeting() {
  const transcript = els.transcriptInput.value.trim();
  if (!transcript) {
    els.transcriptInput.focus();
    return;
  }
  const title = els.titleInput.value.trim();
  const originalLabel = els.generateButton.textContent;
  els.generateButton.disabled = true;
  els.generateButton.textContent = "Generating...";
  setExtractionStatus("loading", "Extracting meeting structure...");

  try {
    const response = await fetch("/api/extract", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title, transcript })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Extraction request failed.");
    addMeeting(data.meeting);
    const statusText = data.extraction?.fallback
      ? `Generated with heuristic fallback. ${data.extraction.reason || ""}`.trim()
      : `Generated with Gemini${data.extraction?.model ? ` (${data.extraction.model})` : ""}.`;
    setExtractionStatus(data.extraction?.fallback ? "fallback" : "success", statusText);
  } catch (error) {
    addMeeting(buildLocalMeeting(title, transcript));
    setExtractionStatus("fallback", `Generated locally because the extraction API was unavailable. ${error.message}`);
  } finally {
    els.titleInput.value = "";
    els.transcriptInput.value = "";
    els.generateButton.disabled = false;
    els.generateButton.textContent = originalLabel;
  }
}

function setExtractionStatus(kind, message) {
  els.extractStatus.className = `extract-status ${kind === "error" || kind === "fallback" ? kind : ""}`;
  els.extractStatus.textContent = message || "";
}

els.generateButton.addEventListener("click", generateMeeting);

els.fileInput.addEventListener("change", async () => {
  const file = els.fileInput.files[0];
  if (!file) return;
  els.titleInput.value = file.name.replace(/\.(txt|md)$/i, "");
  els.transcriptInput.value = await file.text();
});

els.loadDemoButton.addEventListener("click", () => {
  state.meetings = [];
  window.MESH_DEMO_TRANSCRIPTS.forEach((demo) => ingestMeeting(demo.title, demo.transcript));
  state.selectedMeetingId = state.meetings[0]?.id || null;
  saveMeetings();
  render();
});

els.clearButton.addEventListener("click", () => {
  state.meetings = [];
  state.selectedMeetingId = null;
  saveMeetings();
  render();
});

els.searchInput.addEventListener("input", renderSearch);
els.typeFilter.addEventListener("change", renderSearch);

render();

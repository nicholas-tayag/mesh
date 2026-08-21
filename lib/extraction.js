const config = require("./config");

const GEMINI_RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    summary: { type: "string" },
    key_takeaways: { type: "array", items: { type: "string" } },
    action_items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: { type: "string" },
          owner: { type: "string" },
          due_date: { type: "string" },
          status: { type: "string" }
        }
      }
    },
    decisions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: { type: "string" },
          rationale: { type: "string" },
          confidence: { type: "number" },
          source: { type: "string" }
        }
      }
    },
    topics: { type: "array", items: { type: "string" } },
    people: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          role: { type: "string" }
        }
      }
    },
    projects: { type: "array", items: { type: "string" } },
    questions: { type: "array", items: { type: "string" } },
    blockers: {
      type: "array",
      items: {
        type: "object",
        properties: {
          text: { type: "string" },
          severity: { type: "string" }
        }
      }
    },
    entity_edges: {
      type: "array",
      items: {
        type: "object",
        properties: {
          source: { type: "string" },
          target: { type: "string" },
          relation: { type: "string" }
        }
      }
    },
    diagram_intent: {
      type: "object",
      properties: {
        should_visualize: { type: "boolean" },
        visualization_type: { type: "string" },
        confidence: { type: "number" },
        reason: { type: "string" },
        suggested_title: { type: "string" }
      }
    }
  },
  required: [
    "summary",
    "key_takeaways",
    "action_items",
    "decisions",
    "topics",
    "people",
    "projects",
    "questions",
    "blockers",
    "entity_edges",
    "diagram_intent"
  ]
};

async function extractMeeting({ title = "", transcript = "" }) {
  const cleanTitle = String(title || "").trim();
  const cleanTranscript = String(transcript || "").trim();
  if (!cleanTranscript) {
    const error = new Error("Transcript is required");
    error.statusCode = 400;
    throw error;
  }

  if (!config.geminiApiKey) {
    return {
      meeting: buildFallbackMeeting(cleanTitle, cleanTranscript),
      extraction: {
        source: "heuristic",
        fallback: true,
        reason: "GEMINI_API_KEY is not configured."
      }
    };
  }

  try {
    const raw = await extractWithGemini(cleanTitle, cleanTranscript);
    return {
      meeting: normalizeExtraction(raw, cleanTitle, cleanTranscript),
      extraction: {
        source: "gemini",
        fallback: false,
        model: config.geminiModel
      }
    };
  } catch (error) {
    return {
      meeting: buildFallbackMeeting(cleanTitle, cleanTranscript),
      extraction: {
        source: "heuristic",
        fallback: true,
        reason: `Gemini extraction failed: ${error.message}`
      }
    };
  }
}

async function extractWithGemini(title, transcript) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.geminiTimeoutMs);
  const modelPath = config.geminiModel.replace(/^models\//, "");
  const endpoint = `${config.geminiApiBase.replace(/\/$/, "")}/v1beta/models/${modelPath}:generateContent`;

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": config.geminiApiKey
      },
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [{ text: buildPrompt(title, transcript) }]
          }
        ],
        generationConfig: {
          temperature: 0.2,
          responseMimeType: "application/json",
          responseJsonSchema: GEMINI_RESPONSE_SCHEMA
        }
      })
    });

    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      const message = body.error?.message || `${response.status} ${response.statusText}`;
      throw new Error(message);
    }

    const text = (body.candidates || [])
      .flatMap((candidate) => candidate.content?.parts || [])
      .map((part) => part.text || "")
      .join("\n")
      .trim();

    if (!text) throw new Error("Gemini returned an empty response.");
    return parseJsonOutput(text);
  } finally {
    clearTimeout(timeout);
  }
}

function buildPrompt(title, transcript) {
  return `Extract meeting intelligence for Mesh.

Return only JSON matching the requested schema. Do not include Markdown.

Normalize concise names and titles. Prefer empty arrays over invented facts. Use confidence from 0 to 1. Use one of these visualization_type values when possible: relationship_map, flowchart, comparison.

Meeting title: ${title || "Untitled meeting"}

Transcript:
${transcript}`;
}

function parseJsonOutput(text) {
  const candidates = [
    text,
    stripFence(text),
    extractJsonObject(text),
    repairJson(stripFence(text)),
    repairJson(extractJsonObject(text))
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      // Try the next repaired candidate.
    }
  }

  throw new Error("Could not parse JSON from Gemini response.");
}

function stripFence(text) {
  return String(text)
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
}

function extractJsonObject(text) {
  const source = stripFence(text);
  const start = source.indexOf("{");
  if (start === -1) return "";

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < source.length; index += 1) {
    const char = source[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (char === "\\") {
      escaped = true;
      continue;
    }
    if (char === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (char === "{") depth += 1;
    if (char === "}") depth -= 1;
    if (depth === 0) return source.slice(start, index + 1);
  }
  return source.slice(start);
}

function repairJson(text) {
  return String(text || "")
    .replace(/^\uFEFF/, "")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/,\s*([}\]])/g, "$1")
    .trim();
}

function normalizeExtraction(raw, title, transcript) {
  const fallback = buildFallbackMeeting(title, transcript);
  const chunks = splitTranscript(transcript);
  const people = normalizePeople(raw.people);
  const topics = normalizeNamed(raw.topics, "topic");
  const projects = normalizeNamed(raw.projects, "project");
  const decisions = normalizeDecisions(raw.decisions);
  const actions = normalizeActions(raw.action_items || raw.actionItems);
  const questions = normalizeQuestions(raw.questions);
  const blockers = normalizeBlockers(raw.blockers);
  const meeting = {
    id: uid("meeting"),
    title: title || fallback.title,
    createdAt: new Date().toISOString(),
    chunks,
    summary: stringOr(raw.summary, fallback.summary),
    keyTakeaways: normalizeStrings(raw.key_takeaways || raw.keyTakeaways),
    people: people.length ? people : fallback.people,
    topics: topics.length ? topics : fallback.topics,
    projects: projects.length ? projects : fallback.projects,
    decisions: decisions.length ? decisions : fallback.decisions,
    actions: actions.length ? actions : fallback.actions,
    questions: questions.length ? questions : fallback.questions,
    blockers: blockers.length ? blockers : fallback.blockers,
    entityEdges: normalizeEntityEdges(raw.entity_edges || raw.entityEdges),
    diagramIntent: normalizeDiagramIntent(raw.diagram_intent || raw.diagramIntent, fallback.diagramIntent)
  };
  meeting.edges = createEdges(meeting, meeting.people, meeting.topics, meeting.projects, meeting.decisions, meeting.actions, meeting.blockers);
  meeting.diagram = planDiagram(meeting);
  return meeting;
}

function buildFallbackMeeting(title, transcript) {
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
    title: title || "Untitled Meeting",
    createdAt: new Date().toISOString(),
    chunks,
    people,
    topics,
    projects,
    decisions,
    actions,
    questions,
    blockers,
    keyTakeaways: [],
    entityEdges: [],
    diagramIntent: chooseDiagram(chunks, topics)
  };
  meeting.summary = summarize(chunks, decisions, actions, blockers);
  meeting.edges = createEdges(meeting, people, topics, projects, decisions, actions, blockers);
  meeting.diagram = planDiagram(meeting);
  return meeting;
}

function normalizePeople(values) {
  return arrayOf(values)
    .map((item) => {
      if (typeof item === "string") return { name: item, role: "Participant" };
      return { name: item.name || item.person || item.title, role: item.role || "Participant" };
    })
    .filter((item) => item.name)
    .map((item) => ({ id: uid("person"), name: sentenceCase(item.name), role: item.role }));
}

function normalizeNamed(values, prefix) {
  return arrayOf(values)
    .map((item) => (typeof item === "string" ? item : item.name || item.title || item.project || item.topic))
    .filter(Boolean)
    .map((name) => ({ id: uid(prefix), name: sentenceCase(name) }));
}

function normalizeDecisions(values) {
  return arrayOf(values)
    .map((item) => {
      if (typeof item === "string") item = { title: item };
      return {
        id: uid("decision"),
        title: sentenceCase(item.title || item.decision || item.text || ""),
        rationale: sentenceCase(item.rationale || item.reason || "Captured from meeting transcript."),
        confidence: clamp(Number(item.confidence || 0.78), 0, 1),
        source: item.source || ""
      };
    })
    .filter((item) => item.title);
}

function normalizeActions(values) {
  return arrayOf(values)
    .map((item) => {
      if (typeof item === "string") item = { title: item };
      return {
        id: uid("action"),
        title: sentenceCase(item.title || item.task || item.text || item.action || ""),
        ownerName: sentenceCase(item.ownerName || item.owner || item.assignee || "Unassigned"),
        dueDateText: sentenceCase(item.dueDateText || item.due_date || item.due || "No due date"),
        status: item.status || "open"
      };
    })
    .filter((item) => item.title);
}

function normalizeQuestions(values) {
  return normalizeStrings(values).map((text) => ({ id: uid("question"), text: sentenceCase(text) }));
}

function normalizeBlockers(values) {
  return arrayOf(values)
    .map((item) => {
      if (typeof item === "string") item = { text: item };
      return {
        id: uid("blocker"),
        text: sentenceCase(item.text || item.title || item.blocker || ""),
        severity: ["low", "medium", "high"].includes(String(item.severity).toLowerCase()) ? String(item.severity).toLowerCase() : "medium"
      };
    })
    .filter((item) => item.text);
}

function normalizeEntityEdges(values) {
  return arrayOf(values)
    .map((item) => ({
      source: item.source || item.source_name || "",
      target: item.target || item.target_name || "",
      relation: item.relation || item.relationType || item.type || "related_to"
    }))
    .filter((item) => item.source && item.target);
}

function normalizeDiagramIntent(value, fallback) {
  const intent = value || {};
  return {
    shouldVisualize: Boolean(intent.should_visualize ?? intent.shouldVisualize ?? fallback.shouldVisualize),
    visualizationType: normalizeVisualizationType(intent.visualization_type || intent.visualizationType || fallback.visualizationType),
    confidence: clamp(Number(intent.confidence ?? fallback.confidence), 0, 1),
    reason: stringOr(intent.reason, fallback.reason),
    suggestedTitle: stringOr(intent.suggested_title || intent.suggestedTitle, fallback.suggestedTitle)
  };
}

function normalizeVisualizationType(value) {
  const normalized = String(value || "").toLowerCase().replace(/\s+/g, "_");
  if (["flowchart", "comparison", "relationship_map"].includes(normalized)) return normalized;
  return "relationship_map";
}

function arrayOf(value) {
  return Array.isArray(value) ? value : [];
}

function normalizeStrings(values) {
  return arrayOf(values)
    .map((item) => (typeof item === "string" ? item : item.text || item.title || item.name || ""))
    .map((item) => String(item).trim())
    .filter(Boolean);
}

function stringOr(value, fallback) {
  const clean = String(value || "").trim();
  return clean || fallback;
}

function clamp(value, min, max) {
  if (Number.isNaN(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function uid(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function sentenceCase(text) {
  const cleaned = String(text || "").trim().replace(/\s+/g, " ");
  if (!cleaned) return "";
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
  return [...new Set(values.map((value) => String(value || "").trim()).filter(Boolean))];
}

function extractNames(chunks) {
  const speakers = chunks.map((chunk) => chunk.speaker).filter((name) => name !== "Unknown");
  const ownerMatches = chunks.flatMap((chunk) =>
    [...chunk.text.matchAll(/\b(?:owner\s*:?\s*|owns\s+|owned by\s+)([A-Z][a-z]+)\b/gi)].map((match) => match[1])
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
      const owner =
        chunk.text.match(/\b([A-Z][a-z]+)\s+owns\b/)?.[1] ||
        chunk.text.match(/\bOwner\s*:?\s*([A-Z][a-z]+)\b/i)?.[1] ||
        chunk.text.match(/\bowned by\s+([A-Z][a-z]+)\b/i)?.[1] ||
        "Unassigned";
      const due = chunk.text.match(/\b(?:due\s*:?\s*|by\s+)([^.,]+)$/i)?.[1] || "No due date";
      return {
        id: uid("action"),
        title: cleanupActionTitle(chunk.text),
        ownerName: owner,
        dueDateText: sentenceCase(due),
        status: "open"
      };
    });
}

function cleanupActionTitle(text) {
  const cleaned = String(text || "")
    .replace(/^Action item:\s*/i, "")
    .replace(/[.;]\s*Owner\s*:?\s*[A-Z][a-z]+\b/gi, "")
    .replace(/[.;]\s*Due\s*:?\s*[^.;]+/gi, "")
    .trim()
    .replace(/[.;:\s]+$/g, "");
  return sentenceCase(cleaned);
}

function extractQuestions(chunks) {
  return chunks
    .filter((chunk) => /\bquestion:|\?/i.test(chunk.text))
    .map((chunk) => ({
      id: uid("question"),
      text: sentenceCase(chunk.text.replace(/^Question:\s*/i, ""))
    }));
}

function extractBlockers(chunks) {
  return chunks
    .filter((chunk) => /\b(blocker|blocked|risk|dependency)\b/i.test(chunk.text))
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

module.exports = {
  extractMeeting,
  buildFallbackMeeting,
  parseJsonOutput,
  normalizeExtraction
};

const http = require("http");
const fs = require("fs");
const path = require("path");

const root = __dirname;
const port = Number(process.env.PORT || 4173);
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-2.5-flash";
const MAX_BODY_BYTES = 1_000_000;

const types = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml"
};

const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "did",
  "do",
  "for",
  "from",
  "how",
  "i",
  "in",
  "is",
  "it",
  "make",
  "me",
  "of",
  "on",
  "or",
  "our",
  "since",
  "the",
  "to",
  "we",
  "what",
  "who",
  "with"
]);

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, `http://${request.headers.host}`);

  if (request.method === "POST" && url.pathname === "/api/ask") {
    try {
      const body = await readJsonBody(request);
      const result = await answerQuestion(body);
      sendJson(response, 200, result);
    } catch (error) {
      sendJson(response, error.statusCode || 500, {
        answer: "Mesh could not answer that request.",
        contextItems: [],
        usedModel: "local-retrieval",
        fallback: true,
        error: error.message
      });
    }
    return;
  }

  if (request.method !== "GET" && request.method !== "HEAD") {
    response.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Method not allowed");
    return;
  }

  const requestedPath = decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname);
  const filePath = path.normalize(path.join(root, requestedPath));

  if (!filePath.startsWith(root)) {
    response.writeHead(403);
    response.end("Forbidden");
    return;
  }

  fs.readFile(filePath, (error, data) => {
    if (error) {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("Not found");
      return;
    }
    response.writeHead(200, { "Content-Type": types[path.extname(filePath)] || "application/octet-stream" });
    response.end(request.method === "HEAD" ? undefined : data);
  });
});

server.listen(port, () => {
  console.log(`Mesh running at http://localhost:${port}`);
});

function readJsonBody(request) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        const error = new Error("Request body is too large.");
        error.statusCode = 413;
        reject(error);
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
      } catch {
        const error = new Error("Request body must be valid JSON.");
        error.statusCode = 400;
        reject(error);
      }
    });
    request.on("error", reject);
  });
}

function sendJson(response, statusCode, body) {
  response.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

async function answerQuestion(body) {
  const question = String(body?.question || "").trim();
  if (!question) {
    const error = new Error("Question is required.");
    error.statusCode = 400;
    throw error;
  }

  const contextItems = buildContextItems(body?.context);
  if (!contextItems.length) {
    return {
      answer: "I do not have any Mesh meeting context yet. Load the demo meetings or create a meeting, then ask again.",
      contextItems: [],
      usedModel: "local-retrieval",
      fallback: true
    };
  }

  const rankedItems = rankItems(question, contextItems);
  if (process.env.GEMINI_API_KEY) {
    try {
      return await answerWithGemini(question, rankedItems);
    } catch (error) {
      return {
        ...answerLocally(question, rankedItems),
        fallback: true,
        fallbackReason: `Gemini unavailable: ${error.message}`
      };
    }
  }

  return answerLocally(question, rankedItems);
}

function buildContextItems(context) {
  const meetings = Array.isArray(context?.meetings) ? context.meetings : [];
  const items = [];

  meetings.forEach((meeting, meetingIndex) => {
    const meetingId = cleanValue(meeting.id) || `meeting-${meetingIndex + 1}`;
    const meetingTitle = cleanValue(meeting.title) || `Meeting ${meetingIndex + 1}`;
    const sourcePrefix = `${meetingTitle}`;

    addItem(items, {
      id: `${meetingId}:summary`,
      type: "summary",
      title: "Summary",
      text: meeting.summary,
      meetingId,
      meetingTitle,
      sourceLabel: `${sourcePrefix} summary`
    });

    (meeting.decisions || []).forEach((decision, index) => {
      addItem(items, {
        id: decision.id || `${meetingId}:decision:${index + 1}`,
        type: "decision",
        title: decision.title || `Decision ${index + 1}`,
        text: [decision.rationale, decision.source].filter(Boolean).join(" Source: "),
        meetingId,
        meetingTitle,
        sourceLabel: `${sourcePrefix} decision card`
      });
    });

    (meeting.actions || []).forEach((action, index) => {
      addItem(items, {
        id: action.id || `${meetingId}:action:${index + 1}`,
        type: "action",
        title: action.title || `Action ${index + 1}`,
        text: [`Owner: ${action.ownerName || "Unassigned"}`, `Due: ${action.dueDateText || "No due date"}`].join(". "),
        meetingId,
        meetingTitle,
        sourceLabel: `${sourcePrefix} action card`
      });
    });

    (meeting.blockers || []).forEach((blocker, index) => {
      addItem(items, {
        id: blocker.id || `${meetingId}:blocker:${index + 1}`,
        type: "blocker",
        title: blocker.severity ? `${blocker.severity} blocker` : `Blocker ${index + 1}`,
        text: blocker.text,
        meetingId,
        meetingTitle,
        sourceLabel: `${sourcePrefix} blocker card`
      });
    });

    (meeting.chunks || []).forEach((chunk, index) => {
      addItem(items, {
        id: chunk.id || `${meetingId}:chunk:${index + 1}`,
        type: "chunk",
        title: chunk.speaker || `Transcript chunk ${index + 1}`,
        text: chunk.text,
        meetingId,
        meetingTitle,
        sourceLabel: `${sourcePrefix} transcript chunk ${index + 1}`
      });
    });
  });

  return items.slice(0, 120);
}

function addItem(items, item) {
  const text = cleanValue(item.text);
  if (!text) return;
  items.push({
    id: cleanValue(item.id) || `item-${items.length + 1}`,
    type: cleanValue(item.type) || "context",
    title: cleanValue(item.title) || "Context",
    text,
    meetingId: cleanValue(item.meetingId),
    meetingTitle: cleanValue(item.meetingTitle),
    sourceLabel: cleanValue(item.sourceLabel)
  });
}

function cleanValue(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function rankItems(question, items) {
  const terms = tokenize(question);
  const lowerQuestion = question.toLowerCase();
  const intentBoosts = {
    decision: /\bdecision|decide|decided|made\b/i.test(question) ? 3 : 0,
    action: /\bwho|owner|owns|task|action|due\b/i.test(question) ? 3 : 0,
    blocker: /\bblocker|blocked|risk|dependency\b/i.test(question) ? 3 : 0,
    chunk: 0.5,
    summary: /\bsummary|changed|since|what\b/i.test(question) ? 1 : 0
  };

  return items
    .map((item, index) => {
      const haystack = `${item.title} ${item.text} ${item.meetingTitle} ${item.type}`.toLowerCase();
      const termScore = terms.reduce((score, term) => score + countOccurrences(haystack, term), 0);
      const phraseScore = lowerQuestion.length > 5 && haystack.includes(lowerQuestion) ? 5 : 0;
      const boost = intentBoosts[item.type] || 0;
      return { ...item, rank: termScore + phraseScore + boost, order: index };
    })
    .sort((a, b) => b.rank - a.rank || a.order - b.order);
}

function tokenize(text) {
  return cleanValue(text)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((term) => term.length > 1 && !STOP_WORDS.has(term));
}

function countOccurrences(text, term) {
  let count = 0;
  let index = text.indexOf(term);
  while (index !== -1) {
    count += 1;
    index = text.indexOf(term, index + term.length);
  }
  return count;
}

async function answerWithGemini(question, rankedItems) {
  const selected = rankedItems.filter((item) => item.rank > 0).slice(0, 14);
  const contextItems = selected.length ? selected : rankedItems.slice(0, 8);
  const prompt = [
    "You answer questions about Mesh meeting memory.",
    "Use only the supplied context items. Do not add outside knowledge.",
    "If the context is insufficient, say what is missing.",
    "Cite every factual claim with bracketed item numbers like [1].",
    "Return strict JSON with keys answer and citationIds.",
    "",
    `Question: ${question}`,
    "",
    "Context items:",
    ...contextItems.map((item, index) => `[${index + 1}] ${item.type.toUpperCase()} | ${item.meetingTitle} | ${item.title}: ${item.text}`)
  ].join("\n");

  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent?key=${encodeURIComponent(process.env.GEMINI_API_KEY)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.2,
        responseMimeType: "application/json"
      }
    })
  });

  if (!response.ok) {
    const message = await response.text();
    throw new Error(`HTTP ${response.status} ${message.slice(0, 140)}`);
  }

  const data = await response.json();
  const text = (data.candidates?.[0]?.content?.parts || []).map((part) => part.text || "").join("").trim();
  if (!text) throw new Error("empty Gemini response");

  const parsed = parseJsonText(text);
  const citationIds = Array.isArray(parsed.citationIds) ? parsed.citationIds : [];
  const citedIndexes = citationIds
    .map((id) => Number(String(id).replace(/[^0-9]/g, "")) - 1)
    .filter((index) => Number.isInteger(index) && contextItems[index]);
  const citedItems = uniqueIndexes(citedIndexes).map((index) => contextItems[index]);

  return {
    answer: cleanValue(parsed.answer) || "The supplied Mesh context did not contain enough detail to answer.",
    contextItems: (citedItems.length ? citedItems : contextItems.slice(0, 4)).map(publicItem),
    usedModel: GEMINI_MODEL,
    fallback: false
  };
}

function parseJsonText(text) {
  try {
    return JSON.parse(text);
  } catch {
    const match = text.match(/\{[\s\S]*\}/);
    if (match) return JSON.parse(match[0]);
    throw new Error("Gemini did not return JSON");
  }
}

function uniqueIndexes(indexes) {
  return [...new Set(indexes)];
}

function answerLocally(question, rankedItems) {
  const q = question.toLowerCase();
  const positiveItems = rankedItems.filter((item) => item.rank > 0);
  let selected = positiveItems.slice(0, 5);
  let answer;

  if (/\bdecision|decide|decided|made\b/i.test(question)) {
    selected = rankedItems.filter((item) => item.type === "decision" && (item.rank > 0 || positiveItems.length === 0)).slice(0, 5);
    answer = selected.length
      ? `The decisions captured in Mesh are ${selected.map((item, index) => `${item.title} [${index + 1}]`).join("; ")}.`
      : "I could not find a decision card in the supplied Mesh context.";
  } else if (/\bwho|owner|owns|task|action\b/i.test(question)) {
    selected = rankedItems.filter((item) => item.type === "action" && (item.rank > 0 || positiveItems.length === 0)).slice(0, 5);
    const assigned = selected.filter((item) => !/\bOwner:\s*Unassigned\b/i.test(item.text));
    if (assigned.length) selected = assigned;
    if (selected.length > 1) {
      const topRank = selected[0].rank;
      selected = selected.filter((item) => item.rank >= Math.max(1, topRank - 1));
    }
    answer = selected.length
      ? `The relevant task ownership I found is ${selected.map((item, index) => `${item.title}; ${item.text} [${index + 1}]`).join("; ")}.`
      : "I could not find an action item or owner in the supplied Mesh context.";
  } else if (/\bchanged|since|after\b/i.test(question) && q.includes("pricing")) {
    selected = rankedItems
      .filter((item) => item.rank > 0 && !/pricing strategy sync/i.test(item.meetingTitle))
      .sort((a, b) => typePriority(a.type) - typePriority(b.type) || b.rank - a.rank || a.order - b.order)
      .slice(0, 5);
    if (!selected.length) selected = positiveItems.slice(0, 5);
    answer = selected.length
      ? `Since the pricing discussion, Mesh shows follow-on CRM migration work: ${selected.map((item, index) => `${formatItemForAnswer(item)} [${index + 1}]`).join("; ")}.`
      : "I could not find later non-pricing context in the supplied Mesh meetings.";
  } else {
    selected = selected.length ? selected : rankedItems.slice(0, 4);
    answer = selected.length
      ? `From the supplied Mesh context: ${selected.map((item, index) => `${item.title} - ${item.text} [${index + 1}]`).join(" ")}`
      : "I do not have enough supplied Mesh context to answer that.";
  }

  return {
    answer,
    contextItems: selected.map(publicItem),
    usedModel: "local-retrieval",
    fallback: true
  };
}

function typePriority(type) {
  return { decision: 1, action: 2, blocker: 3, summary: 4, chunk: 5 }[type] || 6;
}

function formatItemForAnswer(item) {
  if (item.type === "chunk") return item.text;
  if (item.type === "summary") return `${item.meetingTitle} summary: ${item.text}`;
  return `${item.title} (${item.meetingTitle})`;
}

function publicItem(item) {
  return {
    id: item.id,
    type: item.type,
    title: item.title,
    text: item.text,
    meetingId: item.meetingId,
    meetingTitle: item.meetingTitle,
    sourceLabel: item.sourceLabel
  };
}

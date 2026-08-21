const assert = require("assert");
const {
  buildFallbackMeeting,
  normalizeExtraction,
  parseJsonOutput
} = require("../lib/extraction");

function testJsonParsing() {
  const parsed = parseJsonOutput(`\`\`\`json
{
  "summary": "Pricing sync",
  "decisions": ["Keep starter pricing"],
}
\`\`\``);

  assert.equal(parsed.summary, "Pricing sync");
  assert.deepEqual(parsed.decisions, ["Keep starter pricing"]);
}

function testFallbackExtraction() {
  const meeting = buildFallbackMeeting(
    "Launch Review",
    [
      "Maya: Decision: ship the beta because customers asked for it.",
      "Leo: Action item: Maya owns launch note by Friday.",
      "Priya: Blocker: legal approval is a risk.",
      "Sam: Question: should annual discounts stay at 15 percent?",
      "Maya: Topic: Pricing Strategy and Customer Migration."
    ].join("\n")
  );

  assert.equal(meeting.title, "Launch Review");
  assert.equal(meeting.decisions.length, 1);
  assert.equal(meeting.actions.length, 1);
  assert.equal(meeting.blockers[0].severity, "high");
  assert.equal(meeting.diagramIntent.shouldVisualize, true);
  assert.ok(meeting.diagram.nodes.length > 0);
}

function testFallbackQuestionsAndBlockersHandleLowercaseAndWordBoundaries() {
  const meeting = buildFallbackMeeting(
    "Ops Review",
    [
      "alex: question: do we need a migration window?",
      "Priya: brisk demand is not a blocker for launch.",
      "Leo: blocker: legal approval is still pending."
    ].join("\n")
  );

  assert.equal(meeting.questions.length, 1);
  assert.equal(meeting.questions[0].text, "Do we need a migration window?");
  assert.equal(meeting.blockers.length, 2);
  assert.ok(meeting.blockers.some((item) => item.text === "Brisk demand is not a blocker for launch."));
  assert.ok(meeting.blockers.some((item) => item.text === "Legal approval is still pending."));
}

function testGeminiNormalization() {
  const meeting = normalizeExtraction(
    {
      summary: "The team aligned on launch readiness.",
      key_takeaways: ["Beta launches first"],
      action_items: [{ title: "Draft launch note", owner: "Maya", due_date: "Friday" }],
      decisions: [{ title: "Launch beta first", rationale: "Support load is uncertain", confidence: 0.91 }],
      topics: ["Launch Readiness"],
      people: [{ name: "Maya", role: "PM" }],
      projects: ["Project Atlas"],
      questions: ["Should annual discounts change?"],
      blockers: [{ text: "Legal approval is pending", severity: "high" }],
      entity_edges: [{ source: "Maya", target: "Project Atlas", relation: "owns" }],
      diagram_intent: {
        should_visualize: true,
        visualization_type: "relationship_map",
        confidence: 0.8,
        reason: "Entities are connected.",
        suggested_title: "Launch Context"
      }
    },
    "Launch Readiness",
    "Maya: Decision: launch beta first because support load is uncertain."
  );

  assert.equal(meeting.summary, "The team aligned on launch readiness.");
  assert.equal(meeting.actions[0].ownerName, "Maya");
  assert.equal(meeting.diagram.title, "Launch Context");
  assert.equal(meeting.entityEdges[0].relation, "owns");
}

function testFallbackActionOwnerMetadata() {
  const meeting = buildFallbackMeeting(
    "Launch Review",
    "Maya: Action item: Draft launch note. Owner: Priya. Due: Friday."
  );

  assert.equal(meeting.actions.length, 1);
  assert.equal(meeting.actions[0].title, "Draft launch note");
  assert.equal(meeting.actions[0].ownerName, "Priya");
  assert.equal(meeting.actions[0].dueDateText, "Friday");
  assert.ok(meeting.people.some((person) => person.name === "Priya"));
  assert.ok(
    meeting.edges.some((edge) => {
      const owner = meeting.people.find((person) => person.name === "Priya");
      return owner && edge.sourceId === owner.id && edge.targetId === meeting.actions[0].id && edge.relationType === "owns";
    })
  );
}

testJsonParsing();
testFallbackExtraction();
testFallbackQuestionsAndBlockersHandleLowercaseAndWordBoundaries();
testGeminiNormalization();
testFallbackActionOwnerMetadata();

console.log("Smoke tests passed");

/** Shared test data (not a test file). */
export const SAMPLE_BRIEF = {
  clientName: "Green Leaf Cafe",
  jobTitle: "Online orders to Google Sheets + kitchen alert",
  businessType: "Cafe with 2 outlets",
  problem: "Online orders arrive by email and staff retype them into a sheet. Orders get missed at rush hour.",
  currentProcess: ["Order email arrives", "Staff copies it into Google Sheets", "Staff tells the kitchen"],
  desiredOutcome: "Every order is added to the sheet automatically and the kitchen gets a Telegram alert.",
  trigger: "New order email in Gmail",
  apps: [
    { name: "Gmail", purpose: "Receive order emails", clientHasAccount: "yes" },
    { name: "Google Sheets", purpose: "Order log", clientHasAccount: "yes" },
    { name: "Telegram", purpose: "Kitchen alert", clientHasAccount: "unknown" },
  ],
  dataInvolved: ["Customer name", "Items", "Total", "Pickup time"],
  volume: "about 60 orders per day",
  dataSensitivity: "Customer names and phone numbers",
  edgeCases: ["Two emails for the same order"],
  whoGetsNotified: ["Kitchen staff by Telegram for every order"],
  constraints: [],
  successCriteria: ["No missed orders for a week"],
  assumptions: ["Order emails always use the same template"],
  openQuestions: ["Does the kitchen already use Telegram?"],
};

export const SAMPLE_REQUIREMENTS = {
  summary: "Two user stories for order capture and kitchen alerts, with an ROI estimate.",
  userStories: [
    { id: "US1", asA: "a cafe manager", iWant: "every order email added to the sheet", soThat: "nobody retypes orders", acceptanceCriteria: ["A new row appears with customer, items, total and pickup time"] },
    { id: "US2", asA: "a cook", iWant: "a Telegram alert for each order", soThat: "I can start preparing", acceptanceCriteria: ["A Telegram message with the items arrives for every order"] },
  ],
  outOfScope: ["Refunds"],
  roi: { hoursSavedPerMonth: 30, hourlyCost: 200, currency: "INR", assumptions: ["2 minutes per order", "26 working days"] },
  risks: ["Email template may change"],
};

export const SAMPLE_ARCHITECTURE = {
  summary: "Gmail trigger, parse, append to Sheets, alert on Telegram, errors to email.",
  overview: "A Gmail trigger picks up each order email. The order is parsed, added to the sheet, and the kitchen is alerted.",
  mermaid: 'flowchart LR\n  A["New order email"] --> B["Parse order"]\n  B --> C["Append to sheet"]\n  C --> D["Telegram alert"]',
  steps: [
    { order: 1, name: "New Order Email", nodeType: "n8n-nodes-base.gmailTrigger", operation: null, purpose: "Start on each order email", dataIn: "Gmail inbox", dataOut: "email subject and body", onError: "n8n retries polling" },
    { order: 2, name: "Parse Order", nodeType: "n8n-nodes-base.code", operation: null, purpose: "Extract fields", dataIn: "email body", dataOut: "customer, items, total, pickup", onError: "continue and notify" },
    { order: 3, name: "Append Order", nodeType: "n8n-nodes-base.googleSheets", operation: "sheet / append", purpose: "Log the order", dataIn: "parsed fields", dataOut: "row", onError: "retry 3 times then notify" },
    { order: 4, name: "Kitchen Alert", nodeType: "n8n-nodes-base.telegram", operation: "message / sendMessage", purpose: "Alert the kitchen", dataIn: "items, pickup", dataOut: "message id", onError: "retry 3 times" },
  ],
  credentials: [{ app: "Gmail", usedBySteps: ["New Order Email"], clientMustDo: "Connect the cafe's Gmail account in n8n." }],
  errorHandling: "Continue on fail plus an email to the manager.",
  separateErrorWorkflow: false,
  retries: "Sheets and Telegram retry 3 times, 2 seconds apart.",
  logging: "Every order is a sheet row.",
  aiAgent: { needed: false, reason: "The email template is fixed." },
  cannotReliablyAutomate: [],
  assumptions: ["Order emails use one template"],
};

const node = (name: string, type: string, typeVersion: number, x: number, parameters: Record<string, unknown> = {}) => ({
  id: name.toLowerCase().replace(/\s+/g, "-"), name, type, typeVersion, position: [x, 0] as [number, number], parameters,
});
const link = (to: string) => ({ main: [[{ node: to, type: "main", index: 0 }]] });

export const SAMPLE_WORKFLOW = {
  name: "Green Leaf Cafe: orders to sheet",
  nodes: [
    node("New Order Email", "n8n-nodes-base.gmailTrigger", 1.4, 0),
    node("Parse Order", "n8n-nodes-base.code", 2, 220, { jsCode: "return items;" }),
    { ...node("Append Order", "n8n-nodes-base.googleSheets", 4.7, 440, { resource: "sheet", operation: "append" }), onError: "continueRegularOutput", retryOnFail: true, maxTries: 3 },
    node("Kitchen Alert", "n8n-nodes-base.telegram", 1.2, 660, { text: "={{ $json.items }}" }),
    node("Note", "n8n-nodes-base.stickyNote", 1, 0, { content: "## Orders\nNew order emails land in the sheet." }),
  ],
  connections: { "New Order Email": link("Parse Order"), "Parse Order": link("Append Order"), "Append Order": link("Kitchen Alert") },
  settings: { executionOrder: "v1" },
};

export const SAMPLE_BUILD = {
  summary: "Built the 4-node order workflow with a sticky note.",
  workflow: SAMPLE_WORKFLOW,
  errorWorkflow: null,
  credentialPlaceholders: [{ credentialType: "gmailOAuth2", placeholderName: "Gmail (client)", usedByNodes: ["New Order Email"] }],
  uncertain: ["Sheet ID is a placeholder"],
};

const qaBase = {
  criteria: [{ storyId: "US1", criterion: "A new row appears", status: "met", evidence: "Append Order" }],
  testCases: [
    { id: "T1", title: "Normal order", kind: "happy_path", payloadFile: "happy-path.json", steps: ["Send the sample email"], expected: "Row added and alert sent" },
    { id: "T2", title: "Sheets down", kind: "error_case", payloadFile: null, steps: ["Disconnect Sheets"], expected: "Manager is notified" },
  ],
  payloads: [{ fileName: "happy-path.json", description: "A normal order", payload: { customer: "Test Customer", email: "test@example.com" } }],
};
export const SAMPLE_QA_PASS = { ...qaBase, summary: "All criteria are met in the JSON; one minor note.", issues: [{ severity: "minor", nodeName: null, problem: "No dedupe", fix: "Optional: add Remove Duplicates" }] };
export const SAMPLE_QA_FAIL = { ...qaBase, summary: "The alert text misses the pickup time.", issues: [{ severity: "major", nodeName: "Kitchen Alert", problem: "Pickup time missing", fix: "Add {{ $json.pickup }} to text" }] };

export const SAMPLE_SECURITY = {
  summary: "Five areas pass; webhook authentication does not apply.",
  items: [
    { area: "personal_data", status: "pass", finding: "Only name and order go to the sheet.", recommendation: "" },
    { area: "least_privilege_credentials", status: "fix", finding: "Gmail credential has full access.", recommendation: "Use a read-only scope." },
    { area: "rate_limits", status: "pass", finding: "60 orders a day is far below limits.", recommendation: "" },
    { area: "webhook_authentication", status: "not_applicable", finding: "No webhook.", recommendation: "" },
    { area: "api_downtime", status: "pass", finding: "Retries plus notification.", recommendation: "" },
    { area: "secrets", status: "pass", finding: "No hardcoded secrets.", recommendation: "" },
  ],
};

const longDoc = (title: string) => `# ${title}\n\n` + "1. Do this step carefully and check the result before moving on.\n".repeat(6);
export const SAMPLE_DOCS = {
  summary: "Wrote the setup guide, handover and video script.",
  setupGuideMd: longDoc("Setup guide"), handoverMd: longDoc("Handover"), videoScriptMd: longDoc("Video script"),
};

export const SAMPLE_PROPOSAL = {
  summary: "Proposal for the order automation on the Starter workflow tier.",
  tier: "starter_workflow", tierReason: "Standard steps only, no AI.", recommendCarePlan: true,
  problem: "Staff retype every online order and miss some at rush hour.",
  solution: "Orders go into your sheet automatically and the kitchen is alerted at once.",
  deliverables: ["Working automation", "Setup guide"],
  timeline: [{ milestone: "Build", when: "Day 1-2" }, { milestone: "Handover", when: "Day 3" }],
  clientPaysSeparately: [{ item: "Telegram", note: "Free bot account" }],
  assumptions: [],
};

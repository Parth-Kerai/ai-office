/**
 * Test-run settings that are not secrets.
 *
 * Which of YOUR existing n8n credentials the [TEST] copy attaches, by node
 * type. The app only looks credentials up by name and type (read-only); it
 * never creates or changes one. If a name isn't found in n8n, that node is
 * left without a credential and the test panel says so.
 */
export const TEST_CREDENTIALS: Array<{ nodeTypes: string[]; credentialType: string; name: string }> = [
  { nodeTypes: ["n8n-nodes-base.googleSheets"], credentialType: "googleSheetsOAuth2Api", name: "Google Sheets account" },
  { nodeTypes: ["n8n-nodes-base.gmail"], credentialType: "gmailOAuth2", name: "Spot Gmail" },
  // AI chat models (built-in AI nodes). Kai is given these names too, so a build uses the owner's saved AI login.
  { nodeTypes: ["@n8n/n8n-nodes-langchain.lmChatGoogleGemini"], credentialType: "googlePalmApi", name: "Google Gemini(PaLM) Api account" },
];

// Each job gets its own tab in the test sheet (TEST_SHEET_ID in .env), named
// "TEST <client> <first 4 characters of the job id>". The app creates it.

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
];

/** Tab used in the test sheet when TEST_SHEET_TAB is not set in .env. */
export const DEFAULT_TEST_SHEET_TAB = "Sheet1";

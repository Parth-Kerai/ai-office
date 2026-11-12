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
  constraints: [],
  successCriteria: ["No missed orders for a week"],
  assumptions: ["Order emails always use the same template"],
  openQuestions: ["Does the kitchen already use Telegram?"],
};

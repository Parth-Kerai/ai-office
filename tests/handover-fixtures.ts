/**
 * Step definitions in the exact form the owner's n8n gives them (MCP
 * get_node_types, read on 2026-11-15), shortened to the parts the reader
 * uses. Not a test file.
 */
import type { HandoverTools, SavedLogin } from "@/lib/handover/check";

const fence = "```";

export const NOTION_CREATE_DEF = `## n8n-nodes-base.notion (v3)

${fence}typescript
/**
 * Notion Node - Version 3
 * Discriminator: resource=databasePage, operation=create
 */


interface Credentials {
  notionApi: CredentialReference;
  notionOAuth2Api: CredentialReference;
}

/** Create a page in a data source */
export type NotionV3DatabasePageCreateParams = {
  resource: 'databasePage';
  operation: 'create';
  authentication?: 'apiKey' | 'oAuth2' | Expression<string>;
/**
 * The Notion data source to operate on
 * @searchListMethod getDataSources
 * @default {"mode":"list","value":""}
 */
    dataSourceId?: { __rl: true; mode: 'list' | 'id'; value: string; cachedResultName?: string };
/**
 * Page title
 */
    title: string | Expression<string>;
/**
 * Properties
 * @default {}
 */
    propertiesUi?: {
        /** Property
     */
    propertyValues?: Array<{
      /** Choose from the list, or specify an ID. Use the format &lt;code&gt;Property Name|property_type&lt;/code&gt;.
       * @loadOptionsMethod getDataSourcePropertiesOptions
       */
      key?: string | Expression<string>;
      /** Type
       * @default ={{$parameter["&key"].split("|").pop()}}
       */
      type?: unknown;
      /** Email
       * @displayOptions.show { type: ["email"] }
       */
      emailValue?: string | Expression<string>;
      /** List of users.
       * @loadOptionsMethod getUsers
       * @displayOptions.show { type: ["people"] }
       * @default []
       */
      peopleValue?: string[];
      /** File URLs
       * @displayOptions.show { type: ["files"] }
       * @default {}
       */
      fileUrls?: {
        /** File
     */
    fileUrl?: Array<{
      /** Name
       */
      name?: string | Expression<string>;
      /** Link to externally hosted file
       */
      url?: string | Expression<string>;
    }>;
  };
    }>;
  };
/**
 * Blocks
 * @displayOptions.show { contentType: ["blockUi"] }
 * @default {}
 */
    blockUi?: {
        /** Block
     */
    blockValues?: Array<{
      /** Choose from the list
       * @loadOptionsMethod getBlockTypes
       * @default paragraph
       */
      type?: string | Expression<string>;
      /** Rich text in the block
       * @default {}
       */
      text?: {
        /** Text
     */
    text?: Array<{
      /** The Notion Database being mentioned
       * @searchListMethod getDatabases
       * @displayOptions.show { mentionType: ["database"] }
       * @default {"mode":"list","value":""}
       */
      database?: { __rl: true; mode: 'list' | 'url' | 'id'; value: string; cachedResultName?: string };
    }>;
  };
    }>;
  };
/**
 * Options
 * @default {}
 */
    options?: {
    /** Emoji or file URL to use as the icon
     */
    icon?: string | Expression<string>;
  };
/**
 * Whether to return a simplified version of the response instead of the raw data
 * @default true
 */
    simple?: boolean | Expression<boolean>;
};

export type NotionV3DatabasePageCreateOutput = {
  id?: string;
  name?: string;
  url?: string;
};

export type NotionV3DatabasePageCreateNode = {
  type: 'n8n-nodes-base.notion';
  version: 3;
  config: NodeConfig<NotionV3DatabasePageCreateParams> & { credentials?: Credentials };
  output?: Items<NotionV3DatabasePageCreateOutput>;
};
${fence}`;

export const SLACK_POST_DEF = `## n8n-nodes-base.slack (v27)

${fence}typescript
/**
 * Slack Node - Version 2.7
 * Discriminator: resource=message, operation=post
 */


interface Credentials {
  slackApi: CredentialReference;
  slackOAuth2Api: CredentialReference;
}

export type SlackV27MessagePostParams = {
  resource: 'message';
  operation: 'post';
  authentication?: 'accessToken' | 'oAuth2' | Expression<string>;
/**
 * Send Message To
 */
    select: 'channel' | 'user' | Expression<string>;
/**
 * The Slack channel to send to
 * @searchListMethod getChannels
 * @displayOptions.show { select: ["channel"] }
 * @default {"mode":"list","value":""}
 */
    channelId?: { __rl: true; mode: 'list' | 'id' | 'name' | 'url'; value: string; cachedResultName?: string };
/**
 * User
 * @searchListMethod getUsers
 * @displayOptions.show { select: ["user"] }
 * @default {"mode":"list","value":""}
 */
    user?: { __rl: true; mode: 'list' | 'id' | 'username'; value: string; cachedResultName?: string };
/**
 * Whether to send a simple text message
 * @default text
 */
    messageType?: 'text' | 'block' | 'attachment' | Expression<string>;
/**
 * The message text to post.
 * @displayOptions.show { messageType: ["text"] }
 * @required when the displayOptions conditions above match
 */
    text?: string | Expression<string>;
/**
 * Other options to set
 * @default {}
 */
    otherOptions?: {
    /** Whether to append a link to this workflow at the end of the message.
     * @default true
     */
    includeLinkToWorkflow?: boolean | Expression<boolean>;
    ephemeral?:
      /** Whether to send a temporary, ephemeral message
       * @displayOptions.show { /select: ["channel"] }
       * @default {}
       */
      | {
        /** Send as Ephemeral Message
     */
    ephemeralValues?: {
      /** User to Send
       * @searchListMethod getUsers
       * @default {"mode":"list","value":""}
       */
      user?: { __rl: true; mode: 'list' | 'id'; value: string; cachedResultName?: string };
      /** Whether to send a temporary, ephemeral message
       * @default true
       */
      ephemeral?: boolean | Expression<boolean>;
    };
  }
      /** Whether to send a temporary, ephemeral message
       * @displayOptions.show { /select: ["user"] }
       * @default true
       */
      | boolean | Expression<boolean>;
    /** The message will be sent from this username.
     * @displayOptions.show { /authentication: ["accessToken"] }
     */
    sendAsUser?: string | Expression<string>;
  };
};

export type SlackV27MessagePostOutput = {
  channel?: string;
  ok?: boolean;
};

export type SlackV27MessagePostNode = {
  type: 'n8n-nodes-base.slack';
  version: 2.7;
  config: NodeConfig<SlackV27MessagePostParams> & { credentials?: Credentials };
  output?: Items<SlackV27MessagePostOutput>;
};
${fence}`;

export const NOOP_DEF = `## n8n-nodes-base.noOp (v1)

${fence}typescript
/**
 * No Operation, do nothing Node - Version 1
 * No Operation
 */


export interface NoOpV1Params {
  emptyGroupAnchor?: unknown;
}

interface NoOpV1NodeBase {
  type: 'n8n-nodes-base.noOp';
  version: 1;
}
${fence}`;

/** A webhook: its sign-in may be "none", so a webhook without a login is fine. */
export const WEBHOOK_DEF = `## n8n-nodes-base.webhook (v22)

${fence}typescript
/**
 * Webhook Node - Version 2.2
 */


interface Credentials {
  httpBasicAuth: CredentialReference;
  httpHeaderAuth: CredentialReference;
}

export interface WebhookV22Params {
  httpMethod?: 'GET' | 'POST' | Expression<string>;
  path?: string | Expression<string>;
  authentication?: 'basicAuth' | 'headerAuth' | 'none' | Expression<string>;
  responseMode?: 'onReceived' | 'lastNode' | Expression<string>;
  options?: {
    rawBody?: boolean | Expression<boolean>;
  };
}
${fence}`;

/** What n8n answers when it has no such step type or version. */
export const noDefinition = (type: string) => `# TypeScript Type Definitions\n\n# Errors\n\nNode '${type}' not found`;

export const LOGINS: SavedLogin[] = [
  { id: "cred-notion", name: "Notion account", type: "notionApi" },
  { id: "cred-slack", name: "Slack account", type: "slackOAuth2Api" },
  { id: "cred-header-1", name: "Header Auth account", type: "httpHeaderAuth" },
];

export const DEFS: Record<string, string> = {
  "n8n-nodes-base.notion": NOTION_CREATE_DEF,
  "n8n-nodes-base.slack": SLACK_POST_DEF,
  "n8n-nodes-base.noOp": NOOP_DEF,
  "n8n-nodes-base.webhook": WEBHOOK_DEF,
};

export const LISTS: Record<string, Array<{ name: string; value: string }>> = {
  getDataSources: [{ name: "Leads", value: "ds-leads-1" }, { name: "Old leads", value: "ds-old-2" }],
  getDataSourcePropertiesOptions: [{ name: "Email", value: "Email|email" }, { name: "Status", value: "Status|select" }],
  getChannels: [{ name: "all-new-leads", value: "C111" }, { name: "social", value: "C222" }],
};

/** A stand-in for the owner's n8n: answers from the tables above (or the ones given), and records what was asked. */
export function fakeN8n(o: {
  logins?: SavedLogin[] | Error;
  defs?: Record<string, string>;
  lists?: Record<string, Array<{ name: string; value: string }> | Error>;
  /** Step name -> what n8n's own check says about it. */
  invalid?: Record<string, string[]>;
} = {}) {
  const asked = { definitions: [] as Array<Record<string, unknown>>, lookups: [] as Array<Record<string, unknown>>, validated: [] as string[] };
  const defs = o.defs ?? DEFS;
  const lists = o.lists ?? LISTS;
  const tools: HandoverTools = {
    async listCredentials() {
      if (o.logins instanceof Error) throw o.logins;
      return o.logins ?? LOGINS;
    },
    async nodeDefinitions([q]) {
      asked.definitions.push(q);
      const text = defs[q.nodeId];
      return text ? `# TypeScript Type Definitions\n\n${text}` : noDefinition(q.nodeId);
    },
    async validateNodes(nodes) {
      asked.validated.push(...nodes.map((n) => n.name ?? ""));
      return nodes.map((n) => ({ name: n.name ?? "", valid: !o.invalid?.[n.name ?? ""], errors: o.invalid?.[n.name ?? ""] ?? [] }));
    },
    async lookup(q) {
      asked.lookups.push(q);
      const r = lists[q.methodName];
      if (r instanceof Error) throw r;
      return r ?? [];
    },
  };
  return { tools, asked };
}

type Params = Record<string, unknown>;
const step = (name: string, type: string, typeVersion: number, x: number, parameters: Params = {}, extra: Params = {}) => ({
  id: name.toLowerCase().replace(/\s+/g, "-"), name, type, typeVersion, position: [x, 0] as [number, number], parameters, ...extra,
});
const to = (name: string) => ({ main: [[{ node: name, type: "main", index: 0 }]] });

/**
 * A build with the mistakes of the real example (BrightPath, 2026-11-14):
 * a stand-in instead of the database, under a setting name the step does not
 * have; stand-in logins, one of the wrong type; and a value nobody knows.
 */
export const BROKEN_BUILD = {
  summary: "Built the booking workflow: webhook, filter, Notion page, Slack post.",
  workflow: {
    name: "Sample: bookings to Notion and Slack",
    nodes: [
      step("Booking Webhook", "n8n-nodes-base.webhook", 2.2, 0, { httpMethod: "POST", path: "bookings", authentication: "none", responseMode: "onReceived", options: {} }),
      step("Only Discovery Calls", "n8n-nodes-base.filter", 2.4, 220, {
        conditions: { options: { version: 2 }, combinator: "and", conditions: [{ id: "c1", leftValue: "={{ $json.body.type }}", rightValue: "REPLACE_WITH_EVENT_SLUG", operator: { type: "string", operation: "equals" } }] },
        options: {},
      }),
      step("Create Lead Page", "n8n-nodes-base.notion", 3, 440, {
        resource: "databasePage", operation: "create",
        databaseId: { __rl: true, mode: "id", value: "REPLACE_WITH_LEADS_DATABASE_ID" },
        title: "={{ $json.body.name }}",
        propertiesUi: { propertyValues: [{ key: "Email|email", emailValue: "={{ $json.body.email }}" }, { key: "Status|select", selectValue: "New" }] },
        options: {},
      }, { credentials: { notionApi: { id: "REPLACE_ME", name: "Notion (client)" } } }),
      step("Post New Lead", "n8n-nodes-base.slack", 2.7, 660, {
        resource: "message", operation: "post", select: "channel", channelId: { __rl: true, mode: "name", value: "all-new-leads" }, messageType: "text", text: "=New lead: {{ $json.name }}",
      }, { credentials: { slackApi: { id: "REPLACE_ME", name: "Slack (client)" } }, onError: "continueRegularOutput" }),
      step("Note", "n8n-nodes-base.stickyNote", 1, 0, { content: "## Bookings\nNew bookings become Notion pages and a Slack post." }),
    ],
    connections: { "Booking Webhook": to("Only Discovery Calls"), "Only Discovery Calls": to("Create Lead Page"), "Create Lead Page": to("Post New Lead") },
    settings: { executionOrder: "v1" },
  },
  errorWorkflow: null,
  credentialPlaceholders: [
    { credentialType: "notionApi", placeholderName: "Notion (client)", usedByNodes: ["Create Lead Page"] },
    { credentialType: "slackApi", placeholderName: "Slack (client)", usedByNodes: ["Post New Lead"] },
  ],
  uncertain: ["Event slug: replace REPLACE_WITH_EVENT_SLUG in Only Discovery Calls with the slug from the booking app."],
};

/** The same build after Kai applied what the check told him: only the value nobody knows is left. */
export function fixedBuild() {
  const b = structuredClone(BROKEN_BUILD);
  const notion = b.workflow.nodes[2] as { parameters: Params; credentials?: unknown };
  delete notion.parameters.databaseId;
  notion.parameters.dataSourceId = { __rl: true, mode: "list", value: "ds-leads-1", cachedResultName: "Leads" };
  notion.credentials = { notionApi: { id: "cred-notion", name: "Notion account" } };
  const slack = b.workflow.nodes[3] as { parameters: Params; credentials?: unknown };
  slack.parameters.authentication = "oAuth2";
  slack.credentials = { slackOAuth2Api: { id: "cred-slack", name: "Slack account" } };
  b.credentialPlaceholders = [];
  b.summary = "Filled in the real Notion data source and the owner's Slack login.";
  return b;
}

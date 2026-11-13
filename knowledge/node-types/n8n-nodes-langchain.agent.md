# @n8n/n8n-nodes-langchain.agent

Parameter definitions as reported by the owner's n8n instance (2026-11-13, MCP get_node_types). Source of truth for Kai: use only parameter names that appear here.

AI Agent: sits on the main path (main input, main output). Its answer is `$json.output` (a plain string, unless an output parser is attached). The definition lists its parts under `subnodes`. In workflow JSON each part is its own node, connected FROM the part TO the agent with these connection types (read from the owner's own workflows in n8n):

- chat model (required): `ai_languageModel`
- memory (optional): `ai_memory`
- each tool (optional): `ai_tool`
- output parser (only when `hasOutputParser` is true): `ai_outputParser`

```json
"Gemini Chat Model": { "ai_languageModel": [[{ "node": "Research Agent", "type": "ai_languageModel", "index": 0 }]] },
"Chat Memory":       { "ai_memory":        [[{ "node": "Research Agent", "type": "ai_memory", "index": 0 }]] },
"Think":             { "ai_tool":          [[{ "node": "Research Agent", "type": "ai_tool", "index": 0 }]] }
```

n8n's own guidance: after a Chat Trigger use `promptType: "auto"`; otherwise `"define"` with the prompt in `text`. `options.systemMessage` must say what the agent is for, name the connected tools exactly, and say how to answer. The definition n8n returned marks this node `isTrigger: true`; it is not a trigger (it needs an input), and the catalog says so.

```typescript
/**
 * AI Agent Node - Version 3.1
 * Generates an action plan and executes it. Can use external tools.
 */


export interface LcAgentV31Params {
/**
 * Source for Prompt (User Message)
 * @builderHint Use 'auto' when following a chat trigger, 'define' when custom prompt needed
 * @default auto
 */
    promptType?: 'auto' | 'define' | Expression<string>;
/**
 * Prompt (User Message)
 * @builderHint Use expressions to include dynamic data from previous nodes (e.g., expr('{{ $json.input }}')). Static text prompts ignore incoming data.
 * @placeholderSupported false
 * @displayOptions.show { promptType: ["define"] }
 * @required when the displayOptions conditions above match
 */
    text?: string | Expression<string>;
/**
 * Require Specific Output Format
 * @builderHint Set to `true` when you need structured JSON output. The agent then requires an `outputParser` entry in its `subnodes` config (typically an `outputParserStructured` node defined via the `outputParser({...})` SDK factory). With `hasOutputParser: false` the agent returns a plain string in `$json.output`.
 * @default false
 */
    hasOutputParser?: boolean;
  needsFallback?: boolean;
  options?: {
    /** The message that will be sent to the agent before the conversation starts
     * @builderHint Must include: agent's purpose, exact names of connected tools, and response instructions
     * @default You are a helpful assistant
     */
    systemMessage?: string | Expression<string>;
    /** The maximum number of iterations the agent will run before stopping
     * @default 10
     */
    maxIterations?: number | Expression<number>;
    /** Whether or not the output should include intermediate steps the agent took
     * @default false
     */
    returnIntermediateSteps?: boolean | Expression<boolean>;
    /** Whether or not binary images should be automatically passed through to the agent as image type messages
     * @default true
     */
    passthroughBinaryImages?: boolean | Expression<boolean>;
    /** Whether or not binary PDF documents should be automatically passed through to the agent. Useful for models that natively support PDF input (e.g. Google Gemini).
     * @default false
     */
    passthroughBinaryPdfs?: boolean | Expression<boolean>;
    /** Custom metadata added to tracing events
     * @default {}
     */
    tracingMetadata?: {
        /** Metadata
     */
    values?: Array<{
      /** Key
       */
      key?: string | Expression<string>;
      /** The field value type
       * @default stringValue
       */
      type?: 'arrayValue' | 'booleanValue' | 'numberValue' | 'objectValue' | 'stringValue' | Expression<string>;
      /** Value
       * @displayOptions.show { type: ["stringValue"] }
       */
      stringValue?: string | Expression<string>;
      /** Value
       * @displayOptions.show { type: ["numberValue"] }
       */
      numberValue?: string | Expression<string>;
      /** Value
       * @displayOptions.show { type: ["booleanValue"] }
       * @default true
       */
      booleanValue?: 'true' | 'false' | Expression<string>;
      /** Value
       * @displayOptions.show { type: ["arrayValue"] }
       */
      arrayValue?: string | Expression<string>;
      /** Value
       * @displayOptions.show { type: ["objectValue"] }
       * @default ={}
       */
      objectValue?: IDataObject | string | Expression<string>;
    }>;
  };
    /** Whether to automatically save <a href="https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.executiondata/" target="_blank">highlighted data</a>. This data can then be used to filter executions in the Executions view. Available on Pro and Enterprise plans in n8n Cloud, and on Enterprise or registered Community Edition for self-hosted. Defaults to true.
     * @default true
     */
    autoSaveHighlightedData?: boolean | Expression<boolean>;
    /** Whether this agent will stream the response in real-time as it generates text
     * @default true
     */
    enableStreaming?: boolean | Expression<boolean>;
    /** Batch processing options for rate limiting
     * @default {}
     */
    batching?: {
    /** How many items to process in parallel. This is useful for rate limiting, but might impact the log output ordering.
     * @default 1
     */
    batchSize?: number | Expression<number>;
    /** Delay in milliseconds between batches. This is useful for rate limiting.
     * @default 0
     */
    delayBetweenBatches?: number | Expression<number>;
  };
    /** The maximum number of tokens to read from the chat memory history. Set to 0 to read all history.
     * @default 0
     */
    maxTokensFromMemory?: unknown;
    /** Whether the model must call at least one tool on its first response of each run. Later responses are unrestricted so the agent can answer. Useful for smaller models that otherwise skip tool calls; the model must support forced tool choice.
     * @default false
     */
    forceToolCallOnFirstIteration?: boolean | Expression<boolean>;
  };
}

export type LcAgentV31Output = {
  output: string;
};

export interface LcAgentV31SubnodeConfig {
  model: LanguageModelInstance | LanguageModelInstance[];
  memory?: MemoryInstance;
  tools?: ToolInstance[];
  /**
   * @displayOptions.show { hasOutputParser: [true] }
   */
  outputParser?: OutputParserInstance;
}

interface LcAgentV31NodeBase {
  type: '@n8n/n8n-nodes-langchain.agent';
  version: 3.1;
  isTrigger: true;
}

export type LcAgentV31ParamsNode = LcAgentV31NodeBase & {
  config: NodeConfig<LcAgentV31Params> & { subnodes: LcAgentV31SubnodeConfig };
  output?: Items<LcAgentV31Output>;
};

export type LcAgentV31Node = LcAgentV31ParamsNode;
```

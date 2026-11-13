# @n8n/n8n-nodes-langchain.chainLlm

Parameter definitions as reported by the owner's n8n instance (2026-11-13, MCP get_node_types). Source of truth for Kai: use only parameter names that appear here.

Basic LLM Chain: one prompt in, one answer out. It sits on the main path like any other step (main input, main output). It needs a chat model sub-node plugged into it with a connection of type `ai_languageModel` (see the chat model's own definition). Its output item is `{ "text": "<the model's answer>" }`, so later steps read the answer as `$json.text`.

The definition below lists the chat model under `subnodes.model`. In workflow JSON that is the `ai_languageModel` connection from the chat model node to this node, not a parameter.

```typescript
/**
 * Basic LLM Chain Node - Version 1.9
 * A simple chain to prompt a large language model
 */


export interface LcChainLlmV19Params {
/**
 * Source for Prompt (User Message)
 * @builderHint Use 'auto' when following a chat trigger, 'define' when custom prompt needed
 * @default auto
 */
    promptType?: 'auto' | 'define' | Expression<string>;
/**
 * Prompt (User Message)
 * @builderHint Use expressions to include dynamic data from previous nodes (e.g., expr('{{ $json.input }}')). Static text prompts ignore incoming data.
 * @displayOptions.show { promptType: ["define"] }
 * @required when the displayOptions conditions above match
 */
    text?: string | Expression<string>;
/**
 * Require Specific Output Format
 * @default false
 */
    hasOutputParser?: boolean;
/**
 * Enable Fallback Model
 * @default false
 */
    needsFallback?: boolean;
  messages?: {
        /** Prompt
     */
    messageValues?: Array<{
      /** Type Name or ID
       * @default SystemMessagePromptTemplate
       */
      type?: 'AIMessagePromptTemplate' | 'SystemMessagePromptTemplate' | 'HumanMessagePromptTemplate' | Expression<string>;
      /** Message Type
       * @displayOptions.show { type: ["HumanMessagePromptTemplate"] }
       * @default text
       */
      messageType?: 'text' | 'imageBinary' | 'imageUrl' | Expression<string>;
      /** The name of the field in the chain's input that contains the binary image file to be processed
       * @displayOptions.show { messageType: ["imageBinary"] }
       * @default data
       */
      binaryImageDataKey?: string | Expression<string>;
      /** URL to the image to be processed
       * @displayOptions.show { messageType: ["imageUrl"] }
       */
      imageUrl?: string | Expression<string>;
      /** Control how the model processes the image and generates its textual understanding
       * @displayOptions.show { type: ["HumanMessagePromptTemplate"], messageType: ["imageBinary", "imageUrl"] }
       * @default auto
       */
      imageDetail?: 'auto' | 'low' | 'high' | Expression<string>;
      /** Message
       * @displayOptions.hide { messageType: ["imageBinary", "imageUrl"] }
       */
      message?: string | Expression<string>;
    }>;
  };
/**
 * Batch processing options for rate limiting
 * @default {}
 */
    batching?: {
    /** How many items to process in parallel. This is useful for rate limiting, but might impact the log output ordering.
     * @default 5
     */
    batchSize?: number | Expression<number>;
    /** Delay in milliseconds between batches. This is useful for rate limiting.
     * @default 0
     */
    delayBetweenBatches?: number | Expression<number>;
  };
}

export type LcChainLlmV19Output = {
  text: string;
};

export interface LcChainLlmV19SubnodeConfig {
  model: LanguageModelInstance | LanguageModelInstance[];
  /**
   * @displayOptions.show { hasOutputParser: [true] }
   */
  outputParser?: OutputParserInstance;
}

interface LcChainLlmV19NodeBase {
  type: '@n8n/n8n-nodes-langchain.chainLlm';
  version: 1.9;
  isTrigger: true;
}

export type LcChainLlmV19ParamsNode = LcChainLlmV19NodeBase & {
  config: NodeConfig<LcChainLlmV19Params> & { subnodes: LcChainLlmV19SubnodeConfig };
  output?: Items<LcChainLlmV19Output>;
};

export type LcChainLlmV19Node = LcChainLlmV19ParamsNode;
```

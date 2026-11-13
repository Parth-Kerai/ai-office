# @n8n/n8n-nodes-langchain.memoryBufferWindow

Parameter definitions as reported by the owner's n8n instance (2026-11-13, MCP get_node_types). Source of truth for Kai: use only parameter names that appear here.

Simple Memory: lets an AI Agent remember the earlier messages of a conversation. It is kept inside n8n, so it needs no login. It is a sub-node: no main input or output. Connect it from this node to the AI Agent with a connection of type `ai_memory`:

```json
"Chat Memory": { "ai_memory": [[{ "node": "Research Agent", "type": "ai_memory", "index": 0 }]] }
```

```typescript
/**
 * Simple Memory Node - Version 1.4
 * Stores in n8n memory, so no credentials required
 */


export interface LcMemoryBufferWindowV14Params {
/**
 * Session ID
 * @builderHint Use 'Connected Chat Trigger Node' (fromInput) if there is a Chat Trigger node earlier in the workflow. Otherwise use 'Define below' (customKey).
 * @default fromInput
 */
    sessionIdType?: 'fromInput' | 'customKey' | Expression<string>;
/**
 * The key to use to store session ID in the memory
 * @displayOptions.show { sessionIdType: ["customKey"] }
 */
    sessionKey?: string | Expression<string>;
/**
 * Context Window Length
 * @hint How many past interactions the model receives as context
 * @default 5
 */
    contextWindowLength?: number | Expression<number>;
}

interface LcMemoryBufferWindowV14NodeBase {
  type: '@n8n/n8n-nodes-langchain.memoryBufferWindow';
  version: 1.4;
}

export type LcMemoryBufferWindowV14ParamsNode = LcMemoryBufferWindowV14NodeBase & {
  config: NodeConfig<LcMemoryBufferWindowV14Params>;
};

export type LcMemoryBufferWindowV14Node = LcMemoryBufferWindowV14ParamsNode;
```

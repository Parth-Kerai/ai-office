# @n8n/n8n-nodes-langchain.toolThink

Parameter definitions as reported by the owner's n8n instance (2026-11-13, MCP get_node_types). Source of truth for Kai: use only parameter names that appear here.

Think Tool: lets an AI Agent stop and reason before it answers. It fetches nothing and changes nothing. It is a sub-node: no main input or output. Connect it from this node to the AI Agent with a connection of type `ai_tool`:

```json
"Think": { "ai_tool": [[{ "node": "Research Agent", "type": "ai_tool", "index": 0 }]] }
```

```typescript
/**
 * Think Tool Node - Version 1.1
 * Invite the AI agent to do some thinking
 */


export interface LcToolThinkV11Params {
/**
 * The thinking tool's description
 * @default Use the tool to think about something. It will not obtain new information or change the database, but just append the thought to the log. Use it when complex reasoning or some cache memory is needed.
 */
    description?: string | Expression<string>;
}

interface LcToolThinkV11NodeBase {
  type: '@n8n/n8n-nodes-langchain.toolThink';
  version: 1.1;
}

export type LcToolThinkV11ParamsNode = LcToolThinkV11NodeBase & {
  config: NodeConfig<LcToolThinkV11Params>;
};

export type LcToolThinkV11Node = LcToolThinkV11ParamsNode;
```

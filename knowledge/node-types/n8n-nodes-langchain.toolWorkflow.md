# @n8n/n8n-nodes-langchain.toolWorkflow

Parameter definitions as reported by the owner's n8n instance (2026-11-13, MCP get_node_types). Source of truth for Kai: use only parameter names that appear here.

Call n8n Workflow Tool: gives an AI Agent another n8n workflow as a tool, so any n8n steps can be packaged as something the agent may call. `description` tells the agent what the tool does and when to use it. It is a sub-node: no main input or output. Connect it from this node to the AI Agent with a connection of type `ai_tool`:

```json
"Search YouTube": { "ai_tool": [[{ "node": "Research Agent", "type": "ai_tool", "index": 0 }]] }
```

The workflow it runs is a separate workflow that starts with an Execute Workflow Trigger. Its ID is only known once that workflow exists in n8n: use a placeholder such as `REPLACE_WITH_WORKFLOW_ID` and list it under `uncertain`.

```typescript
/**
 * Call n8n Workflow Tool Node - Version 2.2
 * Uses another n8n workflow as a tool. Allows packaging any n8n node(s) as a tool.
 */


// Helper types for special n8n fields
type ResourceMapperField = { id?: string; displayName?: string; required?: boolean; defaultMatch?: boolean; display?: boolean; type?: string; canBeUsedToMatch?: boolean; [key: string]: unknown };
type ResourceMapperCommon = { matchingColumns?: string[]; cachedResultName?: string; [key: string]: unknown };
type ResourceMapperValue = ResourceMapperCommon & { mappingMode: string; value?: null | Record<string, unknown>; schema?: ResourceMapperField[] };

export interface LcToolWorkflowV22Params {
  description?: string | Expression<string>;
/**
 * Where to get the workflow to execute from
 * @default database
 */
    source?: 'database' | 'parameter' | Expression<string>;
/**
 * Workflow
 * @displayOptions.show { source: ["database"] }
 */
    workflowId?: { __rl: true; mode: 'list' | 'id'; value: string | number; cachedResultName?: string; cachedResultUrl?: string } | Expression<string>;
/**
 * Workflow Inputs
 * @displayOptions.show { source: ["database"] }
 * @displayOptions.hide { workflowId: [""] }
 * @default {"mappingMode":"defineBelow","value":null}
 */
    workflowInputs?: ResourceMapperValue;
/**
 * The workflow JSON code to execute
 * @displayOptions.show { source: ["parameter"] }
 */
    workflowJson?: IDataObject | string | Expression<string>;
}

interface LcToolWorkflowV22NodeBase {
  type: '@n8n/n8n-nodes-langchain.toolWorkflow';
  version: 2.2;
}

export type LcToolWorkflowV22ParamsNode = LcToolWorkflowV22NodeBase & {
  config: NodeConfig<LcToolWorkflowV22Params>;
};

export type LcToolWorkflowV22Node = LcToolWorkflowV22ParamsNode;
```

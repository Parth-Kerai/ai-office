# n8n-nodes-base.errorTrigger

Parameter definitions as reported by the owner's n8n instance (2026-11-12, MCP get_node_types). Source of truth for Kai: use only parameter names that appear here.

```typescript
/**
 * Error Trigger Node - Version 1
 * Triggers the workflow when another workflow has an error
 */


export interface ErrorTriggerV1Params {
}

interface ErrorTriggerV1NodeBase {
  type: 'n8n-nodes-base.errorTrigger';
  version: 1;
  isTrigger: true;
}

export type ErrorTriggerV1ParamsNode = ErrorTriggerV1NodeBase & {
  config: NodeConfig<ErrorTriggerV1Params>;
};

export type ErrorTriggerV1Node = ErrorTriggerV1ParamsNode;
```

---

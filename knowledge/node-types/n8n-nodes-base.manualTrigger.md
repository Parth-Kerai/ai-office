# n8n-nodes-base.manualTrigger

Parameter definitions as reported by the owner's n8n instance (2026-11-12, MCP get_node_types). Source of truth for Kai: use only parameter names that appear here.

```typescript
/**
 * Manual Trigger Node - Version 1
 * Runs the flow on clicking a button in n8n
 */


export interface ManualTriggerV1Params {
}

interface ManualTriggerV1NodeBase {
  type: 'n8n-nodes-base.manualTrigger';
  version: 1;
  isTrigger: true;
}

export type ManualTriggerV1ParamsNode = ManualTriggerV1NodeBase & {
  config: NodeConfig<ManualTriggerV1Params>;
};

export type ManualTriggerV1Node = ManualTriggerV1ParamsNode;
```

---

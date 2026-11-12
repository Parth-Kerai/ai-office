# n8n-nodes-base.noOp

Parameter definitions as reported by the owner's n8n instance (2026-11-12, MCP get_node_types). Source of truth for Kai: use only parameter names that appear here.

```typescript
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

export type NoOpV1ParamsNode = NoOpV1NodeBase & {
  config: NodeConfig<NoOpV1Params>;
};

export type NoOpV1Node = NoOpV1ParamsNode;
```

---

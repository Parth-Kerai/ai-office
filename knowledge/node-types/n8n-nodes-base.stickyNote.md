# n8n-nodes-base.stickyNote

Parameter definitions as reported by the owner's n8n instance (2026-11-12, MCP get_node_types). Source of truth for Kai: use only parameter names that appear here.

```typescript
/**
 * Sticky Note Node - Version 1
 * Make your workflow easier to understand
 */


export interface StickyNoteV1Params {
  content?: string | Expression<string>;
  height?: number | Expression<number>;
  width?: number | Expression<number>;
  color?: number | Expression<number>;
}

interface StickyNoteV1NodeBase {
  type: 'n8n-nodes-base.stickyNote';
  version: 1;
}

export type StickyNoteV1ParamsNode = StickyNoteV1NodeBase & {
  config: NodeConfig<StickyNoteV1Params>;
};

export type StickyNoteV1Node = StickyNoteV1ParamsNode;
```

---

# How Pragma Migrate works

```mermaid
flowchart LR
  A["Vanilla design in Figma"] --> B["Scan"]
  M[("Shared mapping")] --> B
  B --> C["Coverage report"]
  C -->|"ready"| D["Swap to Pragma, one click, reversible"]
  C -->|"gaps"| E["Triage"]
  E --> F["Pragma MCP decides the mapping"]
  F --> M
  classDef pragma fill:#E8DDF7,stroke:#7B3FBF,stroke-width:2px
  class F pragma
```

1. **Scan** a frame or page against the shared mapping: component instances
   by key and text layers by text style.
2. **Coverage report** shows what is already Pragma, what can be swapped now,
   and what still needs a contribution, for components and typography.
3. **Swap** ready components and text styles in one click; the frame's
   `semantic-typography` mode is set to apps or sites. Revert restores both.
4. **Triage** anything unmapped: Pragma MCP (`block_lookup`, `modifier_lookup`,
   `token_lookup` for typography) decides the target or records the
   contribution gap, and the decision is saved to the mapping so every later
   scan uses it.

Pragma MCP is only used in step 4. Scans and swaps read the mapping alone, so
they are fast and repeatable.

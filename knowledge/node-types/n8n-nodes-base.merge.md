# n8n-nodes-base.merge

Parameter definitions as reported by the owner's n8n instance (2026-11-12, MCP get_node_types). Source of truth for Kai: use only parameter names that appear here.

```typescript
// No mode discriminator was given — definitions for all 4 modes of 'n8n-nodes-base.merge' follow (pass `mode` to fetch a single one).

// ── mode: append ──
/**
 * Merge Node - Version 3.2
 * Discriminator: mode=append
 */


/** Output items of each input, one after the other */
export type MergeV32AppendParams = {
  mode: 'append';
/**
 * The number of data inputs you want to merge. The node waits for all connected inputs to be executed.
 * @default 2
 */
    numberInputs?: 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10;
};

export type MergeV32AppendNode = {
  type: 'n8n-nodes-base.merge';
  version: 3.2;
  isTrigger: true;
  config: NodeConfig<MergeV32AppendParams>;
};

// ── mode: choose_branch ──
/**
 * Merge Node - Version 3.2
 * Discriminator: mode=chooseBranch
 */


/** Output data from a specific branch, without modifying it */
export type MergeV32ChooseBranchParams = {
  mode: 'chooseBranch';
/**
 * The number of data inputs you want to merge. The node waits for all connected inputs to be executed.
 * @default 2
 */
    numberInputs?: 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10;
/**
 * Output Type
 * @default waitForAll
 */
    chooseBranchMode?: 'waitForAll' | Expression<string>;
/**
 * Output
 * @displayOptions.show { chooseBranchMode: ["waitForAll"] }
 * @default specifiedInput
 */
    output?: 'specifiedInput' | 'empty' | Expression<string>;
/**
 * The number of the input to use data of
 * @loadOptionsMethod getInputs
 * @displayOptions.show { output: ["specifiedInput"] }
 * @default 1
 */
    useDataOfInput?: string | Expression<string>;
};

export type MergeV32ChooseBranchNode = {
  type: 'n8n-nodes-base.merge';
  version: 3.2;
  isTrigger: true;
  config: NodeConfig<MergeV32ChooseBranchParams>;
};

// ── mode: combine ──
/**
 * Merge Node - Version 3.2
 * Discriminator: mode=combine
 */


/** Merge matching items together */
export type MergeV32CombineParams = {
  mode: 'combine';
/**
 * How input data should be merged
 * @default combineByFields
 */
    combineBy?: 'combineByFields' | 'combineByPosition' | 'combineAll';
/**
 * Options
 * @displayOptions.show { combineBy: ["combineAll"] }
 * @default {}
 */
    options?: {
    /** Clash Handling
     * @default {"values":{"resolveClash":"preferLast","mergeMode":"deepMerge","overrideEmpty":false}}
     */
    clashHandling?: {
        /** Values
     */
    values?: {
      /** When Field Values Clash
       * @loadOptionsMethod getResolveClashOptions
       */
      resolveClash?: string | Expression<string>;
      /** Merging Nested Fields
       * @hint How to merge when there are sub-fields below the top-level ones
       * @displayOptions.show { resolveClash: [{"_cnd":{"not":"addSuffix"}}] }
       * @default deepMerge
       */
      mergeMode?: 'deepMerge' | 'shallowMerge' | Expression<string>;
      /** Whether to override the preferred input version for a field if it is empty and the other version isn't. Here 'empty' means undefined, null or an empty string.
       * @displayOptions.show { resolveClash: [{"_cnd":{"not":"addSuffix"}}] }
       * @default false
       */
      overrideEmpty?: boolean | Expression<boolean>;
    };
  };
    /** Whether to tolerate small type differences when comparing fields. E.g. the number 3 and the string '3' are treated as the same.
     * @default false
     */
    fuzzyCompare?: boolean | Expression<boolean>;
    /** Whether to disallow referencing child fields using `parent.child` in the field name
     * @default false
     */
    disableDotNotation?: boolean | Expression<boolean>;
    /** Multiple Matches
     * @displayOptions.show { /joinMode: ["keepMatches"], /outputDataFrom: ["both"] }
     * @displayOptions.show { /joinMode: ["enrichInput1", "enrichInput2", "keepEverything"] }
     * @default all
     */
    multipleMatches?: 'all' | 'first' | Expression<string>;
    /** Whether unpaired items should be included in the result when there are differing numbers of items among the inputs
     * @default false
     */
    includeUnpaired?: boolean | Expression<boolean>;
  };
/**
 * Whether name(s) of field to match are different in input 1 and input 2
 * @displayOptions.show { combineBy: ["combineByFields"] }
 * @default false
 */
    advanced?: boolean | Expression<boolean>;
/**
 * Specify the fields to use for matching input items
 * @hint Drag or type the input field name
 * @displayOptions.show { advanced: [false], combineBy: ["combineByFields"] }
 */
    fieldsToMatchString?: string | Expression<string>;
/**
 * Specify the fields to use for matching input items
 * @displayOptions.show { advanced: [true], combineBy: ["combineByFields"] }
 * @default {"values":[{"field1":"","field2":""}]}
 */
    mergeByFields?: {
        /** Values
     */
    values?: Array<{
      /** Input 1 Field
       * @hint Drag or type the input field name
       */
      field1?: string | Expression<string>;
      /** Input 2 Field
       * @hint Drag or type the input field name
       */
      field2?: string | Expression<string>;
    }>;
  };
/**
 * How to select the items to send to output
 * @displayOptions.show { combineBy: ["combineByFields"] }
 * @default keepMatches
 */
    joinMode?: 'keepMatches' | 'keepNonMatches' | 'keepEverything' | 'enrichInput1' | 'enrichInput2' | Expression<string>;
/**
 * Output Data From
 * @displayOptions.show { joinMode: ["keepMatches"], combineBy: ["combineByFields"] }
 * @default both
 */
    outputDataFrom?: 'both' | 'input1' | 'input2' | Expression<string>;
/**
 * The number of data inputs you want to merge. The node waits for all connected inputs to be executed.
 * @displayOptions.show { combineBy: ["combineByPosition"] }
 * @default 2
 */
    numberInputs?: 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10;
};

export type MergeV32CombineNode = {
  type: 'n8n-nodes-base.merge';
  version: 3.2;
  isTrigger: true;
  config: NodeConfig<MergeV32CombineParams>;
};

// ── mode: combine_by_sql ──
/**
 * Merge Node - Version 3.2
 * Discriminator: mode=combineBySql
 */


/** Write a query to do the merge */
export type MergeV32CombineBySqlParams = {
  mode: 'combineBySql';
/**
 * The number of data inputs you want to merge. The node waits for all connected inputs to be executed.
 * @default 2
 */
    numberInputs?: 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10;
/**
 * Input data available as tables with corresponding number, e.g. input1, input2
 * @hint Supports &lt;a href="https://github.com/alasql/alasql/wiki/Supported-SQL-statements" target="_blank"&gt;most&lt;/a&gt; of the SQL-99 language
 * @default SELECT * FROM input1 LEFT JOIN input2 ON input1.name = input2.id
 */
    query?: string;
/**
 * Options
 * @default {}
 */
    options?: {
    /** What to return if the query executed successfully but returned no results
     * @default empty
     */
    emptyQueryResult?: 'success' | 'empty' | Expression<string>;
    /** Comma-separated list of values to use as query parameters. Reference them in the query with ? placeholders. &lt;a href="https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.merge/#use-query-parameters" target="_blank"&gt;More info&lt;/a&gt;.
     * @hint Reference query parameters with ? placeholders
     */
    queryParameters?: string | Expression<string>;
  };
};

export type MergeV32CombineBySqlNode = {
  type: 'n8n-nodes-base.merge';
  version: 3.2;
  isTrigger: true;
  config: NodeConfig<MergeV32CombineBySqlParams>;
};
```

---

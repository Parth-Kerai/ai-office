# n8n-nodes-base.googleSheets

Parameter definitions as reported by the owner's n8n instance (2026-11-12, MCP get_node_types). Source of truth for Kai: use only parameter names that appear here.

```typescript
/**
 * Google Sheets Node - Version 4.7
 * Discriminator: resource=sheet, operation=append
 */


// Helper types for special n8n fields
type ResourceMapperField = { id?: string; displayName?: string; required?: boolean; defaultMatch?: boolean; display?: boolean; type?: string; canBeUsedToMatch?: boolean; [key: string]: unknown };
type ResourceMapperCommon = { matchingColumns?: string[]; cachedResultName?: string; [key: string]: unknown };
type ResourceMapperValue = ResourceMapperCommon & { mappingMode: string; value?: null | Record<string, unknown>; schema?: ResourceMapperField[] };

interface Credentials {
  googleApi: CredentialReference;
  googleSheetsOAuth2Api: CredentialReference;
}

/** Create a new row in a sheet */
export type GoogleSheetsV47SheetAppendParams = {
  /**
   * <patterns>
   * <pattern title="autoMapInputData — maps $json fields to sheet columns automatically">
   * columns: {
   *   mappingMode: 'autoMapInputData',
   *   value: {},
   *   schema: [
   *     { id: 'Name', displayName: 'Name', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: true },
   *     { id: 'Email', displayName: 'Email', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false }
   *   ]
   * }
   * </pattern>
   * <pattern title="defineBelow — explicit expression mapping">
   * columns: {
   *   mappingMode: 'defineBelow',
   *   value: { name: expr('{{ $json.name }}'), email: expr('{{ $json.email }}') },
   *   schema: [
   *     { id: 'name', displayName: 'name', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: true },
   *     { id: 'email', displayName: 'email', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: true }
   *   ]
   * }
   * </pattern>
   * </patterns>
   */
  resource: 'sheet';
  operation: 'append';
  authentication?: 'serviceAccount' | 'oAuth2' | Expression<string>;
/**
 * Document
 * @builderHint Default to mode: 'list', which is easiest for users to set up: it gives them the From-list picker at setup. Use mode: 'id' only when the user supplied a concrete spreadsheet ID; otherwise use mode: 'list' with an empty value and a cachedResultName placeholder (e.g. the sheet name from the prompt). Never invent or fabricate a spreadsheet ID. Resource locator value must be `{ __rl: true, mode, value }`, not a plain string or `expr()` wrapper.
 * @searchListMethod spreadSheetsSearch
 * @default {"mode":"list","value":""}
 */
    documentId?: { __rl: true; mode: 'list' | 'url' | 'id'; value: string; cachedResultName?: string };
/**
 * Sheet
 * @builderHint Default to mode: 'list' when you have a real numeric sheet ID (gid) from explored resources. If you only know the sheet by its name, use mode: 'name' with that name — a title placed in list or id mode cannot resolve. Resource locator value must be `{ __rl: true, mode, value }` — never a plain string or `expr()` wrapper.
 * @searchListMethod sheetsSearch
 * @default {"mode":"list","value":""}
 */
    sheetName?: { __rl: true; mode: 'list' | 'url' | 'id' | 'name'; value: string; cachedResultName?: string };
/**
 * Columns
 * @builderHint Pass the full resourceMapper object: { mappingMode, value, schema }. A bare string like 'autoMapInputData' fails validation. `append` is plain insert — do NOT add `matchingColumns` here (that is for the `appendOrUpdate` and `update` operations).
 * @displayOptions.hide { sheetName: [""] }
 * @default {"mappingMode":"defineBelow","value":null}
 */
    columns?: ResourceMapperValue;
/**
 * Options
 * @displayOptions.hide { sheetName: [""] }
 * @default {}
 */
    options?: {
    /** Determines how data should be interpreted
     * @default USER_ENTERED
     */
    cellFormat?: 'USER_ENTERED' | 'RAW' | Expression<string>;
    /** Data Location on Sheet
     * @default {"values":{}}
     */
    locationDefine?: {
        /** Values
     */
    values?: {
      /** Index of the row which contains the keys. Starts at 1. The incoming node data is matched to the keys for assignment. The matching is case sensitive.
       * @default 1
       */
      headerRow?: number | Expression<number>;
    };
  };
    /** What do to with fields that don't match any columns in the Google Sheet
     * @displayOptions.show { /dataMode: ["autoMapInputData"] }
     * @displayOptions.show { /columns.mappingMode: ["autoMapInputData"] }
     * @default insertInNewColumn
     */
    handlingExtraData?: 'insertInNewColumn' | 'ignoreIt' | 'error' | Expression<string>;
    /** Whether to use append instead of update(default), this is more efficient but in some cases data might be misaligned
     * @hint Use if your sheet has no gaps between rows or columns
     * @default false
     */
    useAppend?: boolean | Expression<boolean>;
  };
};

export type GoogleSheetsV47SheetAppendNode = {
  type: 'n8n-nodes-base.googleSheets';
  version: 4.7;
  config: NodeConfig<GoogleSheetsV47SheetAppendParams> & { credentials?: Credentials };
};
```

---

```typescript
/**
 * Google Sheets Node - Version 4.7
 * Discriminator: resource=sheet, operation=appendOrUpdate
 */


// Helper types for special n8n fields
type ResourceMapperField = { id?: string; displayName?: string; required?: boolean; defaultMatch?: boolean; display?: boolean; type?: string; canBeUsedToMatch?: boolean; [key: string]: unknown };
type ResourceMapperCommon = { matchingColumns?: string[]; cachedResultName?: string; [key: string]: unknown };
type ResourceMapperValue = ResourceMapperCommon & { mappingMode: string; value?: null | Record<string, unknown>; schema?: ResourceMapperField[] };

interface Credentials {
  googleApi: CredentialReference;
  googleSheetsOAuth2Api: CredentialReference;
}

/** Append a new row or update an existing one (upsert) */
export type GoogleSheetsV47SheetAppendOrUpdateParams = {
  /**
   * <patterns>
   * <pattern title="autoMapInputData — maps $json fields to sheet columns automatically">
   * columns: {
   *   mappingMode: 'autoMapInputData',
   *   value: {},
   *   schema: [
   *     { id: 'Name', displayName: 'Name', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: true },
   *     { id: 'Email', displayName: 'Email', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false }
   *   ]
   * }
   * </pattern>
   * <pattern title="defineBelow — explicit expression mapping">
   * columns: {
   *   mappingMode: 'defineBelow',
   *   value: { name: expr('{{ $json.name }}'), email: expr('{{ $json.email }}') },
   *   schema: [
   *     { id: 'name', displayName: 'name', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: true },
   *     { id: 'email', displayName: 'email', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: true }
   *   ]
   * }
   * </pattern>
   * </patterns>
   */
  resource: 'sheet';
  operation: 'appendOrUpdate';
  authentication?: 'serviceAccount' | 'oAuth2' | Expression<string>;
/**
 * Document
 * @builderHint Default to mode: 'list', which is easiest for users to set up: it gives them the From-list picker at setup. Use mode: 'id' only when the user supplied a concrete spreadsheet ID; otherwise use mode: 'list' with an empty value and a cachedResultName placeholder (e.g. the sheet name from the prompt). Never invent or fabricate a spreadsheet ID. Resource locator value must be `{ __rl: true, mode, value }`, not a plain string or `expr()` wrapper.
 * @searchListMethod spreadSheetsSearch
 * @default {"mode":"list","value":""}
 */
    documentId?: { __rl: true; mode: 'list' | 'url' | 'id'; value: string; cachedResultName?: string };
/**
 * Sheet
 * @builderHint Default to mode: 'list' when you have a real numeric sheet ID (gid) from explored resources. If you only know the sheet by its name, use mode: 'name' with that name — a title placed in list or id mode cannot resolve. Resource locator value must be `{ __rl: true, mode, value }` — never a plain string or `expr()` wrapper.
 * @searchListMethod sheetsSearch
 * @default {"mode":"list","value":""}
 */
    sheetName?: { __rl: true; mode: 'list' | 'url' | 'id' | 'name'; value: string; cachedResultName?: string };
/**
 * Columns
 * @builderHint Pass the full resourceMapper object: { mappingMode, value, schema, matchingColumns }. `matchingColumns` is REQUIRED for this operation — it must be a non-empty `string[]` of header names that uniquely identify the row to update; without it the node throws 'Could not get parameter' at runtime. Use the `append` operation instead if there is no key column to match on. A bare string like 'autoMapInputData' silently fails validation; always send the full resourceMapper object.
 * @displayOptions.hide { sheetName: [""] }
 * @default {"mappingMode":"defineBelow","value":null}
 */
    columns?: ResourceMapperValue;
/**
 * Options
 * @displayOptions.hide { sheetName: [""] }
 * @default {}
 */
    options?: {
    /** Determines how data should be interpreted
     * @default USER_ENTERED
     */
    cellFormat?: 'USER_ENTERED' | 'RAW' | Expression<string>;
    /** Data Location on Sheet
     * @default {"values":{}}
     */
    locationDefine?: {
        /** Values
     */
    values?: {
      /** Index is relative to the set 'Range', first row index is 1
       * @hint Index of the row which contains the column names
       * @default 1
       */
      headerRow?: number | Expression<number>;
      /** Index is relative to the set 'Range', first row index is 1
       * @hint Index of first row which contains the actual data
       * @default 2
       */
      firstDataRow?: number | Expression<number>;
    };
  };
    /** What do to with fields that don't match any columns in the Google Sheet
     * @displayOptions.show { /dataMode: ["autoMapInputData"] }
     * @displayOptions.show { /columns.mappingMode: ["autoMapInputData"] }
     * @default insertInNewColumn
     */
    handlingExtraData?: 'insertInNewColumn' | 'ignoreIt' | 'error' | Expression<string>;
    /** Whether to use append instead of update(default), this is more efficient but in some cases data might be misaligned
     * @hint Use if your sheet has no gaps between rows or columns
     * @default false
     */
    useAppend?: boolean | Expression<boolean>;
  };
};

export type GoogleSheetsV47SheetAppendOrUpdateNode = {
  type: 'n8n-nodes-base.googleSheets';
  version: 4.7;
  config: NodeConfig<GoogleSheetsV47SheetAppendOrUpdateParams> & { credentials?: Credentials };
};
```

---

```typescript
/**
 * Google Sheets Node - Version 4.7
 * Discriminator: resource=sheet, operation=read
 */


interface Credentials {
  googleApi: CredentialReference;
  googleSheetsOAuth2Api: CredentialReference;
}

/** Retrieve one or more rows from a sheet */
export type GoogleSheetsV47SheetReadParams = {
  resource: 'sheet';
  operation: 'read';
  authentication?: 'serviceAccount' | 'oAuth2' | Expression<string>;
/**
 * Document
 * @builderHint Default to mode: 'list', which is easiest for users to set up: it gives them the From-list picker at setup. Use mode: 'id' only when the user supplied a concrete spreadsheet ID; otherwise use mode: 'list' with an empty value and a cachedResultName placeholder (e.g. the sheet name from the prompt). Never invent or fabricate a spreadsheet ID. Resource locator value must be `{ __rl: true, mode, value }`, not a plain string or `expr()` wrapper.
 * @searchListMethod spreadSheetsSearch
 * @default {"mode":"list","value":""}
 */
    documentId?: { __rl: true; mode: 'list' | 'url' | 'id'; value: string; cachedResultName?: string };
/**
 * Sheet
 * @builderHint Default to mode: 'list' when you have a real numeric sheet ID (gid) from explored resources. If you only know the sheet by its name, use mode: 'name' with that name — a title placed in list or id mode cannot resolve. Resource locator value must be `{ __rl: true, mode, value }` — never a plain string or `expr()` wrapper.
 * @searchListMethod sheetsSearch
 * @default {"mode":"list","value":""}
 */
    sheetName?: { __rl: true; mode: 'list' | 'url' | 'id' | 'name'; value: string; cachedResultName?: string };
/**
 * Filters
 * @displayOptions.hide { sheetName: [""] }
 * @default {}
 */
    filtersUI?: {
        /** Filter
     */
    values?: Array<{
      /** Choose from the list, or specify an ID using an &lt;a href="https://docs.n8n.io/code/expressions/"&gt;expression&lt;/a&gt;
       * @loadOptionsMethod getSheetHeaderRowWithGeneratedColumnNames
       */
      lookupColumn?: string | Expression<string>;
      /** Value
       * @hint The column must have this value to be matched
       */
      lookupValue?: string | Expression<string>;
    }>;
  };
/**
 * How to combine the conditions defined in "Filters": AND requires all conditions to be true, OR requires at least one condition to be true
 * @displayOptions.hide { sheetName: [""] }
 * @default AND
 */
    combineFilters?: 'AND' | 'OR' | Expression<string>;
/**
 * Options
 * @displayOptions.hide { sheetName: [""] }
 * @default {}
 */
    options?: {
    /** Data Location on Sheet
     * @default {"values":{"rangeDefinition":"detectAutomatically"}}
     */
    dataLocationOnSheet?: {
        /** Values
     */
    values?: {
      /** Range Definition
       */
      rangeDefinition?: 'detectAutomatically' | 'specifyRangeA1' | 'specifyRange' | Expression<string>;
      /** Read Rows Until
       * @displayOptions.show { rangeDefinition: ["detectAutomatically"] }
       * @default lastRowInSheet
       */
      readRowsUntil?: 'firstEmptyRow' | 'lastRowInSheet' | Expression<string>;
      /** Index is relative to the set 'Range', first row index is 1
       * @hint Index of the row which contains the column names
       * @displayOptions.show { rangeDefinition: ["specifyRange"] }
       * @default 1
       */
      headerRow?: number | Expression<number>;
      /** Index is relative to the set 'Range', first row index is 1
       * @hint Index of first row which contains the actual data
       * @displayOptions.show { rangeDefinition: ["specifyRange"] }
       * @default 2
       */
      firstDataRow?: number | Expression<number>;
      /** The table range to read from or to append data to. See the Google &lt;a href="https://developers.google.com/sheets/api/guides/values#writing"&gt;documentation&lt;/a&gt; for the details.
       * @hint You can specify both the rows and the columns, e.g. C4:E7
       * @displayOptions.show { rangeDefinition: ["specifyRangeA1"] }
       */
      range?: string | Expression<string>;
    };
  };
    /** Output Formatting
     * @default {"values":{"general":"UNFORMATTED_VALUE","date":"FORMATTED_STRING"}}
     */
    outputFormatting?: {
        /** Values
     */
    values?: {
      /** Determines how values should be rendered in the output
       */
      general?: 'UNFORMATTED_VALUE' | 'FORMATTED_VALUE' | 'FORMULA' | Expression<string>;
      /** Date Formatting
       */
      date?: 'FORMATTED_STRING' | 'SERIAL_NUMBER' | Expression<string>;
    };
  };
    /** Whether to select the first row of the sheet or the first matching row (if filters are set)
     * @default false
     */
    returnFirstMatch?: boolean | Expression<boolean>;
  };
};

export type GoogleSheetsV47SheetReadNode = {
  type: 'n8n-nodes-base.googleSheets';
  version: 4.7;
  config: NodeConfig<GoogleSheetsV47SheetReadParams> & { credentials?: Credentials };
};
```

---

```typescript
/**
 * Google Sheets Node - Version 4.7
 * Discriminator: resource=sheet, operation=update
 */


// Helper types for special n8n fields
type ResourceMapperField = { id?: string; displayName?: string; required?: boolean; defaultMatch?: boolean; display?: boolean; type?: string; canBeUsedToMatch?: boolean; [key: string]: unknown };
type ResourceMapperCommon = { matchingColumns?: string[]; cachedResultName?: string; [key: string]: unknown };
type ResourceMapperValue = ResourceMapperCommon & { mappingMode: string; value?: null | Record<string, unknown>; schema?: ResourceMapperField[] };

interface Credentials {
  googleApi: CredentialReference;
  googleSheetsOAuth2Api: CredentialReference;
}

/** Update an existing row in a sheet */
export type GoogleSheetsV47SheetUpdateParams = {
  /**
   * <patterns>
   * <pattern title="autoMapInputData — maps $json fields to sheet columns automatically">
   * columns: {
   *   mappingMode: 'autoMapInputData',
   *   value: {},
   *   schema: [
   *     { id: 'Name', displayName: 'Name', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: true },
   *     { id: 'Email', displayName: 'Email', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false }
   *   ]
   * }
   * </pattern>
   * <pattern title="defineBelow — explicit expression mapping">
   * columns: {
   *   mappingMode: 'defineBelow',
   *   value: { name: expr('{{ $json.name }}'), email: expr('{{ $json.email }}') },
   *   schema: [
   *     { id: 'name', displayName: 'name', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: true },
   *     { id: 'email', displayName: 'email', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: true }
   *   ]
   * }
   * </pattern>
   * </patterns>
   */
  resource: 'sheet';
  operation: 'update';
  authentication?: 'serviceAccount' | 'oAuth2' | Expression<string>;
/**
 * Document
 * @builderHint Default to mode: 'list', which is easiest for users to set up: it gives them the From-list picker at setup. Use mode: 'id' only when the user supplied a concrete spreadsheet ID; otherwise use mode: 'list' with an empty value and a cachedResultName placeholder (e.g. the sheet name from the prompt). Never invent or fabricate a spreadsheet ID. Resource locator value must be `{ __rl: true, mode, value }`, not a plain string or `expr()` wrapper.
 * @searchListMethod spreadSheetsSearch
 * @default {"mode":"list","value":""}
 */
    documentId?: { __rl: true; mode: 'list' | 'url' | 'id'; value: string; cachedResultName?: string };
/**
 * Sheet
 * @builderHint Default to mode: 'list' when you have a real numeric sheet ID (gid) from explored resources. If you only know the sheet by its name, use mode: 'name' with that name — a title placed in list or id mode cannot resolve. Resource locator value must be `{ __rl: true, mode, value }` — never a plain string or `expr()` wrapper.
 * @searchListMethod sheetsSearch
 * @default {"mode":"list","value":""}
 */
    sheetName?: { __rl: true; mode: 'list' | 'url' | 'id' | 'name'; value: string; cachedResultName?: string };
/**
 * Columns
 * @builderHint Pass the full resourceMapper object: { mappingMode, value, schema, matchingColumns }. `matchingColumns` is REQUIRED for this operation — it must be a non-empty `string[]` of header names that uniquely identify the row to update; without it the node throws 'Could not get parameter' at runtime. Use the `append` operation instead if there is no key column to match on. A bare string like 'autoMapInputData' silently fails validation; always send the full resourceMapper object.
 * @displayOptions.hide { sheetName: [""] }
 * @default {"mappingMode":"defineBelow","value":null}
 */
    columns?: ResourceMapperValue;
/**
 * Options
 * @displayOptions.hide { sheetName: [""] }
 * @default {}
 */
    options?: {
    /** Determines how data should be interpreted
     * @default USER_ENTERED
     */
    cellFormat?: 'USER_ENTERED' | 'RAW' | Expression<string>;
    /** Data Location on Sheet
     * @default {"values":{}}
     */
    locationDefine?: {
        /** Values
     */
    values?: {
      /** Index is relative to the set 'Range', first row index is 1
       * @hint Index of the row which contains the column names
       * @default 1
       */
      headerRow?: number | Expression<number>;
      /** Index is relative to the set 'Range', first row index is 1
       * @hint Index of first row which contains the actual data
       * @default 2
       */
      firstDataRow?: number | Expression<number>;
    };
  };
    /** What do to with fields that don't match any columns in the Google Sheet
     * @displayOptions.show { /dataMode: ["autoMapInputData"] }
     * @displayOptions.show { /columns.mappingMode: ["autoMapInputData"] }
     * @default insertInNewColumn
     */
    handlingExtraData?: 'insertInNewColumn' | 'ignoreIt' | 'error' | Expression<string>;
  };
};

export type GoogleSheetsV47SheetUpdateNode = {
  type: 'n8n-nodes-base.googleSheets';
  version: 4.7;
  config: NodeConfig<GoogleSheetsV47SheetUpdateParams> & { credentials?: Credentials };
};
```

---

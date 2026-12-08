import type { N8nDataTable, N8nTableUsers } from "../n8n-client";
import type { OwnLists } from "./check";

/**
 * n8n's own data tables, for Kai's check (the owner's request of 2026-12-08).
 *
 * A Data Table step takes no login: n8n keeps the tables itself. n8n's lookup
 * tool reads a list only through a login, so the table and the columns of
 * such a step could never be looked up, and every table chooser reached n8n
 * empty. This file reads them through n8n's public API instead.
 *
 * It is the ONE place in Kai's check that knows a kind of step by name. The
 * check itself names no app: it reads n8n's definition of each step and asks
 * for the lists the definition names. A list n8n keeps itself has no login to
 * be read through, and n8n has no general way to ask for one, so the two
 * lists of this one step ("tableSearch", "getDataTableColumns", the names its
 * own definition uses) are answered here. Do not add other apps to this file:
 * an app with a login is read through that login, by the check.
 *
 * Read-only: a table's name, its columns and what uses it. Never a row.
 */

export const DATA_TABLE = "n8n-nodes-base.dataTable";

/** The columns n8n gives every data table itself: its definition of the step uses them as defaults and returns them with every row. */
export const SYSTEM_COLUMNS = ["id", "createdAt", "updatedAt"];

/** What this file needs from the n8n client (lib/n8n-client.ts): two reads. */
export interface TableSource {
  listDataTables(): Promise<N8nDataTable[]>;
  dataTableUsers(id: string): Promise<N8nTableUsers>;
}

type Chooser = { __rl?: unknown; mode?: unknown; value?: unknown; cachedResultName?: unknown };

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The one table with this name: the exact name first, then a name that differs only in capitals, when that is one table. */
export function tableNamed<T extends { name: string }>(tables: T[], name: string): T | null {
  const exact = tables.filter((t) => t.name === name);
  if (exact.length === 1) return exact[0];
  const close = tables.filter((t) => sameName(t.name, name));
  return exact.length === 0 && close.length === 1 ? close[0] : null;
}

/** What a step's table chooser says: the ID it holds, and the name it gives. A formula is neither. */
export function tableChoice(parameters: Record<string, unknown> | undefined): { id: string; name: string } {
  const rl = parameters?.dataTableId as Chooser | undefined;
  if (!rl || typeof rl !== "object" || rl.__rl !== true) return { id: "", name: "" };
  const value = typeof rl.value === "string" ? rl.value.trim() : "";
  const cached = typeof rl.cachedResultName === "string" ? rl.cachedResultName.trim() : "";
  if (value.startsWith("=")) return { id: "", name: "" };
  return String(rl.mode ?? "") === "name" ? { id: "", name: value || cached } : { id: value, name: cached };
}

/** The lists of a Data Table step, read from n8n's public API. One read of the tables serves a whole check. */
export function tableLists(source: TableSource): OwnLists {
  let tables: Promise<N8nDataTable[]> | null = null;
  const all = () => (tables ??= source.listDataTables());
  const users = new Map<string, Promise<N8nTableUsers>>();

  return {
    async list(q) {
      if (q.nodeType !== DATA_TABLE) return null;
      if (q.methodName === "tableSearch") return (await all()).map((t) => ({ name: t.name, value: t.id }));
      if (q.methodName === "getDataTableColumns") {
        const chosen = tableChoice(q.currentNodeParameters);
        const list = await all();
        const table = chosen.id ? list.find((t) => t.id === chosen.id) : chosen.name ? tableNamed(list, chosen.name) : null;
        if (!table) throw new Error(chosen.id || chosen.name ? "the data table it names was not found in your n8n" : "the data table is not chosen yet");
        return [
          ...table.columns.map((c) => ({ name: c.name, value: c.name })),
          // Rows can be found and sorted by these, but n8n fills them in itself: a step never writes them.
          ...SYSTEM_COLUMNS.map((name) => ({ name: `${name} (n8n fills this in itself: never write it)`, value: name })),
        ];
      }
      return null; // a list n8n shows only inside its editor
    },

    async usedBy(q) {
      if (q.nodeType !== DATA_TABLE || q.methodName !== "tableSearch" || !q.value) return null;
      let p = users.get(q.value);
      if (!p) users.set(q.value, (p = source.dataTableUsers(q.value)));
      const r = await p;
      return [
        ...r.users.map((u) => ({ id: u.id, name: u.name || u.id })),
        ...(r.hidden > 0 ? [{ id: "", name: `${r.hidden} more that this API key may not see` }] : []),
      ];
    },
  };
}

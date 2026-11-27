import fs from "node:fs/promises";
import path from "node:path";
import { ensureDir, fileExists } from "../utils/fs.js";
import {
  newGuid,
  quoteTmdlIdent,
  safeFileName,
  unquoteTmdlIdent,
} from "../utils/ids.js";
import { ensureTableRefInModel, removeTableRefInModel } from "./scaffold.js";

export type TmdlDataType =
  | "string"
  | "int64"
  | "double"
  | "decimal"
  | "boolean"
  | "dateTime"
  | "binary";

export type TmdlSummarizeBy =
  | "none"
  | "sum"
  | "count"
  | "min"
  | "max"
  | "average"
  | "distinctCount";

export interface ColumnDefinition {
  name: string;
  dataType: TmdlDataType;
  sourceColumn?: string;
  expression?: string;
  formatString?: string;
  summarizeBy?: TmdlSummarizeBy;
  isHidden?: boolean;
  sortByColumn?: string;
  dataCategory?: string;
  displayFolder?: string;
  description?: string;
  extendedPropertyJson?: {
    name: string;
    value: Record<string, unknown>;
  };
}

export interface PartitionDefinition {
  name?: string;
  type: "m" | "calculated";
  mode?: "import" | "directQuery" | "dual";
  source: string;
  queryGroup?: string;
}

export interface TableUpsertInput {
  name: string;
  columns?: ColumnDefinition[];
  partition?: PartitionDefinition;
  isHidden?: boolean;
  dataCategory?: string;
  description?: string;
}

export type MemberKind =
  | "column"
  | "measure"
  | "partition"
  | "hierarchy"
  | "calculationGroup"
  | "annotation"
  | "other";

export interface ParsedMemberBlock {
  kind: MemberKind;
  name: string;
  docComments: string[];
  lines: string[];
}

export interface ParsedTableTmdl {
  tableName: string;
  headerLines: string[];
  members: ParsedMemberBlock[];
}

const MEMBER_START_RE =
  /^\t(column|measure|partition|hierarchy|annotation)\s+(.+)$/;

function extractMemberName(kind: MemberKind, rest: string): string {
  const trimmed = rest.trim();
  if (kind === "annotation") {
    const eqIdx = trimmed.indexOf("=");
    return eqIdx >= 0 ? trimmed.slice(0, eqIdx).trim() : trimmed;
  }

  if (trimmed.startsWith("'")) {
    let i = 1;
    while (i < trimmed.length) {
      if (trimmed[i] === "'") {
        if (trimmed[i + 1] === "'") {
          i += 2;
          continue;
        }
        return unquoteTmdlIdent(trimmed.slice(0, i + 1));
      }
      i++;
    }
  }

  const match = trimmed.match(/^([^\s=]+)/);
  return match ? match[1] : trimmed;
}

/**
 * Parses a table .tmdl file into header lines and structured top-level member blocks
 * (columns, measures, partitions, hierarchies, calculationGroup, annotations).
 */
export function parseTableTmdl(content: string): ParsedTableTmdl {
  const rawLines = content.split(/\r?\n/);
  const headerLines: string[] = [];
  const members: ParsedMemberBlock[] = [];
  let tableName = "";
  let inMembers = false;
  let pendingDocComments: string[] = [];
  let current: ParsedMemberBlock | null = null;

  const flushCurrent = () => {
    if (current) {
      while (
        current.lines.length > 0 &&
        current.lines[current.lines.length - 1].trim() === ""
      ) {
        current.lines.pop();
      }
      members.push(current);
      current = null;
    }
  };

  for (const line of rawLines) {
    if (!tableName) {
      const tableMatch = line.match(/^table\s+(.+)$/);
      if (tableMatch) {
        tableName = unquoteTmdlIdent(tableMatch[1]);
      }
    }

    if (/^\t\/\/\//.test(line)) {
      if (current) {
        flushCurrent();
      }
      pendingDocComments.push(line);
      inMembers = true;
      continue;
    }

    if (/^\tcalculationGroup\s*$/.test(line)) {
      flushCurrent();
      inMembers = true;
      current = {
        kind: "calculationGroup",
        name: "calculationGroup",
        docComments: pendingDocComments,
        lines: [line],
      };
      pendingDocComments = [];
      continue;
    }

    const memberMatch = line.match(MEMBER_START_RE);
    if (memberMatch) {
      flushCurrent();
      inMembers = true;
      const kind = memberMatch[1] as MemberKind;
      const name = extractMemberName(kind, memberMatch[2]);
      current = {
        kind,
        name,
        docComments: pendingDocComments,
        lines: [line],
      };
      pendingDocComments = [];
      continue;
    }

    if (!inMembers) {
      headerLines.push(line);
    } else if (current) {
      current.lines.push(line);
    } else if (line.trim() !== "") {
      headerLines.push(line);
    }
  }

  flushCurrent();

  while (headerLines.length > 0 && headerLines[headerLines.length - 1].trim() === "") {
    headerLines.pop();
  }

  return { tableName, headerLines, members };
}

export function serializeTableTmdl(parsed: ParsedTableTmdl): string {
  const sections: string[] = [parsed.headerLines.join("\n")];

  for (const member of parsed.members) {
    const blockLines = [...member.docComments, ...member.lines];
    sections.push(blockLines.join("\n"));
  }

  return `${sections.join("\n\n")}\n`;
}

export function formatMultilineTmdlExpression(
  expr: string,
  indentTabs: number
): string[] {
  const prefix = "\t".repeat(indentTabs);
  const lines = expr.replace(/\r\n/g, "\n").trimEnd().split("\n");
  return lines.map((line) => (line.length > 0 ? `${prefix}${line}` : ""));
}

export function renderColumnBlock(col: ColumnDefinition): ParsedMemberBlock {
  const docComments = col.description
    ? col.description.split(/\r?\n/).map((l) => `\t/// ${l}`)
    : [];

  const lines: string[] = [];
  if (col.expression) {
    const trimmed = col.expression.trim();
    if (trimmed.includes("\n")) {
      lines.push(`\tcolumn ${quoteTmdlIdent(col.name)} =`);
      lines.push(...formatMultilineTmdlExpression(trimmed, 3));
    } else {
      lines.push(`\tcolumn ${quoteTmdlIdent(col.name)} = ${trimmed}`);
    }
  } else {
    lines.push(`\tcolumn ${quoteTmdlIdent(col.name)}`);
  }

  lines.push(`\t\tdataType: ${col.dataType}`);
  if (col.isHidden) {
    lines.push("\t\tisHidden");
  }
  if (col.formatString) {
    lines.push(`\t\tformatString: ${col.formatString}`);
  }
  if (col.displayFolder) {
    lines.push(`\t\tdisplayFolder: ${col.displayFolder}`);
  }
  if (col.dataCategory) {
    lines.push(`\t\tdataCategory: ${col.dataCategory}`);
  }
  lines.push(`\t\tlineageTag: ${newGuid()}`);
  lines.push(`\t\tsummarizeBy: ${col.summarizeBy ?? "none"}`);
  if (!col.expression) {
    lines.push(`\t\tsourceColumn: ${quoteTmdlIdent(col.sourceColumn ?? col.name)}`);
  }
  if (col.sortByColumn) {
    lines.push(`\t\tsortByColumn: ${quoteTmdlIdent(col.sortByColumn)}`);
  }
  if (col.extendedPropertyJson) {
    lines.push(
      `\t\textendedProperty ${quoteTmdlIdent(col.extendedPropertyJson.name)} =`,
      ...formatMultilineTmdlExpression(
        JSON.stringify(col.extendedPropertyJson.value, null, 2),
        3
      )
    );
  }

  return { kind: "column", name: col.name, docComments, lines };
}

export function renderPartitionBlock(
  tableName: string,
  partition: PartitionDefinition
): ParsedMemberBlock {
  const partName = partition.name ?? `${tableName}-Partition`;
  const lines: string[] = [
    `\tpartition ${quoteTmdlIdent(partName)} = ${partition.type}`,
    `\t\tmode: ${partition.mode ?? "import"}`,
  ];
  if (partition.queryGroup) {
    lines.push(`\t\tqueryGroup: ${quoteTmdlIdent(partition.queryGroup)}`);
  }
  lines.push("\t\tsource =");
  lines.push(...formatMultilineTmdlExpression(partition.source, 4));

  return { kind: "partition", name: partName, docComments: [], lines };
}

export function getTableFilePath(
  semanticModelDefDir: string,
  tableName: string
): string {
  return path.join(
    semanticModelDefDir,
    "tables",
    `${safeFileName(tableName)}.tmdl`
  );
}

export async function findTableFile(
  semanticModelDefDir: string,
  tableName: string
): Promise<string | null> {
  const direct = getTableFilePath(semanticModelDefDir, tableName);
  if (await fileExists(direct)) {
    return direct;
  }

  const tablesDir = path.join(semanticModelDefDir, "tables");
  if (!(await fileExists(tablesDir))) {
    return null;
  }

  const files = await fs.readdir(tablesDir);
  for (const f of files) {
    if (!f.endsWith(".tmdl")) continue;
    const full = path.join(tablesDir, f);
    const content = await fs.readFile(full, "utf8");
    const parsed = parseTableTmdl(content);
    if (parsed.tableName.toLowerCase() === tableName.toLowerCase()) {
      return full;
    }
  }
  return null;
}

export async function upsertTable(
  semanticModelDefDir: string,
  input: TableUpsertInput
): Promise<{ filePath: string; created: boolean }> {
  const tablesDir = path.join(semanticModelDefDir, "tables");
  await ensureDir(tablesDir);

  const existingPath = await findTableFile(semanticModelDefDir, input.name);
  let parsed: ParsedTableTmdl;
  let filePath: string;
  let created: boolean;

  if (existingPath) {
    filePath = existingPath;
    created = false;
    parsed = parseTableTmdl(await fs.readFile(existingPath, "utf8"));
  } else {
    filePath = getTableFilePath(semanticModelDefDir, input.name);
    created = true;
    const headerLines: string[] = [];
    if (input.description) {
      for (const l of input.description.split(/\r?\n/)) {
        headerLines.push(`/// ${l}`);
      }
    }
    headerLines.push(`table ${quoteTmdlIdent(input.name)}`);
    if (input.isHidden) {
      headerLines.push("\tisHidden");
    }
    if (input.dataCategory) {
      headerLines.push(`\tdataCategory: ${input.dataCategory}`);
    }
    headerLines.push(`\tlineageTag: ${newGuid()}`);
    parsed = {
      tableName: input.name,
      headerLines,
      members: [],
    };
  }

  if (input.columns) {
    for (const col of input.columns) {
      const rendered = renderColumnBlock(col);
      const idx = parsed.members.findIndex(
        (m) => m.kind === "column" && m.name.toLowerCase() === col.name.toLowerCase()
      );
      if (idx >= 0) {
        parsed.members[idx] = rendered;
      } else {
        const partIdx = parsed.members.findIndex((m) => m.kind === "partition");
        if (partIdx >= 0) {
          parsed.members.splice(partIdx, 0, rendered);
        } else {
          parsed.members.push(rendered);
        }
      }
    }
  }

  if (input.partition) {
    const rendered = renderPartitionBlock(input.name, input.partition);
    const idx = parsed.members.findIndex(
      (m) =>
        m.kind === "partition" &&
        (input.partition?.name
          ? m.name.toLowerCase() === input.partition.name.toLowerCase()
          : true)
    );
    if (idx >= 0) {
      parsed.members[idx] = rendered;
    } else {
      parsed.members.push(rendered);
    }
  }

  await fs.writeFile(filePath, serializeTableTmdl(parsed), "utf8");
  await ensureTableRefInModel(semanticModelDefDir, input.name);

  return { filePath, created };
}

export async function deleteTable(
  semanticModelDefDir: string,
  tableName: string
): Promise<boolean> {
  const existingPath = await findTableFile(semanticModelDefDir, tableName);
  if (!existingPath) {
    return false;
  }
  await fs.unlink(existingPath);
  await removeTableRefInModel(semanticModelDefDir, tableName);
  return true;
}

export interface TableSummary {
  name: string;
  filePath: string;
  columns: string[];
  measures: string[];
  hierarchies: string[];
  isCalculationGroup: boolean;
  partitions: Array<{ name: string; type: string; source: string }>;
}

export async function listTables(
  semanticModelDefDir: string
): Promise<TableSummary[]> {
  const tablesDir = path.join(semanticModelDefDir, "tables");
  if (!(await fileExists(tablesDir))) {
    return [];
  }

  const files = (await fs.readdir(tablesDir))
    .filter((f) => f.endsWith(".tmdl"))
    .sort();
  const summaries: TableSummary[] = [];

  for (const file of files) {
    const filePath = path.join(tablesDir, file);
    const content = await fs.readFile(filePath, "utf8");
    const parsed = parseTableTmdl(content);

    const columns = parsed.members
      .filter((m) => m.kind === "column")
      .map((m) => m.name);

    const measures = parsed.members
      .filter((m) => m.kind === "measure")
      .map((m) => m.name);

    const hierarchies = parsed.members
      .filter((m) => m.kind === "hierarchy")
      .map((m) => m.name);

    const isCalculationGroup = parsed.members.some(
      (m) => m.kind === "calculationGroup"
    );

    const partitions = parsed.members
      .filter((m) => m.kind === "partition")
      .map((m) => {
        const firstLine = m.lines[0] ?? "";
        const typeMatch = firstLine.match(/=\s*(\w+)\s*$/);
        const sourceIdx = m.lines.findIndex((l) => /^\t\tsource\s*=/.test(l));
        let source = "";
        if (sourceIdx >= 0) {
          const inlinePart = m.lines[sourceIdx].replace(/^\t\tsource\s*=\s*/, "");
          const following = m.lines
            .slice(sourceIdx + 1)
            .map((l) => l.replace(/^\t{3,4}/, ""));
          source = [inlinePart, ...following].join("\n").trim();
        }
        return {
          name: m.name,
          type: typeMatch ? typeMatch[1] : "unknown",
          source,
        };
      });

    summaries.push({
      name: parsed.tableName || path.basename(file, ".tmdl"),
      filePath,
      columns,
      measures,
      hierarchies,
      isCalculationGroup,
      partitions,
    });
  }

  return summaries;
}

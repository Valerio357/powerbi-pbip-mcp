import fs from "node:fs/promises";
import { newGuid, quoteTmdlIdent } from "../utils/ids.js";
import {
  ensureDiscourageImplicitMeasures,
  ensureTableRefInModel,
} from "./scaffold.js";
import { upsertMeasure } from "./measures.js";
import {
  findTableFile,
  formatMultilineTmdlExpression,
  getTableFilePath,
  ParsedMemberBlock,
  parseTableTmdl,
  serializeTableTmdl,
  upsertTable,
} from "./tables.js";

export interface HierarchyInput {
  tableName: string;
  hierarchyName: string;
  levels: Array<{
    name?: string;
    column: string;
  }>;
  displayFolder?: string;
  isHidden?: boolean;
  description?: string;
}

export async function upsertHierarchy(
  semanticModelDefDir: string,
  input: HierarchyInput
): Promise<{ filePath: string; created: boolean }> {
  const tableFile = await findTableFile(semanticModelDefDir, input.tableName);
  if (!tableFile) {
    throw new Error(
      `Table "${input.tableName}" not found. Create it first with model_upsert_table.`
    );
  }

  const parsed = parseTableTmdl(await fs.readFile(tableFile, "utf8"));
  const docComments = input.description
    ? input.description.split(/\r?\n/).map((l) => `\t/// ${l}`)
    : [];

  const lines: string[] = [
    `\thierarchy ${quoteTmdlIdent(input.hierarchyName)}`,
    `\t\tlineageTag: ${newGuid()}`,
  ];
  if (input.displayFolder) {
    lines.push(`\t\tdisplayFolder: ${input.displayFolder}`);
  }
  if (input.isHidden) {
    lines.push("\t\tisHidden");
  }

  for (const lvl of input.levels) {
    const lvlName = lvl.name ?? lvl.column;
    lines.push("");
    lines.push(`\t\tlevel ${quoteTmdlIdent(lvlName)}`);
    lines.push(`\t\t\tlineageTag: ${newGuid()}`);
    lines.push(`\t\t\tcolumn: ${quoteTmdlIdent(lvl.column)}`);
  }

  const block: ParsedMemberBlock = {
    kind: "hierarchy",
    name: input.hierarchyName,
    docComments,
    lines,
  };

  const idx = parsed.members.findIndex(
    (m) =>
      m.kind === "hierarchy" &&
      m.name.toLowerCase() === input.hierarchyName.toLowerCase()
  );

  const created = idx < 0;
  if (idx >= 0) {
    parsed.members[idx] = block;
  } else {
    const partIdx = parsed.members.findIndex((m) => m.kind === "partition");
    if (partIdx >= 0) {
      parsed.members.splice(partIdx, 0, block);
    } else {
      parsed.members.push(block);
    }
  }

  await fs.writeFile(tableFile, serializeTableTmdl(parsed), "utf8");
  return { filePath: tableFile, created };
}

export async function deleteHierarchy(
  semanticModelDefDir: string,
  tableName: string,
  hierarchyName: string
): Promise<boolean> {
  const tableFile = await findTableFile(semanticModelDefDir, tableName);
  if (!tableFile) return false;

  const parsed = parseTableTmdl(await fs.readFile(tableFile, "utf8"));
  const before = parsed.members.length;
  parsed.members = parsed.members.filter(
    (m) =>
      !(
        m.kind === "hierarchy" &&
        m.name.toLowerCase() === hierarchyName.toLowerCase()
      )
  );
  if (parsed.members.length === before) return false;

  await fs.writeFile(tableFile, serializeTableTmdl(parsed), "utf8");
  return true;
}

export interface CalculationGroupItemInput {
  name: string;
  expression: string;
  formatStringDefinition?: string;
  ordinal?: number;
}

export interface CalculationGroupInput {
  tableName: string;
  columnName?: string;
  precedence?: number;
  description?: string;
  items: CalculationGroupItemInput[];
}

export async function upsertCalculationGroup(
  semanticModelDefDir: string,
  input: CalculationGroupInput
): Promise<{ filePath: string }> {
  await ensureDiscourageImplicitMeasures(semanticModelDefDir);

  const colName = input.columnName ?? input.tableName;
  const filePath =
    (await findTableFile(semanticModelDefDir, input.tableName)) ??
    getTableFilePath(semanticModelDefDir, input.tableName);

  const lines: string[] = [];
  if (input.description) {
    for (const d of input.description.split(/\r?\n/)) {
      lines.push(`/// ${d}`);
    }
  }

  lines.push(`table ${quoteTmdlIdent(input.tableName)}`);
  lines.push(`\tlineageTag: ${newGuid()}`);
  lines.push("");
  lines.push("\tcalculationGroup");
  if (input.precedence !== undefined) {
    lines.push(`\t\tprecedence: ${input.precedence}`);
  }

  input.items.forEach((item, idx) => {
    lines.push("");
    const expr = item.expression.replace(/\r\n/g, "\n").trim();
    if (expr.includes("\n")) {
      lines.push(`\t\tcalculationItem ${quoteTmdlIdent(item.name)} =`);
      lines.push(...formatMultilineTmdlExpression(expr, 4));
    } else {
      lines.push(`\t\tcalculationItem ${quoteTmdlIdent(item.name)} = ${expr}`);
    }
    if (item.ordinal !== undefined) {
      lines.push(`\t\t\tordinal: ${item.ordinal}`);
    } else {
      lines.push(`\t\t\tordinal: ${idx}`);
    }
    if (item.formatStringDefinition) {
      const fsd = item.formatStringDefinition.replace(/\r\n/g, "\n").trim();
      if (fsd.includes("\n")) {
        lines.push("\t\t\tformatStringDefinition =");
        lines.push(...formatMultilineTmdlExpression(fsd, 5));
      } else {
        lines.push(`\t\t\tformatStringDefinition = ${fsd}`);
      }
    }
  });

  lines.push("");
  lines.push(`\tcolumn ${quoteTmdlIdent(colName)}`);
  lines.push("\t\tdataType: string");
  lines.push(`\t\tlineageTag: ${newGuid()}`);
  lines.push("\t\tsummarizeBy: none");
  lines.push("\t\tsourceColumn: Name");
  lines.push("\t\tsortByColumn: Ordinal");
  lines.push("");
  lines.push("\tcolumn Ordinal");
  lines.push("\t\tdataType: int64");
  lines.push("\t\tisHidden");
  lines.push(`\t\tlineageTag: ${newGuid()}`);
  lines.push("\t\tsummarizeBy: sum");
  lines.push("\t\tsourceColumn: Ordinal");
  lines.push("");
  lines.push(`\tpartition ${quoteTmdlIdent(`${input.tableName}-Partition`)} = calculationGroup`);
  lines.push("\t\tmode: import");
  lines.push("");

  await fs.writeFile(filePath, lines.join("\n"), "utf8");
  await ensureTableRefInModel(semanticModelDefDir, input.tableName);
  return { filePath };
}

export interface WhatIfParameterInput {
  parameterName: string;
  dataType: "int64" | "double" | "decimal";
  min: number;
  max: number;
  increment: number;
  defaultValue?: number;
  formatString?: string;
}

export async function createWhatIfParameter(
  semanticModelDefDir: string,
  input: WhatIfParameterInput
): Promise<{ filePath: string; measureName: string }> {
  const tableRef = quoteTmdlIdent(input.parameterName);
  const colRef = `${tableRef}[${input.parameterName}]`;
  const measureName = `${input.parameterName} Value`;
  const fallback =
    input.defaultValue !== undefined ? `${input.defaultValue}` : "BLANK()";

  const res = await upsertTable(semanticModelDefDir, {
    name: input.parameterName,
    columns: [
      {
        name: input.parameterName,
        dataType: input.dataType,
        sourceColumn: "[Value]",
        formatString: input.formatString,
        summarizeBy: "none",
        extendedPropertyJson: {
          name: "ParameterMetadata",
          value: { version: 0 },
        },
      },
    ],
    partition: {
      type: "calculated",
      mode: "import",
      source: `GENERATESERIES(${input.min}, ${input.max}, ${input.increment})`,
    },
  });

  await upsertMeasure(semanticModelDefDir, {
    tableName: input.parameterName,
    measureName,
    expression: `SELECTEDVALUE(${colRef}, ${fallback})`,
    formatString: input.formatString,
  });

  return { filePath: res.filePath, measureName };
}

export interface FieldParameterItem {
  label: string;
  table: string;
  field: string;
}

export interface FieldParameterInput {
  parameterName: string;
  items: FieldParameterItem[];
}

export async function createFieldParameter(
  semanticModelDefDir: string,
  input: FieldParameterInput
): Promise<{ filePath: string }> {
  const tupleLines = input.items.map((item, idx) => {
    const escapedLabel = item.label.replace(/"/g, '""');
    const nameofTarget = `${quoteTmdlIdent(item.table)}[${item.field}]`;
    return `\t("${escapedLabel}", NAMEOF(${nameofTarget}), ${idx})`;
  });

  const daxSource = `{\n${tupleLines.join(",\n")}\n}`;

  const res = await upsertTable(semanticModelDefDir, {
    name: input.parameterName,
    columns: [
      {
        name: input.parameterName,
        dataType: "string",
        sourceColumn: "[Value1]",
        sortByColumn: `${input.parameterName} Order`,
        summarizeBy: "none",
        extendedPropertyJson: {
          name: "ParameterMetadata",
          value: { version: 3, kind: 2 },
        },
      },
      {
        name: `${input.parameterName} Fields`,
        dataType: "string",
        sourceColumn: "[Value2]",
        sortByColumn: `${input.parameterName} Order`,
        isHidden: true,
        summarizeBy: "none",
        extendedPropertyJson: {
          name: "ParameterMetadata",
          value: { version: 3, kind: 2 },
        },
      },
      {
        name: `${input.parameterName} Order`,
        dataType: "int64",
        sourceColumn: "[Value3]",
        isHidden: true,
        summarizeBy: "sum",
      },
    ],
    partition: {
      type: "calculated",
      mode: "import",
      source: daxSource,
    },
  });

  return { filePath: res.filePath };
}

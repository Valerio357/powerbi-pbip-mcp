import fs from "node:fs/promises";
import { newGuid, quoteTmdlIdent } from "../utils/ids.js";
import {
  findTableFile,
  formatMultilineTmdlExpression,
  listTables,
  ParsedMemberBlock,
  parseTableTmdl,
  serializeTableTmdl,
} from "./tables.js";

export interface MeasureUpsertInput {
  tableName: string;
  measureName: string;
  expression: string;
  formatString?: string;
  formatStringDefinition?: string;
  displayFolder?: string;
  description?: string;
  isHidden?: boolean;
}

export interface MeasureInfo {
  tableName: string;
  name: string;
  expression: string;
  formatString?: string;
  formatStringDefinition?: string;
  displayFolder?: string;
  description?: string;
}

function extractLineageTag(lines: string[]): string | undefined {
  for (const line of lines) {
    const match = line.match(/^\t\tlineageTag:\s*(.+)$/);
    if (match) return match[1].trim();
  }
  return undefined;
}

function renderMeasureBlock(
  input: MeasureUpsertInput,
  existingLineageTag?: string
): ParsedMemberBlock {
  const docComments = input.description
    ? input.description.split(/\r?\n/).map((l) => `\t/// ${l}`)
    : [];

  const expr = input.expression.replace(/\r\n/g, "\n").trim();
  const lines: string[] = [];

  if (expr.includes("\n")) {
    lines.push(`\tmeasure ${quoteTmdlIdent(input.measureName)} =`);
    lines.push(...formatMultilineTmdlExpression(expr, 3));
  } else {
    lines.push(`\tmeasure ${quoteTmdlIdent(input.measureName)} = ${expr}`);
  }

  if (input.formatStringDefinition) {
    const fsd = input.formatStringDefinition.replace(/\r\n/g, "\n").trim();
    if (fsd.includes("\n")) {
      lines.push("\t\tformatStringDefinition =");
      lines.push(...formatMultilineTmdlExpression(fsd, 4));
    } else {
      lines.push(`\t\tformatStringDefinition = ${fsd}`);
    }
  } else if (input.formatString) {
    lines.push(`\t\tformatString: ${input.formatString}`);
  }

  if (input.displayFolder) {
    lines.push(`\t\tdisplayFolder: ${input.displayFolder}`);
  }
  if (input.isHidden) {
    lines.push("\t\tisHidden");
  }
  lines.push(`\t\tlineageTag: ${existingLineageTag ?? newGuid()}`);

  return {
    kind: "measure",
    name: input.measureName,
    docComments,
    lines,
  };
}

export async function upsertMeasure(
  semanticModelDefDir: string,
  input: MeasureUpsertInput
): Promise<{ filePath: string; created: boolean }> {
  const tableFile = await findTableFile(semanticModelDefDir, input.tableName);
  if (!tableFile) {
    throw new Error(
      `Table "${input.tableName}" not found in semantic model. Create it first with model_upsert_table.`
    );
  }

  const parsed = parseTableTmdl(await fs.readFile(tableFile, "utf8"));
  const idx = parsed.members.findIndex(
    (m) =>
      m.kind === "measure" &&
      m.name.toLowerCase() === input.measureName.toLowerCase()
  );

  let created = true;
  let existingTag: string | undefined;
  if (idx >= 0) {
    created = false;
    existingTag = extractLineageTag(parsed.members[idx].lines);
  }

  const block = renderMeasureBlock(input, existingTag);
  if (idx >= 0) {
    parsed.members[idx] = block;
  } else {
    const firstNonMeasureIdx = parsed.members.findIndex(
      (m) => m.kind !== "measure"
    );
    if (firstNonMeasureIdx >= 0) {
      parsed.members.splice(firstNonMeasureIdx, 0, block);
    } else {
      parsed.members.push(block);
    }
  }

  await fs.writeFile(tableFile, serializeTableTmdl(parsed), "utf8");
  return { filePath: tableFile, created };
}

export async function deleteMeasure(
  semanticModelDefDir: string,
  tableName: string,
  measureName: string
): Promise<boolean> {
  const tableFile = await findTableFile(semanticModelDefDir, tableName);
  if (!tableFile) {
    return false;
  }

  const parsed = parseTableTmdl(await fs.readFile(tableFile, "utf8"));
  const before = parsed.members.length;
  parsed.members = parsed.members.filter(
    (m) =>
      !(
        m.kind === "measure" &&
        m.name.toLowerCase() === measureName.toLowerCase()
      )
  );

  if (parsed.members.length === before) {
    return false;
  }

  await fs.writeFile(tableFile, serializeTableTmdl(parsed), "utf8");
  return true;
}

function parseMeasureInfo(
  tableName: string,
  block: ParsedMemberBlock
): MeasureInfo {
  const firstLine = block.lines[0] ?? "";
  const eqIdx = firstLine.indexOf("=");
  const inlineExpr = eqIdx >= 0 ? firstLine.slice(eqIdx + 1).trim() : "";

  const exprLines: string[] = [];
  if (inlineExpr) {
    exprLines.push(inlineExpr);
  }

  let formatString: string | undefined;
  let formatStringDefinition: string | undefined;
  let displayFolder: string | undefined;
  let inFsd = false;
  const fsdLines: string[] = [];

  for (let i = 1; i < block.lines.length; i++) {
    const line = block.lines[i];
    if (inFsd) {
      if (/^\t{4}/.test(line)) {
        fsdLines.push(line.replace(/^\t{4}/, ""));
        continue;
      } else {
        inFsd = false;
      }
    }

    if (/^\t\tformatStringDefinition\s*=/.test(line)) {
      const rest = line.replace(/^\t\tformatStringDefinition\s*=\s*/, "").trim();
      if (rest) fsdLines.push(rest);
      inFsd = true;
    } else if (/^\t\t\t/.test(line)) {
      exprLines.push(line.replace(/^\t\t\t/, ""));
    } else if (/^\t\tformatString:\s*/.test(line)) {
      formatString = line.replace(/^\t\tformatString:\s*/, "").trim();
    } else if (/^\t\tdisplayFolder:\s*/.test(line)) {
      displayFolder = line.replace(/^\t\tdisplayFolder:\s*/, "").trim();
    }
  }

  if (fsdLines.length > 0) {
    formatStringDefinition = fsdLines.join("\n").trim();
  }

  const description =
    block.docComments.length > 0
      ? block.docComments.map((c) => c.replace(/^\t\/\/\/\s?/, "")).join("\n")
      : undefined;

  return {
    tableName,
    name: block.name,
    expression: exprLines.join("\n").trim(),
    formatString,
    formatStringDefinition,
    displayFolder,
    description,
  };
}

export async function listMeasures(
  semanticModelDefDir: string,
  tableName?: string
): Promise<MeasureInfo[]> {
  const tables = await listTables(semanticModelDefDir);
  const filtered = tableName
    ? tables.filter((t) => t.name.toLowerCase() === tableName.toLowerCase())
    : tables;

  const results: MeasureInfo[] = [];
  for (const t of filtered) {
    const content = await fs.readFile(t.filePath, "utf8");
    const parsed = parseTableTmdl(content);
    for (const m of parsed.members) {
      if (m.kind === "measure") {
        results.push(parseMeasureInfo(t.name, m));
      }
    }
  }
  return results;
}

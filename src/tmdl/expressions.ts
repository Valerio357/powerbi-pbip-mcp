import fs from "node:fs/promises";
import path from "node:path";
import { fileExists } from "../utils/fs.js";
import { newGuid, quoteTmdlIdent, unquoteTmdlIdent } from "../utils/ids.js";
import { formatMultilineTmdlExpression } from "./tables.js";

export interface ExpressionInput {
  name: string;
  mExpression: string;
  isParameter?: boolean;
  parameterType?: "Text" | "Number" | "Date" | "DateTime" | "Logical" | "Any";
  queryGroup?: string;
  description?: string;
}

export interface ExpressionRecord {
  name: string;
  expression: string;
  queryGroup?: string;
  lineageTag?: string;
  rawBlock: string;
}

function getExprPath(semanticModelDefDir: string): string {
  return path.join(semanticModelDefDir, "expressions.tmdl");
}

function parseExpressions(content: string): ExpressionRecord[] {
  const lines = content.split(/\r?\n/);
  const records: ExpressionRecord[] = [];
  let pendingDocs: string[] = [];
  let currentName: string | null = null;
  let currentLines: string[] = [];

  const flush = () => {
    if (!currentName) return;
    while (
      currentLines.length > 0 &&
      currentLines[currentLines.length - 1].trim() === ""
    ) {
      currentLines.pop();
    }

    const first = currentLines.find((l) => /^expression\s+/.test(l)) ?? "";
    const eqIdx = first.indexOf("=");
    const inlineExpr = eqIdx >= 0 ? first.slice(eqIdx + 1).trim() : "";
    const exprLines: string[] = inlineExpr ? [inlineExpr] : [];
    let lineageTag: string | undefined;
    let queryGroup: string | undefined;

    for (const l of currentLines) {
      if (/^\tlineageTag:\s*/.test(l)) {
        lineageTag = l.replace(/^\tlineageTag:\s*/, "").trim();
      } else if (/^\tqueryGroup:\s*/.test(l)) {
        queryGroup = unquoteTmdlIdent(l.replace(/^\tqueryGroup:\s*/, ""));
      } else if (/^\t\t/.test(l)) {
        exprLines.push(l.replace(/^\t\t/, ""));
      }
    }

    records.push({
      name: currentName,
      expression: exprLines.join("\n").trim(),
      queryGroup,
      lineageTag,
      rawBlock: currentLines.join("\n"),
    });

    currentName = null;
    currentLines = [];
  };

  for (const line of lines) {
    if (/^\/\/\//.test(line)) {
      flush();
      pendingDocs.push(line);
      continue;
    }

    const match = line.match(/^expression\s+(.+?)\s*=/);
    if (match) {
      flush();
      currentName = unquoteTmdlIdent(match[1]);
      currentLines = [...pendingDocs, line];
      pendingDocs = [];
    } else if (currentName) {
      currentLines.push(line);
    }
  }
  flush();
  return records;
}

function renderExpressionBlock(
  input: ExpressionInput,
  existingLineageTag?: string
): string {
  const lines: string[] = [];
  if (input.description) {
    for (const d of input.description.split(/\r?\n/)) {
      lines.push(`/// ${d}`);
    }
  }

  let expr = input.mExpression.replace(/\r\n/g, "\n").trim();
  if (input.isParameter && !/meta\s*\[/i.test(expr)) {
    const pType = input.parameterType ?? "Text";
    expr = `${expr} meta [IsParameterQuery=true, Type="${pType}", IsParameterQueryRequired=true]`;
  }

  if (expr.includes("\n")) {
    lines.push(`expression ${quoteTmdlIdent(input.name)} =`);
    lines.push(...formatMultilineTmdlExpression(expr, 2));
  } else {
    lines.push(`expression ${quoteTmdlIdent(input.name)} = ${expr}`);
  }
  lines.push(`\tlineageTag: ${existingLineageTag ?? newGuid()}`);
  if (input.queryGroup) {
    lines.push(`\tqueryGroup: ${quoteTmdlIdent(input.queryGroup)}`);
  }
  lines.push("\tannotation PBI_NavigationStepName = Navigation");
  lines.push("\tannotation PBI_ResultType = Text");

  return lines.join("\n");
}

export async function listExpressions(
  semanticModelDefDir: string
): Promise<ExpressionRecord[]> {
  const exprPath = getExprPath(semanticModelDefDir);
  if (!(await fileExists(exprPath))) {
    return [];
  }
  return parseExpressions(await fs.readFile(exprPath, "utf8"));
}

export async function upsertExpression(
  semanticModelDefDir: string,
  input: ExpressionInput
): Promise<{ filePath: string; created: boolean }> {
  const exprPath = getExprPath(semanticModelDefDir);
  const existing = await listExpressions(semanticModelDefDir);

  const idx = existing.findIndex(
    (e) => e.name.toLowerCase() === input.name.toLowerCase()
  );

  const created = idx < 0;
  const rendered = renderExpressionBlock(
    input,
    idx >= 0 ? existing[idx].lineageTag : undefined
  );

  if (idx >= 0) {
    existing[idx].rawBlock = rendered;
  } else {
    existing.push({
      name: input.name,
      expression: input.mExpression,
      rawBlock: rendered,
    });
  }

  await fs.writeFile(
    exprPath,
    `${existing.map((e) => e.rawBlock).join("\n\n")}\n`,
    "utf8"
  );
  return { filePath: exprPath, created };
}

import fs from "node:fs/promises";
import path from "node:path";
import { fileExists } from "../utils/fs.js";
import { formatTmdlColumnRef, newGuid } from "../utils/ids.js";

export interface RelationshipInput {
  id?: string;
  fromTable: string;
  fromColumn: string;
  toTable: string;
  toColumn: string;
  crossFilteringBehavior?: "oneDirection" | "bothDirections";
  isActive?: boolean;
  fromCardinality?: "many" | "one";
  toCardinality?: "one" | "many";
}

export interface RelationshipRecord {
  id: string;
  fromColumn: string;
  toColumn: string;
  crossFilteringBehavior?: string;
  isActive: boolean;
  rawBlock: string;
}

function getRelPath(semanticModelDefDir: string): string {
  return path.join(semanticModelDefDir, "relationships.tmdl");
}

function parseRelationships(content: string): RelationshipRecord[] {
  const records: RelationshipRecord[] = [];
  const lines = content.split(/\r?\n/);
  let currentId: string | null = null;
  let currentLines: string[] = [];

  const flush = () => {
    if (!currentId) return;
    while (
      currentLines.length > 0 &&
      currentLines[currentLines.length - 1].trim() === ""
    ) {
      currentLines.pop();
    }
    let fromColumn = "";
    let toColumn = "";
    let crossFilteringBehavior: string | undefined;
    let isActive = true;

    for (const l of currentLines) {
      const mFrom = l.match(/^\tfromColumn:\s*(.+)$/);
      if (mFrom) fromColumn = mFrom[1].trim();
      const mTo = l.match(/^\ttoColumn:\s*(.+)$/);
      if (mTo) toColumn = mTo[1].trim();
      const mCross = l.match(/^\tcrossFilteringBehavior:\s*(.+)$/);
      if (mCross) crossFilteringBehavior = mCross[1].trim();
      const mActive = l.match(/^\tisActive:\s*(.+)$/);
      if (mActive) isActive = mActive[1].trim().toLowerCase() !== "false";
    }

    records.push({
      id: currentId,
      fromColumn,
      toColumn,
      crossFilteringBehavior,
      isActive,
      rawBlock: currentLines.join("\n"),
    });
    currentId = null;
    currentLines = [];
  };

  for (const line of lines) {
    const header = line.match(/^relationship\s+(.+)$/);
    if (header) {
      flush();
      currentId = header[1].trim();
      currentLines = [line];
    } else if (currentId) {
      currentLines.push(line);
    }
  }
  flush();
  return records;
}

function renderRelationshipBlock(input: RelationshipInput, id: string): string {
  const lines = [
    `relationship ${id}`,
    `\tfromColumn: ${formatTmdlColumnRef(input.fromTable, input.fromColumn)}`,
    `\ttoColumn: ${formatTmdlColumnRef(input.toTable, input.toColumn)}`,
  ];
  if (input.fromCardinality && input.fromCardinality !== "many") {
    lines.push(`\tfromCardinality: ${input.fromCardinality}`);
  }
  if (input.toCardinality && input.toCardinality !== "one") {
    lines.push(`\ttoCardinality: ${input.toCardinality}`);
  }
  if (input.crossFilteringBehavior === "bothDirections") {
    lines.push("\tcrossFilteringBehavior: bothDirections");
  }
  if (input.isActive === false) {
    lines.push("\tisActive: false");
  }
  return lines.join("\n");
}

export async function listRelationships(
  semanticModelDefDir: string
): Promise<RelationshipRecord[]> {
  const relPath = getRelPath(semanticModelDefDir);
  if (!(await fileExists(relPath))) {
    return [];
  }
  return parseRelationships(await fs.readFile(relPath, "utf8"));
}

export async function upsertRelationship(
  semanticModelDefDir: string,
  input: RelationshipInput
): Promise<{ id: string; created: boolean }> {
  const relPath = getRelPath(semanticModelDefDir);
  const existing = await listRelationships(semanticModelDefDir);

  const fromRef = formatTmdlColumnRef(input.fromTable, input.fromColumn);
  const toRef = formatTmdlColumnRef(input.toTable, input.toColumn);

  const idx = existing.findIndex(
    (r) =>
      (input.id && r.id === input.id) ||
      (r.fromColumn.toLowerCase() === fromRef.toLowerCase() &&
        r.toColumn.toLowerCase() === toRef.toLowerCase())
  );

  const id = idx >= 0 ? existing[idx].id : input.id ?? newGuid();
  const rendered = renderRelationshipBlock(input, id);
  const created = idx < 0;

  if (idx >= 0) {
    existing[idx].rawBlock = rendered;
  } else {
    existing.push({
      id,
      fromColumn: fromRef,
      toColumn: toRef,
      crossFilteringBehavior: input.crossFilteringBehavior,
      isActive: input.isActive !== false,
      rawBlock: rendered,
    });
  }

  const out = `${existing.map((r) => r.rawBlock).join("\n\n")}\n`;
  await fs.writeFile(relPath, out, "utf8");
  return { id, created };
}

export async function deleteRelationship(
  semanticModelDefDir: string,
  selector: { id?: string; fromTable?: string; fromColumn?: string; toTable?: string; toColumn?: string }
): Promise<boolean> {
  const relPath = getRelPath(semanticModelDefDir);
  const existing = await listRelationships(semanticModelDefDir);
  if (existing.length === 0) return false;

  const fromRef =
    selector.fromTable && selector.fromColumn
      ? formatTmdlColumnRef(selector.fromTable, selector.fromColumn)
      : undefined;
  const toRef =
    selector.toTable && selector.toColumn
      ? formatTmdlColumnRef(selector.toTable, selector.toColumn)
      : undefined;

  const remaining = existing.filter((r) => {
    if (selector.id && r.id === selector.id) return false;
    if (
      fromRef &&
      toRef &&
      r.fromColumn.toLowerCase() === fromRef.toLowerCase() &&
      r.toColumn.toLowerCase() === toRef.toLowerCase()
    ) {
      return false;
    }
    return true;
  });

  if (remaining.length === existing.length) return false;

  if (remaining.length === 0) {
    await fs.unlink(relPath);
  } else {
    await fs.writeFile(
      relPath,
      `${remaining.map((r) => r.rawBlock).join("\n\n")}\n`,
      "utf8"
    );
  }
  return true;
}

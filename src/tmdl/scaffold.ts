import fs from "node:fs/promises";
import path from "node:path";
import { ensureDir, fileExists, writeJson } from "../utils/fs.js";
import { newGuid, quoteTmdlIdent, unquoteTmdlIdent } from "../utils/ids.js";

export interface SemanticModelScaffoldOptions {
  culture?: string;
  compatibilityLevel?: number;
}

export async function createSemanticModelScaffold(
  semanticModelDir: string,
  options: SemanticModelScaffoldOptions = {}
): Promise<void> {
  const culture = options.culture ?? "en-US";
  const compatibilityLevel = options.compatibilityLevel ?? 1567;
  const defDir = path.join(semanticModelDir, "definition");
  const tablesDir = path.join(defDir, "tables");

  await ensureDir(tablesDir);

  await writeJson(path.join(semanticModelDir, "definition.pbism"), {
    $schema:
      "https://developer.microsoft.com/json-schemas/fabric/item/semanticModel/definitionProperties/1.0.0/schema.json",
    version: "4.2",
    settings: {},
  });

  const databaseTmdl = [
    "database",
    `\tcompatibilityLevel: ${compatibilityLevel}`,
    "",
  ].join("\n");
  await fs.writeFile(path.join(defDir, "database.tmdl"), databaseTmdl, "utf8");

  const modelTmdl = [
    "model Model",
    `\tculture: ${culture}`,
    "\tdefaultPowerBIDataSourceVersion: powerBI_V3",
    `\tsourceQueryCulture: ${culture}`,
    "\tdataAccessOptions",
    "\t\tlegacyRedirects",
    "\t\treturnErrorValuesAsNull",
    "",
    `\tannotation PBI_QueryOrder = []`,
    "",
  ].join("\n");
  await fs.writeFile(path.join(defDir, "model.tmdl"), modelTmdl, "utf8");

  await writeJson(path.join(semanticModelDir, ".platform"), {
    $schema:
      "https://developer.microsoft.com/json-schemas/fabric/gitIntegration/platformProperties/2.0.0/schema.json",
    metadata: {
      type: "SemanticModel",
      displayName: path.basename(semanticModelDir, ".SemanticModel"),
    },
    config: {
      version: "2.0",
      logicalId: newGuid(),
    },
  });
}

async function ensureRefInModel(
  semanticModelDefDir: string,
  refKind: "table" | "role",
  itemName: string
): Promise<void> {
  const modelPath = path.join(semanticModelDefDir, "model.tmdl");
  if (!(await fileExists(modelPath))) {
    return;
  }

  const content = await fs.readFile(modelPath, "utf8");
  const lines = content.split(/\r?\n/);
  const targetQuoted = quoteTmdlIdent(itemName);
  const refRe = new RegExp(`^\\s*ref\\s+${refKind}\\s+(.+)$`);

  const alreadyReferenced = lines.some((line) => {
    const match = line.match(refRe);
    return match
      ? unquoteTmdlIdent(match[1]).toLowerCase() === itemName.toLowerCase()
      : false;
  });

  if (alreadyReferenced) {
    return;
  }

  while (lines.length > 0 && lines[lines.length - 1].trim() === "") {
    lines.pop();
  }
  lines.push("");
  lines.push(`ref ${refKind} ${targetQuoted}`);
  lines.push("");

  await fs.writeFile(modelPath, lines.join("\n"), "utf8");
}

async function removeRefInModel(
  semanticModelDefDir: string,
  refKind: "table" | "role",
  itemName: string
): Promise<void> {
  const modelPath = path.join(semanticModelDefDir, "model.tmdl");
  if (!(await fileExists(modelPath))) {
    return;
  }

  const refRe = new RegExp(`^\\s*ref\\s+${refKind}\\s+(.+)$`);
  const content = await fs.readFile(modelPath, "utf8");
  const filtered = content.split(/\r?\n/).filter((line) => {
    const match = line.match(refRe);
    return !(
      match &&
      unquoteTmdlIdent(match[1]).toLowerCase() === itemName.toLowerCase()
    );
  });

  await fs.writeFile(modelPath, `${filtered.join("\n").trimEnd()}\n`, "utf8");
}

export async function ensureTableRefInModel(
  semanticModelDefDir: string,
  tableName: string
): Promise<void> {
  return ensureRefInModel(semanticModelDefDir, "table", tableName);
}

export async function removeTableRefInModel(
  semanticModelDefDir: string,
  tableName: string
): Promise<void> {
  return removeRefInModel(semanticModelDefDir, "table", tableName);
}

export async function ensureRoleRefInModel(
  semanticModelDefDir: string,
  roleName: string
): Promise<void> {
  return ensureRefInModel(semanticModelDefDir, "role", roleName);
}

export async function removeRoleRefInModel(
  semanticModelDefDir: string,
  roleName: string
): Promise<void> {
  return removeRefInModel(semanticModelDefDir, "role", roleName);
}

export async function ensureDiscourageImplicitMeasures(
  semanticModelDefDir: string
): Promise<void> {
  const modelPath = path.join(semanticModelDefDir, "model.tmdl");
  if (!(await fileExists(modelPath))) return;

  const content = await fs.readFile(modelPath, "utf8");
  if (/^\tdiscourageImplicitMeasures\b/m.test(content)) {
    return;
  }

  const lines = content.split(/\r?\n/);
  const modelIdx = lines.findIndex((l) => /^model\s+/.test(l));
  if (modelIdx >= 0) {
    lines.splice(modelIdx + 1, 0, "\tdiscourageImplicitMeasures");
    await fs.writeFile(modelPath, lines.join("\n"), "utf8");
  }
}

export interface QueryGroupInput {
  folder: string;
  description?: string;
}

export async function upsertQueryGroup(
  semanticModelDefDir: string,
  input: QueryGroupInput
): Promise<void> {
  const modelPath = path.join(semanticModelDefDir, "model.tmdl");
  if (!(await fileExists(modelPath))) return;

  const content = await fs.readFile(modelPath, "utf8");
  const lines = content.split(/\r?\n/);
  const quoted = quoteTmdlIdent(input.folder);

  // Check if queryGroup already exists
  const exists = lines.some((l) => {
    const m = l.match(/^queryGroup\s+(.+)$/);
    return m
      ? unquoteTmdlIdent(m[1]).toLowerCase() === input.folder.toLowerCase()
      : false;
  });
  if (exists) return;

  const block: string[] = [];
  if (input.description) {
    for (const d of input.description.split(/\r?\n/)) {
      block.push(`/// ${d}`);
    }
  }
  block.push(`queryGroup ${quoted}`);
  block.push("");

  // Insert before first `ref ` line or at end
  const firstRefIdx = lines.findIndex((l) => /^ref\s+/.test(l));
  if (firstRefIdx >= 0) {
    lines.splice(firstRefIdx, 0, ...block);
  } else {
    lines.push("", ...block);
  }

  await fs.writeFile(modelPath, `${lines.join("\n").trimEnd()}\n`, "utf8");
}

export async function listQueryGroups(
  semanticModelDefDir: string
): Promise<string[]> {
  const modelPath = path.join(semanticModelDefDir, "model.tmdl");
  if (!(await fileExists(modelPath))) return [];

  const content = await fs.readFile(modelPath, "utf8");
  const groups: string[] = [];
  for (const line of content.split(/\r?\n/)) {
    const m = line.match(/^queryGroup\s+(.+)$/);
    if (m) {
      groups.push(unquoteTmdlIdent(m[1]));
    }
  }
  return groups;
}

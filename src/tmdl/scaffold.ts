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

export async function ensureTableRefInModel(
  semanticModelDefDir: string,
  tableName: string
): Promise<void> {
  const modelPath = path.join(semanticModelDefDir, "model.tmdl");
  if (!(await fileExists(modelPath))) {
    return;
  }

  const content = await fs.readFile(modelPath, "utf8");
  const lines = content.split(/\r?\n/);
  const targetQuoted = quoteTmdlIdent(tableName);

  const alreadyReferenced = lines.some((line) => {
    const match = line.match(/^\s*ref\s+table\s+(.+)$/);
    return match ? unquoteTmdlIdent(match[1]) === tableName : false;
  });

  if (alreadyReferenced) {
    return;
  }

  // Remove trailing empty lines, append ref table, and restore final newline
  while (lines.length > 0 && lines[lines.length - 1].trim() === "") {
    lines.pop();
  }
  lines.push("");
  lines.push(`ref table ${targetQuoted}`);
  lines.push("");

  await fs.writeFile(modelPath, lines.join("\n"), "utf8");
}

export async function removeTableRefInModel(
  semanticModelDefDir: string,
  tableName: string
): Promise<void> {
  const modelPath = path.join(semanticModelDefDir, "model.tmdl");
  if (!(await fileExists(modelPath))) {
    return;
  }

  const content = await fs.readFile(modelPath, "utf8");
  const filtered = content.split(/\r?\n/).filter((line) => {
    const match = line.match(/^\s*ref\s+table\s+(.+)$/);
    return !(match && unquoteTmdlIdent(match[1]) === tableName);
  });

  await fs.writeFile(modelPath, `${filtered.join("\n").trimEnd()}\n`, "utf8");
}

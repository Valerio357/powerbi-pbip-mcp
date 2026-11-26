import fs from "node:fs/promises";
import path from "node:path";

export interface PbipContext {
  projectDir: string;
  projectName: string;
  pbipFilePath: string;
  reportDir: string;
  reportDefinitionDir: string;
  semanticModelDir: string;
  semanticModelDefinitionDir: string;
}

export async function fileExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

export async function ensureDir(dirPath: string): Promise<void> {
  await fs.mkdir(dirPath, { recursive: true });
}

export async function readJson<T>(filePath: string): Promise<T> {
  const raw = await fs.readFile(filePath, "utf8");
  return JSON.parse(raw) as T;
}

export async function writeJson(filePath: string, data: unknown): Promise<void> {
  await ensureDir(path.dirname(filePath));
  await fs.writeFile(filePath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

interface PbipFile {
  version?: string;
  artifacts?: Array<{
    report?: { path: string };
  }>;
}

interface PbirFile {
  datasetReference?: {
    byPath?: { path: string };
    byConnection?: { connectionString?: string };
  };
}

/**
 * Resolves a Power BI Project (.pbip) directory or .pbip file path into
 * canonical absolute paths for Report and SemanticModel folders.
 */
export async function resolvePbipContext(inputPath: string): Promise<PbipContext> {
  const absPath = path.resolve(inputPath);
  const stat = await fs.stat(absPath).catch(() => null);
  if (!stat) {
    throw new Error(`Path not found: ${absPath}`);
  }

  let pbipFilePath: string;
  let projectDir: string;

  if (stat.isFile()) {
    if (!absPath.toLowerCase().endsWith(".pbip")) {
      throw new Error(`Expected a .pbip file or project directory, got: ${absPath}`);
    }
    pbipFilePath = absPath;
    projectDir = path.dirname(absPath);
  } else {
    projectDir = absPath;
    const entries = await fs.readdir(projectDir);
    const pbipFiles = entries.filter((e) => e.toLowerCase().endsWith(".pbip"));
    if (pbipFiles.length === 0) {
      throw new Error(`No .pbip file found inside directory: ${projectDir}`);
    }
    pbipFilePath = path.join(projectDir, pbipFiles[0]);
  }

  const projectName = path.basename(pbipFilePath, ".pbip");
  const pbipJson = await readJson<PbipFile>(pbipFilePath);
  const reportRelPath =
    pbipJson.artifacts?.find((a) => a.report?.path)?.report?.path ??
    `${projectName}.Report`;
  const reportDir = path.resolve(projectDir, reportRelPath);
  const reportDefinitionDir = path.join(reportDir, "definition");

  let semanticModelDir = path.resolve(projectDir, `${projectName}.SemanticModel`);
  const pbirPath = path.join(reportDir, "definition.pbir");
  if (await fileExists(pbirPath)) {
    const pbirJson = await readJson<PbirFile>(pbirPath);
    if (pbirJson.datasetReference?.byPath?.path) {
      semanticModelDir = path.resolve(reportDir, pbirJson.datasetReference.byPath.path);
    }
  }

  const semanticModelDefinitionDir = path.join(semanticModelDir, "definition");

  return {
    projectDir,
    projectName,
    pbipFilePath,
    reportDir,
    reportDefinitionDir,
    semanticModelDir,
    semanticModelDefinitionDir,
  };
}

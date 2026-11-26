import fs from "node:fs/promises";
import path from "node:path";
import { ensureDir, fileExists, readJson, writeJson } from "../utils/fs.js";
import { newPbiId } from "../utils/ids.js";

export type PageDisplayOption = "FitToPage" | "FitToWidth" | "ActualSize";

export interface PagesMetadata {
  $schema: string;
  pageOrder: string[];
  activePageName?: string;
}

export interface PageDefinition {
  $schema: string;
  name: string;
  displayName: string;
  displayOption: PageDisplayOption;
  height: number;
  width: number;
}

export interface CreatePageInput {
  displayName: string;
  width?: number;
  height?: number;
  displayOption?: PageDisplayOption;
  pageId?: string;
  setActive?: boolean;
}

export interface PageSummary {
  pageId: string;
  displayName: string;
  width: number;
  height: number;
  displayOption: string;
  visuals: Array<{
    visualId: string;
    visualType: string;
    position: { x: number; y: number; width: number; height: number };
  }>;
}

function pagesMetadataPath(reportDefDir: string): string {
  return path.join(reportDefDir, "pages", "pages.json");
}

async function readPagesMetadata(reportDefDir: string): Promise<PagesMetadata> {
  const metaPath = pagesMetadataPath(reportDefDir);
  if (await fileExists(metaPath)) {
    return readJson<PagesMetadata>(metaPath);
  }
  return {
    $schema:
      "https://developer.microsoft.com/json-schemas/fabric/item/report/definition/pagesMetadata/1.0.0/schema.json",
    pageOrder: [],
  };
}

export async function createPage(
  reportDefDir: string,
  input: CreatePageInput
): Promise<{ pageId: string; pagePath: string }> {
  const pageId = input.pageId ?? newPbiId();
  const pageDir = path.join(reportDefDir, "pages", pageId);
  const visualsDir = path.join(pageDir, "visuals");
  await ensureDir(visualsDir);

  const pageJson: PageDefinition = {
    $schema:
      "https://developer.microsoft.com/json-schemas/fabric/item/report/definition/page/1.3.0/schema.json",
    name: pageId,
    displayName: input.displayName,
    displayOption: input.displayOption ?? "FitToPage",
    height: input.height ?? 720,
    width: input.width ?? 1280,
  };

  const pagePath = path.join(pageDir, "page.json");
  await writeJson(pagePath, pageJson);

  const meta = await readPagesMetadata(reportDefDir);
  if (!meta.pageOrder.includes(pageId)) {
    meta.pageOrder.push(pageId);
  }
  if (input.setActive || !meta.activePageName) {
    meta.activePageName = pageId;
  }
  await writeJson(pagesMetadataPath(reportDefDir), meta);

  return { pageId, pagePath };
}

export async function deletePage(
  reportDefDir: string,
  pageId: string
): Promise<boolean> {
  const pageDir = path.join(reportDefDir, "pages", pageId);
  if (!(await fileExists(pageDir))) {
    return false;
  }

  await fs.rm(pageDir, { recursive: true, force: true });

  const meta = await readPagesMetadata(reportDefDir);
  meta.pageOrder = meta.pageOrder.filter((id) => id !== pageId);
  if (meta.activePageName === pageId) {
    meta.activePageName = meta.pageOrder[0];
  }
  await writeJson(pagesMetadataPath(reportDefDir), meta);
  return true;
}

export async function listPages(reportDefDir: string): Promise<PageSummary[]> {
  const pagesRoot = path.join(reportDefDir, "pages");
  if (!(await fileExists(pagesRoot))) {
    return [];
  }

  const meta = await readPagesMetadata(reportDefDir);
  const dirEntries = await fs.readdir(pagesRoot, { withFileTypes: true });
  const diskPageIds = dirEntries
    .filter((d) => d.isDirectory())
    .map((d) => d.name);

  const orderedIds = [
    ...meta.pageOrder.filter((id) => diskPageIds.includes(id)),
    ...diskPageIds.filter((id) => !meta.pageOrder.includes(id)),
  ];

  const summaries: PageSummary[] = [];

  for (const pageId of orderedIds) {
    const pageJsonPath = path.join(pagesRoot, pageId, "page.json");
    if (!(await fileExists(pageJsonPath))) continue;
    const page = await readJson<PageDefinition>(pageJsonPath);

    const visualsRoot = path.join(pagesRoot, pageId, "visuals");
    const visuals: PageSummary["visuals"] = [];
    if (await fileExists(visualsRoot)) {
      const vEntries = await fs.readdir(visualsRoot, { withFileTypes: true });
      for (const ve of vEntries) {
        if (!ve.isDirectory()) continue;
        const vjPath = path.join(visualsRoot, ve.name, "visual.json");
        if (!(await fileExists(vjPath))) continue;
        const vj = await readJson<{
          name: string;
          position?: { x: number; y: number; width: number; height: number };
          visual?: { visualType?: string };
        }>(vjPath);
        visuals.push({
          visualId: vj.name ?? ve.name,
          visualType: vj.visual?.visualType ?? "unknown",
          position: {
            x: vj.position?.x ?? 0,
            y: vj.position?.y ?? 0,
            width: vj.position?.width ?? 0,
            height: vj.position?.height ?? 0,
          },
        });
      }
    }

    summaries.push({
      pageId: page.name ?? pageId,
      displayName: page.displayName ?? pageId,
      width: page.width ?? 1280,
      height: page.height ?? 720,
      displayOption: page.displayOption ?? "FitToPage",
      visuals,
    });
  }

  return summaries;
}

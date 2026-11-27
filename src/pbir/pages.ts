import fs from "node:fs/promises";
import path from "node:path";
import { ensureDir, fileExists, readJson, writeJson } from "../utils/fs.js";
import { newPbiId } from "../utils/ids.js";
import { FieldBinding, buildFieldExpr } from "./visuals.js";
import { addActionButton } from "./navigation.js";

export type PageDisplayOption = "FitToPage" | "FitToWidth" | "ActualSize";
export type PageVisibility = "AlwaysVisible" | "HiddenInViewMode";
export type PageUsageType = "Drillthrough" | "Tooltip";
export type VisualInteractionType =
  | "Default"
  | "DataFilter"
  | "HighlightFilter"
  | "NoFilter";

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
  visibility?: PageVisibility;
  type?: PageUsageType;
  pageBinding?: {
    name: string;
    type: "Default" | "Drillthrough" | "Tooltip";
    referenceScope?: "Default" | "CrossReport";
    acceptsFilterContext?: "Default" | "None";
    parameters?: Array<{
      name: string;
      boundFilter?: string;
      fieldExpr?: Record<string, unknown>;
    }>;
  };
  filterConfig?: {
    filters: Array<Record<string, unknown>>;
    filterSortOrder?: "Ascending" | "Descending" | "Custom";
  };
  visualInteractions?: Array<{
    source: string;
    target: string;
    type: VisualInteractionType;
  }>;
  objects?: Record<string, unknown>;
}

export interface CreatePageInput {
  displayName: string;
  width?: number;
  height?: number;
  displayOption?: PageDisplayOption;
  visibility?: PageVisibility;
  backgroundColor?: string;
  pageId?: string;
  setActive?: boolean;
}

export interface PageSummary {
  pageId: string;
  displayName: string;
  width: number;
  height: number;
  displayOption: string;
  visibility: PageVisibility;
  pageType?: string;
  visuals: Array<{
    visualId: string;
    visualType: string;
    parentGroupName?: string;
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

function buildBackgroundObjects(hexColor: string): Record<string, unknown> {
  return {
    background: [
      {
        properties: {
          color: {
            solid: {
              color: {
                expr: {
                  Literal: {
                    Value: `'${hexColor}'`,
                  },
                },
              },
            },
          },
          transparency: {
            expr: {
              Literal: {
                Value: "0D",
              },
            },
          },
        },
      },
    ],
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
      "https://developer.microsoft.com/json-schemas/fabric/item/report/definition/page/2.0.0/schema.json",
    name: pageId,
    displayName: input.displayName,
    displayOption: input.displayOption ?? "FitToPage",
    height: input.height ?? 720,
    width: input.width ?? 1280,
  };

  if (input.visibility && input.visibility !== "AlwaysVisible") {
    pageJson.visibility = input.visibility;
  }
  if (input.backgroundColor) {
    pageJson.objects = buildBackgroundObjects(input.backgroundColor);
  }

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

export interface ConfigureDrillthroughInput {
  pageId: string;
  fields: FieldBinding[];
  crossReport?: boolean;
  hideInViewMode?: boolean;
  addBackButton?: boolean;
  backButtonLabel?: string;
}

export async function configureDrillthroughPage(
  reportDefDir: string,
  input: ConfigureDrillthroughInput
): Promise<{ pagePath: string; backButtonVisualId?: string }> {
  const pagePath = path.join(reportDefDir, "pages", input.pageId, "page.json");
  if (!(await fileExists(pagePath))) {
    throw new Error(`Page "${input.pageId}" not found.`);
  }

  const page = await readJson<PageDefinition>(pagePath);
  page.$schema =
    "https://developer.microsoft.com/json-schemas/fabric/item/report/definition/page/2.0.0/schema.json";
  page.type = "Drillthrough";
  if (input.hideInViewMode !== false) {
    page.visibility = "HiddenInViewMode";
  }

  const existingFilters = page.filterConfig?.filters ?? [];
  const parameters: NonNullable<PageDefinition["pageBinding"]>["parameters"] =
    [];

  for (const f of input.fields) {
    const filterName = `DrillFilter_${newPbiId().slice(0, 12)}`;
    const paramName = `DrillParam_${newPbiId().slice(0, 12)}`;
    const fieldExpr = buildFieldExpr(f);

    existingFilters.push({
      name: filterName,
      field: fieldExpr,
      type: "Passthrough",
      howCreated: "Drillthrough",
    });

    parameters.push({
      name: paramName,
      boundFilter: filterName,
      fieldExpr,
    });
  }

  page.filterConfig = {
    ...(page.filterConfig ?? {}),
    filters: existingFilters,
  };

  page.pageBinding = {
    name: page.pageBinding?.name ?? newPbiId(),
    type: "Drillthrough",
    referenceScope: input.crossReport ? "CrossReport" : "Default",
    acceptsFilterContext: "Default",
    parameters,
  };

  await writeJson(pagePath, page);

  let backButtonVisualId: string | undefined;
  if (input.addBackButton !== false) {
    const btn = await addActionButton(reportDefDir, {
      pageId: input.pageId,
      position: { x: 16, y: 16, width: 110, height: 36, z: 5000 },
      text: input.backButtonLabel ?? "← Back",
      actionType: "Back",
      shapeType: "RoundedRectangle",
      fillColor: "#E1DFDD",
      fontColor: "#252423",
    });
    backButtonVisualId = btn.visualId;
  }

  return { pagePath, backButtonVisualId };
}

export interface CreateTooltipPageInput {
  displayName: string;
  width?: number;
  height?: number;
  fields?: FieldBinding[];
  backgroundColor?: string;
}

export async function createTooltipPage(
  reportDefDir: string,
  input: CreateTooltipPageInput
): Promise<{ pageId: string; pagePath: string }> {
  const { pageId, pagePath } = await createPage(reportDefDir, {
    displayName: input.displayName,
    width: input.width ?? 320,
    height: input.height ?? 240,
    displayOption: "ActualSize",
    visibility: "HiddenInViewMode",
    backgroundColor: input.backgroundColor,
    setActive: false,
  });

  const page = await readJson<PageDefinition>(pagePath);
  page.type = "Tooltip";
  page.pageBinding = {
    name: newPbiId(),
    type: "Tooltip",
    parameters: (input.fields ?? []).map((f) => ({
      name: `TooltipParam_${newPbiId().slice(0, 12)}`,
      fieldExpr: buildFieldExpr(f),
    })),
  };

  await writeJson(pagePath, page);
  return { pageId, pagePath };
}

export async function setVisualInteractions(
  reportDefDir: string,
  pageId: string,
  interactions: Array<{
    sourceVisualId: string;
    targetVisualId: string;
    type: VisualInteractionType;
  }>
): Promise<{ pagePath: string; count: number }> {
  const pagePath = path.join(reportDefDir, "pages", pageId, "page.json");
  if (!(await fileExists(pagePath))) {
    throw new Error(`Page "${pageId}" not found.`);
  }

  const page = await readJson<PageDefinition>(pagePath);
  page.$schema =
    "https://developer.microsoft.com/json-schemas/fabric/item/report/definition/page/2.0.0/schema.json";

  const map = new Map<
    string,
    { source: string; target: string; type: VisualInteractionType }
  >();
  for (const existing of page.visualInteractions ?? []) {
    map.set(`${existing.source}->${existing.target}`, existing);
  }
  for (const item of interactions) {
    map.set(`${item.sourceVisualId}->${item.targetVisualId}`, {
      source: item.sourceVisualId,
      target: item.targetVisualId,
      type: item.type,
    });
  }

  page.visualInteractions = Array.from(map.values());
  await writeJson(pagePath, page);
  return { pagePath, count: page.visualInteractions.length };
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
          parentGroupName?: string;
          position?: { x: number; y: number; width: number; height: number };
          visual?: { visualType?: string };
          visualGroup?: { displayName?: string };
        }>(vjPath);
        visuals.push({
          visualId: vj.name ?? ve.name,
          visualType:
            vj.visual?.visualType ??
            (vj.visualGroup ? `visualGroup(${vj.visualGroup.displayName})` : "unknown"),
          parentGroupName: vj.parentGroupName,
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
      visibility: page.visibility ?? "AlwaysVisible",
      pageType: page.type ?? page.pageBinding?.type,
      visuals,
    });
  }

  return summaries;
}

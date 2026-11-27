import fs from "node:fs/promises";
import path from "node:path";
import { ensureDir, fileExists, readJson, writeJson } from "../utils/fs.js";
import { newPbiId } from "../utils/ids.js";

export type SupportedVisualType =
  | "clusteredColumnChart"
  | "clusteredBarChart"
  | "stackedColumnChart"
  | "stackedBarChart"
  | "hundredPercentStackedColumnChart"
  | "hundredPercentStackedBarChart"
  | "lineChart"
  | "areaChart"
  | "stackedAreaChart"
  | "lineStackedColumnComboChart"
  | "lineClusteredColumnComboChart"
  | "ribbonChart"
  | "waterfallChart"
  | "funnel"
  | "scatterChart"
  | "pieChart"
  | "donutChart"
  | "treemap"
  | "card"
  | "cardVisual"
  | "kpi"
  | "gauge"
  | "tableEx"
  | "pivotTable"
  | "decompositionTreeVisual"
  | "map"
  | "filledMap"
  | "slicer"
  | "textbox";

export interface FieldBinding {
  table: string;
  field: string;
  kind: "column" | "measure";
  displayName?: string;
}

export interface VisualPosition {
  x: number;
  y: number;
  width: number;
  height: number;
  z?: number;
  tabOrder?: number;
}

export interface AddVisualInput {
  pageId: string;
  visualId?: string;
  visualType: SupportedVisualType;
  position: VisualPosition;
  title?: string;
  parentGroupName?: string;
  isHidden?: boolean;
  tooltipPageId?: string;
  // Data bindings by semantic role
  category?: FieldBinding[];
  values?: FieldBinding[];
  series?: FieldBinding[];
  secondaryValues?: FieldBinding[];
  rows?: FieldBinding[];
  columns?: FieldBinding[];
  // Sort definition
  sortBy?: {
    binding: FieldBinding;
    direction: "Ascending" | "Descending";
  };
  // Textbox content
  text?: string;
  fontSizePt?: number;
}

export interface UpdateVisualInput {
  pageId: string;
  visualId: string;
  position?: Partial<VisualPosition>;
  title?: string;
  parentGroupName?: string;
  isHidden?: boolean;
  tooltipPageId?: string;
  category?: FieldBinding[];
  values?: FieldBinding[];
  series?: FieldBinding[];
  secondaryValues?: FieldBinding[];
  rows?: FieldBinding[];
  columns?: FieldBinding[];
  text?: string;
}

export function escapePbiLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

export function buildFieldExpr(binding: FieldBinding): Record<string, unknown> {
  const key = binding.kind === "measure" ? "Measure" : "Column";
  return {
    [key]: {
      Expression: {
        SourceRef: {
          Entity: binding.table,
        },
      },
      Property: binding.field,
    },
  };
}

function buildProjection(binding: FieldBinding): Record<string, unknown> {
  const proj: Record<string, unknown> = {
    field: buildFieldExpr(binding),
    queryRef: `${binding.table}.${binding.field}`,
    nativeQueryRef: binding.displayName ?? binding.field,
  };
  if (binding.displayName) {
    proj.displayName = binding.displayName;
  }
  return proj;
}

function buildQueryState(
  visualType: SupportedVisualType,
  input: Pick<
    AddVisualInput,
    "category" | "values" | "series" | "secondaryValues" | "rows" | "columns"
  >
): Record<string, { projections: Array<Record<string, unknown>> }> | undefined {
  if (visualType === "textbox") {
    return undefined;
  }

  const state: Record<string, { projections: Array<Record<string, unknown>> }> =
    {};

  const addRole = (roleName: string, bindings?: FieldBinding[]) => {
    if (bindings && bindings.length > 0) {
      state[roleName] = {
        projections: bindings.map(buildProjection),
      };
    }
  };

  switch (visualType) {
    case "clusteredColumnChart":
    case "clusteredBarChart":
    case "stackedColumnChart":
    case "stackedBarChart":
    case "hundredPercentStackedColumnChart":
    case "hundredPercentStackedBarChart":
    case "lineChart":
    case "areaChart":
    case "stackedAreaChart":
    case "ribbonChart":
      addRole("Category", input.category);
      addRole("Y", input.values);
      addRole("Series", input.series);
      break;
    case "lineStackedColumnComboChart":
    case "lineClusteredColumnComboChart":
      addRole("Category", input.category);
      addRole("ColumnY", input.values);
      addRole("LineY", input.secondaryValues);
      addRole("Series", input.series);
      break;
    case "waterfallChart":
      addRole("Category", input.category);
      addRole("Y", input.values);
      addRole("Breakdown", input.series);
      break;
    case "funnel":
    case "pieChart":
    case "donutChart":
      addRole("Category", input.category);
      addRole("Y", input.values);
      break;
    case "treemap":
      addRole("Group", input.category);
      addRole("Details", input.series);
      addRole("Values", input.values);
      break;
    case "scatterChart":
      addRole("Category", input.category);
      addRole("Series", input.series);
      addRole("X", input.values ? [input.values[0]] : undefined);
      addRole(
        "Y",
        input.secondaryValues ??
          (input.values && input.values.length > 1
            ? [input.values[1]]
            : undefined)
      );
      break;
    case "card":
      addRole("Values", input.values);
      break;
    case "cardVisual":
      addRole("Data", input.values);
      break;
    case "kpi":
      addRole("Indicator", input.values ? [input.values[0]] : undefined);
      addRole("TrendLine", input.category);
      addRole(
        "Goal",
        input.secondaryValues ??
          (input.values && input.values.length > 1
            ? input.values.slice(1)
            : undefined)
      );
      break;
    case "gauge":
      addRole("Y", input.values ? [input.values[0]] : undefined);
      addRole("TargetValue", input.secondaryValues);
      break;
    case "tableEx":
      addRole("Values", input.values);
      break;
    case "pivotTable":
      addRole("Rows", input.rows);
      addRole("Columns", input.columns);
      addRole("Values", input.values);
      break;
    case "decompositionTreeVisual":
      addRole("Analyze", input.values);
      addRole("ExplainBy", input.category);
      break;
    case "map":
    case "filledMap":
      addRole("Category", input.category);
      addRole("Series", input.series);
      addRole("Size", input.values);
      break;
    case "slicer":
      addRole("Values", input.values ?? input.category);
      break;
  }

  return Object.keys(state).length > 0 ? state : undefined;
}

function buildContainerObjects(options: {
  title?: string;
  tooltipPageId?: string;
}): Record<string, unknown> | undefined {
  const container: Record<string, unknown> = {};

  if (options.title) {
    container.title = [
      {
        properties: {
          show: { expr: { Literal: { Value: "true" } } },
          text: { expr: { Literal: { Value: escapePbiLiteral(options.title) } } },
        },
      },
    ];
  }

  if (options.tooltipPageId) {
    container.visualTooltip = [
      {
        properties: {
          show: { expr: { Literal: { Value: "true" } } },
          type: { expr: { Literal: { Value: "'ReportPage'" } } },
          section: {
            expr: { Literal: { Value: escapePbiLiteral(options.tooltipPageId) } },
          },
        },
      },
    ];
  }

  return Object.keys(container).length > 0 ? container : undefined;
}

function buildTextboxObjects(
  text: string,
  fontSizePt = 14
): Record<string, unknown> {
  return {
    general: [
      {
        properties: {
          paragraphs: [
            {
              textRuns: [
                {
                  value: text,
                  textStyle: {
                    fontSize: `${fontSizePt}pt`,
                  },
                },
              ],
            },
          ],
        },
      },
    ],
  };
}

export async function addVisual(
  reportDefDir: string,
  input: AddVisualInput
): Promise<{ visualId: string; visualPath: string }> {
  const pageDir = path.join(reportDefDir, "pages", input.pageId);
  if (!(await fileExists(path.join(pageDir, "page.json")))) {
    throw new Error(
      `Page "${input.pageId}" not found. Create it first with report_create_page.`
    );
  }

  const visualId = input.visualId ?? newPbiId();
  const visualDir = path.join(pageDir, "visuals", visualId);
  await ensureDir(visualDir);

  const queryState = buildQueryState(input.visualType, input);
  const visualObj: Record<string, unknown> = {
    visualType: input.visualType,
  };

  if (queryState) {
    const query: Record<string, unknown> = { queryState };
    if (input.sortBy) {
      query.sortDefinition = {
        sort: [
          {
            field: buildFieldExpr(input.sortBy.binding),
            direction: input.sortBy.direction,
          },
        ],
        isDefaultSort: true,
      };
    }
    visualObj.query = query;
  }

  if (input.visualType === "textbox" && input.text !== undefined) {
    visualObj.objects = buildTextboxObjects(input.text, input.fontSizePt);
  }

  const containerObjects = buildContainerObjects({
    title: input.title,
    tooltipPageId: input.tooltipPageId,
  });
  if (containerObjects) {
    visualObj.visualContainerObjects = containerObjects;
  }

  const visualJson: Record<string, unknown> = {
    $schema:
      "https://developer.microsoft.com/json-schemas/fabric/item/report/definition/visualContainer/1.7.0/schema.json",
    name: visualId,
    position: {
      x: input.position.x,
      y: input.position.y,
      z: input.position.z ?? 0,
      height: input.position.height,
      width: input.position.width,
      tabOrder: input.position.tabOrder ?? 0,
    },
    visual: visualObj,
  };

  if (input.parentGroupName) {
    visualJson.parentGroupName = input.parentGroupName;
  }
  if (input.isHidden) {
    visualJson.isHidden = true;
  }

  const visualPath = path.join(visualDir, "visual.json");
  await writeJson(visualPath, visualJson);
  return { visualId, visualPath };
}

export async function updateVisual(
  reportDefDir: string,
  input: UpdateVisualInput
): Promise<{ visualPath: string }> {
  const visualPath = path.join(
    reportDefDir,
    "pages",
    input.pageId,
    "visuals",
    input.visualId,
    "visual.json"
  );
  if (!(await fileExists(visualPath))) {
    throw new Error(
      `Visual "${input.visualId}" on page "${input.pageId}" not found.`
    );
  }

  const doc = await readJson<{
    position: Record<string, number>;
    parentGroupName?: string;
    isHidden?: boolean;
    visual: Record<string, unknown>;
  }>(visualPath);

  if (input.position) {
    doc.position = {
      ...doc.position,
      ...input.position,
    };
  }
  if (input.parentGroupName !== undefined) {
    doc.parentGroupName = input.parentGroupName;
  }
  if (input.isHidden !== undefined) {
    doc.isHidden = input.isHidden;
  }

  if (input.title !== undefined || input.tooltipPageId !== undefined) {
    const existing =
      (doc.visual.visualContainerObjects as Record<string, unknown>) ?? {};
    const updates =
      buildContainerObjects({
        title: input.title,
        tooltipPageId: input.tooltipPageId,
      }) ?? {};
    doc.visual.visualContainerObjects = {
      ...existing,
      ...updates,
    };
  }

  const vType = doc.visual.visualType as SupportedVisualType;
  if (
    input.category ||
    input.values ||
    input.series ||
    input.secondaryValues ||
    input.rows ||
    input.columns
  ) {
    const queryState = buildQueryState(vType, input);
    if (queryState) {
      const existingQuery = (doc.visual.query as Record<string, unknown>) ?? {};
      doc.visual.query = {
        ...existingQuery,
        queryState,
      };
    }
  }

  if (vType === "textbox" && input.text !== undefined) {
    doc.visual.objects = buildTextboxObjects(input.text);
  }

  await writeJson(visualPath, doc);
  return { visualPath };
}

export async function deleteVisual(
  reportDefDir: string,
  pageId: string,
  visualId: string
): Promise<boolean> {
  const visualDir = path.join(
    reportDefDir,
    "pages",
    pageId,
    "visuals",
    visualId
  );
  if (!(await fileExists(visualDir))) {
    return false;
  }
  await fs.rm(visualDir, { recursive: true, force: true });
  return true;
}

export interface GroupVisualsInput {
  pageId: string;
  groupId?: string;
  displayName: string;
  visualIds: string[];
  groupMode?: "ScaleMode" | "ScrollMode";
}

export async function groupVisuals(
  reportDefDir: string,
  input: GroupVisualsInput
): Promise<{ groupId: string; groupPath: string }> {
  const visualsDir = path.join(reportDefDir, "pages", input.pageId, "visuals");
  if (!(await fileExists(visualsDir))) {
    throw new Error(`Page "${input.pageId}" not found.`);
  }

  // Compute bounding box from children
  let minX = Infinity;
  let minY = Infinity;
  let maxRight = -Infinity;
  let maxBottom = -Infinity;
  let maxZ = 0;

  for (const vid of input.visualIds) {
    const childPath = path.join(visualsDir, vid, "visual.json");
    if (!(await fileExists(childPath))) {
      throw new Error(`Visual "${vid}" not found on page "${input.pageId}".`);
    }
    const child = await readJson<{
      position: { x: number; y: number; width: number; height: number; z?: number };
    }>(childPath);
    minX = Math.min(minX, child.position.x);
    minY = Math.min(minY, child.position.y);
    maxRight = Math.max(maxRight, child.position.x + child.position.width);
    maxBottom = Math.max(maxBottom, child.position.y + child.position.height);
    maxZ = Math.max(maxZ, child.position.z ?? 0);
  }

  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    maxRight = 300;
    maxBottom = 100;
  }

  const groupId = input.groupId ?? newPbiId();
  const groupDir = path.join(visualsDir, groupId);
  await ensureDir(groupDir);

  const groupJson = {
    $schema:
      "https://developer.microsoft.com/json-schemas/fabric/item/report/definition/visualContainer/1.7.0/schema.json",
    name: groupId,
    position: {
      x: minX,
      y: minY,
      z: maxZ,
      width: Math.max(1, maxRight - minX),
      height: Math.max(1, maxBottom - minY),
      tabOrder: 0,
    },
    visualGroup: {
      displayName: input.displayName,
      groupMode: input.groupMode ?? "ScaleMode",
    },
  };

  const groupPath = path.join(groupDir, "visual.json");
  await writeJson(groupPath, groupJson);

  // Convert child coordinates relative to group container and set parentGroupName
  for (const vid of input.visualIds) {
    const childPath = path.join(visualsDir, vid, "visual.json");
    const child = await readJson<{
      position: { x: number; y: number; width: number; height: number; z?: number };
      parentGroupName?: string;
    }>(childPath);
    child.parentGroupName = groupId;
    child.position.x = Math.max(0, child.position.x - minX);
    child.position.y = Math.max(0, child.position.y - minY);
    await writeJson(childPath, child);
  }

  return { groupId, groupPath };
}

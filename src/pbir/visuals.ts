import fs from "node:fs/promises";
import path from "node:path";
import { ensureDir, fileExists, readJson, writeJson } from "../utils/fs.js";
import { newPbiId } from "../utils/ids.js";

export type SupportedVisualType =
  | "clusteredColumnChart"
  | "clusteredBarChart"
  | "stackedColumnChart"
  | "stackedBarChart"
  | "lineChart"
  | "areaChart"
  | "pieChart"
  | "donutChart"
  | "card"
  | "cardVisual"
  | "tableEx"
  | "pivotTable"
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
  // Data bindings by semantic role
  category?: FieldBinding[];
  values?: FieldBinding[];
  series?: FieldBinding[];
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
  category?: FieldBinding[];
  values?: FieldBinding[];
  series?: FieldBinding[];
  rows?: FieldBinding[];
  columns?: FieldBinding[];
  text?: string;
}

function escapePbiLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function buildFieldExpr(binding: FieldBinding): Record<string, unknown> {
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
  input: Pick<AddVisualInput, "category" | "values" | "series" | "rows" | "columns">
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
    case "lineChart":
    case "areaChart":
      addRole("Category", input.category);
      addRole("Y", input.values);
      addRole("Series", input.series);
      break;
    case "pieChart":
    case "donutChart":
      addRole("Category", input.category);
      addRole("Y", input.values);
      break;
    case "card":
      addRole("Values", input.values);
      break;
    case "cardVisual":
      addRole("Data", input.values);
      break;
    case "tableEx":
      addRole("Values", input.values);
      break;
    case "pivotTable":
      addRole("Rows", input.rows);
      addRole("Columns", input.columns);
      addRole("Values", input.values);
      break;
    case "slicer":
      addRole("Values", input.values ?? input.category);
      break;
  }

  return Object.keys(state).length > 0 ? state : undefined;
}

function buildTitleContainerObjects(title: string): Record<string, unknown> {
  return {
    title: [
      {
        properties: {
          show: {
            expr: {
              Literal: {
                Value: "true",
              },
            },
          },
          text: {
            expr: {
              Literal: {
                Value: escapePbiLiteral(title),
              },
            },
          },
        },
      },
    ],
  };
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

  if (input.title) {
    visualObj.visualContainerObjects = buildTitleContainerObjects(input.title);
  }

  const visualJson = {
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
    visual: Record<string, unknown>;
  }>(visualPath);

  if (input.position) {
    doc.position = {
      ...doc.position,
      ...input.position,
    };
  }

  if (input.title !== undefined) {
    const existing =
      (doc.visual.visualContainerObjects as Record<string, unknown>) ?? {};
    doc.visual.visualContainerObjects = {
      ...existing,
      ...buildTitleContainerObjects(input.title),
    };
  }

  const vType = doc.visual.visualType as SupportedVisualType;
  if (
    input.category ||
    input.values ||
    input.series ||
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

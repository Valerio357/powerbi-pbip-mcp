#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { resolvePbipContext } from "./utils/fs.js";
import {
  deleteTable,
  listTables,
  upsertTable,
} from "./tmdl/tables.js";
import {
  deleteMeasure,
  listMeasures,
  upsertMeasure,
} from "./tmdl/measures.js";
import {
  deleteRelationship,
  listRelationships,
  upsertRelationship,
} from "./tmdl/relationships.js";
import {
  listExpressions,
  upsertExpression,
} from "./tmdl/expressions.js";
import { createPbipProject } from "./pbir/scaffold.js";
import { createPage, deletePage, listPages } from "./pbir/pages.js";
import {
  addVisual,
  deleteVisual,
  updateVisual,
} from "./pbir/visuals.js";
import { applyCustomTheme } from "./pbir/themes.js";

const FieldBindingSchema = z.object({
  table: z.string().min(1).describe("Semantic model table name"),
  field: z.string().min(1).describe("Column or measure name"),
  kind: z.enum(["column", "measure"]).describe("Whether the field is a column or DAX measure"),
  displayName: z.string().optional().describe("Optional display label override"),
});

const VisualPositionSchema = z.object({
  x: z.number().describe("X coordinate in canvas pixels (standard page width: 1280)"),
  y: z.number().describe("Y coordinate in canvas pixels (standard page height: 720)"),
  width: z.number().positive().describe("Visual width in pixels"),
  height: z.number().positive().describe("Visual height in pixels"),
  z: z.number().optional().describe("Z-index layering order"),
  tabOrder: z.number().optional().describe("Keyboard tab order"),
});

const SupportedVisualTypeSchema = z.enum([
  "clusteredColumnChart",
  "clusteredBarChart",
  "stackedColumnChart",
  "stackedBarChart",
  "lineChart",
  "areaChart",
  "pieChart",
  "donutChart",
  "card",
  "cardVisual",
  "tableEx",
  "pivotTable",
  "slicer",
  "textbox",
]);

function ok(data: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: typeof data === "string" ? data : JSON.stringify(data, null, 2),
      },
    ],
  };
}

export function createPowerBiPbipServer(): McpServer {
  const server = new McpServer({
    name: "powerbi-pbip-mcp",
    version: "0.1.0",
  });

  // ---------------------------------------------------------------------------
  // 1. PROJECT MANAGEMENT
  // ---------------------------------------------------------------------------

  server.tool(
    "pbip_create_project",
    "Create a new cross-platform Power BI Project (.pbip) with TMDL semantic model and PBIR report structure, ready to open in Power BI Desktop or deploy to Fabric.",
    {
      parentDir: z.string().min(1).describe("Parent directory where the project folder will be created"),
      projectName: z.string().min(1).describe("Project name (used for folder, .pbip, .Report, and .SemanticModel)"),
      culture: z.string().optional().describe("Model culture (default: en-US, e.g. it-IT)"),
      compatibilityLevel: z.number().int().optional().describe("Tabular compatibility level (default: 1567)"),
      initialPageName: z.string().optional().describe("Display name for the initial report page (default: Overview; pass empty string to skip)"),
    },
    async (args) => {
      const created = await createPbipProject(args);
      return ok({
        status: "created",
        ...created,
      });
    }
  );

  server.tool(
    "pbip_inspect_project",
    "Inspect an existing Power BI Project (.pbip) directory or .pbip file and summarize its semantic model (tables, columns, measures, Power Query M partitions, expressions, relationships) and PBIR report (pages, visuals).",
    {
      projectPath: z.string().min(1).describe("Path to the .pbip file or project root folder"),
    },
    async ({ projectPath }) => {
      const ctx = await resolvePbipContext(projectPath);
      const [tables, measures, relationships, expressions, pages] =
        await Promise.all([
          listTables(ctx.semanticModelDefinitionDir),
          listMeasures(ctx.semanticModelDefinitionDir),
          listRelationships(ctx.semanticModelDefinitionDir),
          listExpressions(ctx.semanticModelDefinitionDir),
          listPages(ctx.reportDefinitionDir),
        ]);

      return ok({
        projectName: ctx.projectName,
        pbipFilePath: ctx.pbipFilePath,
        semanticModelDir: ctx.semanticModelDir,
        reportDir: ctx.reportDir,
        semanticModel: {
          tableCount: tables.length,
          tables: tables.map((t) => ({
            name: t.name,
            columns: t.columns,
            measures: t.measures,
            partitions: t.partitions.map((p) => ({
              name: p.name,
              type: p.type,
            })),
          })),
          measureCount: measures.length,
          relationships: relationships.map((r) => ({
            id: r.id,
            from: r.fromColumn,
            to: r.toColumn,
            crossFilteringBehavior: r.crossFilteringBehavior ?? "oneDirection",
            isActive: r.isActive,
          })),
          expressions: expressions.map((e) => ({
            name: e.name,
            expression: e.expression,
          })),
        },
        report: {
          pageCount: pages.length,
          pages,
        },
      });
    }
  );

  // ---------------------------------------------------------------------------
  // 2. POWER QUERY (M)
  // ---------------------------------------------------------------------------

  server.tool(
    "pq_set_table_query",
    "Create or replace the Power Query M partition script for a table in the TMDL semantic model (creates the table file if it does not exist yet).",
    {
      projectPath: z.string().min(1).describe("Path to the .pbip file or project root folder"),
      tableName: z.string().min(1).describe("Target table name"),
      mExpression: z.string().min(1).describe("Power Query M script (e.g. let ... in ...)"),
      partitionName: z.string().optional().describe("Optional partition name (default: <tableName>-Partition)"),
      mode: z.enum(["import", "directQuery", "dual"]).optional().describe("Storage mode (default: import)"),
    },
    async ({ projectPath, tableName, mExpression, partitionName, mode }) => {
      const ctx = await resolvePbipContext(projectPath);
      const res = await upsertTable(ctx.semanticModelDefinitionDir, {
        name: tableName,
        partition: {
          name: partitionName,
          type: "m",
          mode: mode ?? "import",
          source: mExpression,
        },
      });
      return ok({
        status: res.created ? "created_table_with_query" : "updated_query",
        tableName,
        filePath: res.filePath,
      });
    }
  );

  server.tool(
    "pq_upsert_expression",
    "Create or update a shared Power Query M expression or parameter in definition/expressions.tmdl.",
    {
      projectPath: z.string().min(1).describe("Path to the .pbip file or project root folder"),
      name: z.string().min(1).describe("Expression or parameter name"),
      mExpression: z.string().min(1).describe("Power Query M expression or literal parameter value (e.g. '\"https://api.example.com\"' or 'let ... in ...')"),
      isParameter: z.boolean().optional().describe("Mark as a Power Query parameter (adds meta [IsParameterQuery=true, ...])"),
      parameterType: z.enum(["Text", "Number", "Date", "DateTime", "Logical", "Any"]).optional().describe("Parameter type when isParameter is true"),
      description: z.string().optional().describe("Optional documentation comment"),
    },
    async ({ projectPath, ...input }) => {
      const ctx = await resolvePbipContext(projectPath);
      const res = await upsertExpression(ctx.semanticModelDefinitionDir, input);
      return ok({
        status: res.created ? "created" : "updated",
        name: input.name,
        filePath: res.filePath,
      });
    }
  );

  server.tool(
    "pq_get_queries",
    "Read all Power Query M partitions across tables and shared expressions/parameters from expressions.tmdl.",
    {
      projectPath: z.string().min(1).describe("Path to the .pbip file or project root folder"),
      tableName: z.string().optional().describe("Optional table name filter"),
    },
    async ({ projectPath, tableName }) => {
      const ctx = await resolvePbipContext(projectPath);
      const [tables, expressions] = await Promise.all([
        listTables(ctx.semanticModelDefinitionDir),
        listExpressions(ctx.semanticModelDefinitionDir),
      ]);

      const filtered = tableName
        ? tables.filter((t) => t.name.toLowerCase() === tableName.toLowerCase())
        : tables;

      return ok({
        tablePartitions: filtered.map((t) => ({
          table: t.name,
          partitions: t.partitions,
        })),
        sharedExpressions: tableName
          ? []
          : expressions.map((e) => ({
              name: e.name,
              expression: e.expression,
            })),
      });
    }
  );

  // ---------------------------------------------------------------------------
  // 3. DATA MODEL (TMDL)
  // ---------------------------------------------------------------------------

  server.tool(
    "model_upsert_table",
    "Create or update a semantic model table (.tmdl) with columns (physical or DAX calculated) and an optional Power Query M or DAX calculated table partition.",
    {
      projectPath: z.string().min(1).describe("Path to the .pbip file or project root folder"),
      tableName: z.string().min(1).describe("Table name"),
      description: z.string().optional().describe("Optional table description"),
      isHidden: z.boolean().optional().describe("Hide table in report view"),
      columns: z
        .array(
          z.object({
            name: z.string().min(1),
            dataType: z.enum([
              "string",
              "int64",
              "double",
              "decimal",
              "boolean",
              "dateTime",
              "binary",
            ]),
            sourceColumn: z.string().optional().describe("Source column name (defaults to column name)"),
            expression: z.string().optional().describe("DAX expression for a calculated column"),
            formatString: z.string().optional().describe("Power BI format string (e.g. #,0.00 or yyyy-MM-dd)"),
            summarizeBy: z
              .enum([
                "none",
                "sum",
                "count",
                "min",
                "max",
                "average",
                "distinctCount",
              ])
              .optional(),
            isHidden: z.boolean().optional(),
            sortByColumn: z.string().optional().describe("Name of another column to sort by"),
            description: z.string().optional(),
          })
        )
        .optional()
        .describe("Columns to add or update"),
      partition: z
        .object({
          name: z.string().optional(),
          type: z.enum(["m", "calculated"]),
          mode: z.enum(["import", "directQuery", "dual"]).optional(),
          source: z.string().min(1).describe("Power Query M code (for type 'm') or DAX table expression (for type 'calculated')"),
        })
        .optional()
        .describe("Table partition definition"),
    },
    async ({ projectPath, tableName, ...rest }) => {
      const ctx = await resolvePbipContext(projectPath);
      const res = await upsertTable(ctx.semanticModelDefinitionDir, {
        name: tableName,
        ...rest,
      });
      return ok({
        status: res.created ? "created" : "updated",
        tableName,
        filePath: res.filePath,
      });
    }
  );

  server.tool(
    "model_delete_table",
    "Delete a table .tmdl file and remove its reference from model.tmdl.",
    {
      projectPath: z.string().min(1).describe("Path to the .pbip file or project root folder"),
      tableName: z.string().min(1).describe("Table name to delete"),
    },
    async ({ projectPath, tableName }) => {
      const ctx = await resolvePbipContext(projectPath);
      const deleted = await deleteTable(ctx.semanticModelDefinitionDir, tableName);
      return ok({ deleted, tableName });
    }
  );

  server.tool(
    "model_upsert_relationship",
    "Create or update a relationship between two tables in definition/relationships.tmdl.",
    {
      projectPath: z.string().min(1).describe("Path to the .pbip file or project root folder"),
      fromTable: z.string().min(1).describe("Many-side (fact) table name"),
      fromColumn: z.string().min(1).describe("Many-side column name"),
      toTable: z.string().min(1).describe("One-side (dimension) table name"),
      toColumn: z.string().min(1).describe("One-side column name"),
      crossFilteringBehavior: z
        .enum(["oneDirection", "bothDirections"])
        .optional()
        .describe("Cross-filter direction (default: oneDirection)"),
      isActive: z.boolean().optional().describe("Whether relationship is active (default: true)"),
      fromCardinality: z.enum(["many", "one"]).optional(),
      toCardinality: z.enum(["one", "many"]).optional(),
    },
    async ({ projectPath, ...input }) => {
      const ctx = await resolvePbipContext(projectPath);
      const res = await upsertRelationship(ctx.semanticModelDefinitionDir, input);
      return ok({
        status: res.created ? "created" : "updated",
        relationshipId: res.id,
      });
    }
  );

  server.tool(
    "model_delete_relationship",
    "Delete a relationship by ID or by (fromTable, fromColumn, toTable, toColumn).",
    {
      projectPath: z.string().min(1).describe("Path to the .pbip file or project root folder"),
      id: z.string().optional().describe("Relationship GUID"),
      fromTable: z.string().optional(),
      fromColumn: z.string().optional(),
      toTable: z.string().optional(),
      toColumn: z.string().optional(),
    },
    async ({ projectPath, ...selector }) => {
      const ctx = await resolvePbipContext(projectPath);
      const deleted = await deleteRelationship(
        ctx.semanticModelDefinitionDir,
        selector
      );
      return ok({ deleted });
    }
  );

  // ---------------------------------------------------------------------------
  // 4. DAX EDITOR
  // ---------------------------------------------------------------------------

  server.tool(
    "dax_upsert_measure",
    "Create or update a DAX measure inside a table's .tmdl file (preserves existing lineageTag, columns, and partitions).",
    {
      projectPath: z.string().min(1).describe("Path to the .pbip file or project root folder"),
      tableName: z.string().min(1).describe("Host table name (e.g. Sales or _Measures)"),
      measureName: z.string().min(1).describe("DAX measure name"),
      expression: z.string().min(1).describe("DAX formula (single-line or multi-line)"),
      formatString: z.string().optional().describe("Format string (e.g. €#,0.00, 0.0%, #,0)"),
      displayFolder: z.string().optional().describe("Display folder path (e.g. KPIs\\Revenue)"),
      description: z.string().optional().describe("Measure description (written as TMDL /// doc comments)"),
      isHidden: z.boolean().optional().describe("Hide measure in report view"),
    },
    async ({ projectPath, ...input }) => {
      const ctx = await resolvePbipContext(projectPath);
      const res = await upsertMeasure(ctx.semanticModelDefinitionDir, input);
      return ok({
        status: res.created ? "created" : "updated",
        tableName: input.tableName,
        measureName: input.measureName,
        filePath: res.filePath,
      });
    }
  );

  server.tool(
    "dax_delete_measure",
    "Delete a DAX measure from a table's .tmdl file.",
    {
      projectPath: z.string().min(1).describe("Path to the .pbip file or project root folder"),
      tableName: z.string().min(1).describe("Host table name"),
      measureName: z.string().min(1).describe("Measure name to remove"),
    },
    async ({ projectPath, tableName, measureName }) => {
      const ctx = await resolvePbipContext(projectPath);
      const deleted = await deleteMeasure(
        ctx.semanticModelDefinitionDir,
        tableName,
        measureName
      );
      return ok({ deleted, tableName, measureName });
    }
  );

  server.tool(
    "dax_list_measures",
    "List all DAX measures (with expressions, format strings, folders, descriptions) across the model or for a single table.",
    {
      projectPath: z.string().min(1).describe("Path to the .pbip file or project root folder"),
      tableName: z.string().optional().describe("Optional table filter"),
    },
    async ({ projectPath, tableName }) => {
      const ctx = await resolvePbipContext(projectPath);
      const measures = await listMeasures(
        ctx.semanticModelDefinitionDir,
        tableName
      );
      return ok({ count: measures.length, measures });
    }
  );

  // ---------------------------------------------------------------------------
  // 5. VISUAL BUILDER (PBIR)
  // ---------------------------------------------------------------------------

  server.tool(
    "report_create_page",
    "Create a new PBIR report page (page.json) and register it in pages.json.",
    {
      projectPath: z.string().min(1).describe("Path to the .pbip file or project root folder"),
      displayName: z.string().min(1).describe("Visible tab title of the page"),
      width: z.number().int().positive().optional().describe("Canvas width in px (default: 1280)"),
      height: z.number().int().positive().optional().describe("Canvas height in px (default: 720)"),
      displayOption: z
        .enum(["FitToPage", "FitToWidth", "ActualSize"])
        .optional()
        .describe("Page scaling mode (default: FitToPage)"),
      setActive: z.boolean().optional().describe("Set as the active default page"),
    },
    async ({ projectPath, ...input }) => {
      const ctx = await resolvePbipContext(projectPath);
      const res = await createPage(ctx.reportDefinitionDir, input);
      return ok({ status: "created", ...res });
    }
  );

  server.tool(
    "report_delete_page",
    "Delete a report page folder and remove it from pages.json.",
    {
      projectPath: z.string().min(1).describe("Path to the .pbip file or project root folder"),
      pageId: z.string().min(1).describe("Internal page ID (from report_create_page or pbip_inspect_project)"),
    },
    async ({ projectPath, pageId }) => {
      const ctx = await resolvePbipContext(projectPath);
      const deleted = await deletePage(ctx.reportDefinitionDir, pageId);
      return ok({ deleted, pageId });
    }
  );

  server.tool(
    "report_add_visual",
    "Add a visual to a PBIR report page (charts, cards, tables, matrices, slicers, textboxes) with validated Microsoft PBIR visual.json schema and queryState projections.",
    {
      projectPath: z.string().min(1).describe("Path to the .pbip file or project root folder"),
      pageId: z.string().min(1).describe("Target page ID"),
      visualType: SupportedVisualTypeSchema.describe("Power BI visual type"),
      position: VisualPositionSchema.describe("Canvas position and dimensions"),
      title: z.string().optional().describe("Visual title shown in the header"),
      category: z.array(FieldBindingSchema).optional().describe("Category / X-axis / Legend slice fields (for bar, column, line, area, pie, donut)"),
      values: z.array(FieldBindingSchema).optional().describe("Measure / Value / Y-axis / Slicer / Table columns"),
      series: z.array(FieldBindingSchema).optional().describe("Optional Legend / Series split field"),
      rows: z.array(FieldBindingSchema).optional().describe("Row fields (for pivotTable / matrix)"),
      columns: z.array(FieldBindingSchema).optional().describe("Column fields (for pivotTable / matrix)"),
      sortBy: z
        .object({
          binding: FieldBindingSchema,
          direction: z.enum(["Ascending", "Descending"]),
        })
        .optional()
        .describe("Optional default sort definition"),
      text: z.string().optional().describe("Text content (when visualType is 'textbox')"),
      fontSizePt: z.number().positive().optional().describe("Font size in points (when visualType is 'textbox')"),
    },
    async ({ projectPath, ...input }) => {
      const ctx = await resolvePbipContext(projectPath);
      const res = await addVisual(ctx.reportDefinitionDir, input);
      return ok({ status: "created", ...res });
    }
  );

  server.tool(
    "report_update_visual",
    "Update position, size, title, text, or data bindings of an existing PBIR visual.",
    {
      projectPath: z.string().min(1).describe("Path to the .pbip file or project root folder"),
      pageId: z.string().min(1).describe("Page ID containing the visual"),
      visualId: z.string().min(1).describe("Visual ID to update"),
      position: VisualPositionSchema.partial().optional(),
      title: z.string().optional(),
      category: z.array(FieldBindingSchema).optional(),
      values: z.array(FieldBindingSchema).optional(),
      series: z.array(FieldBindingSchema).optional(),
      rows: z.array(FieldBindingSchema).optional(),
      columns: z.array(FieldBindingSchema).optional(),
      text: z.string().optional(),
    },
    async ({ projectPath, ...input }) => {
      const ctx = await resolvePbipContext(projectPath);
      const res = await updateVisual(ctx.reportDefinitionDir, input);
      return ok({ status: "updated", ...res });
    }
  );

  server.tool(
    "report_delete_visual",
    "Remove a visual from a PBIR report page.",
    {
      projectPath: z.string().min(1).describe("Path to the .pbip file or project root folder"),
      pageId: z.string().min(1).describe("Page ID"),
      visualId: z.string().min(1).describe("Visual ID to delete"),
    },
    async ({ projectPath, pageId, visualId }) => {
      const ctx = await resolvePbipContext(projectPath);
      const deleted = await deleteVisual(
        ctx.reportDefinitionDir,
        pageId,
        visualId
      );
      return ok({ deleted, pageId, visualId });
    }
  );

  server.tool(
    "report_set_theme",
    "Apply a custom Power BI JSON theme to the report and register it in definition/report.json.",
    {
      projectPath: z.string().min(1).describe("Path to the .pbip file or project root folder"),
      themeName: z.string().min(1).describe("Theme name (e.g. CorporateBlue)"),
      theme: z
        .record(z.unknown())
        .describe("Power BI theme JSON object (e.g. { dataColors: [...], background: '#FFFFFF', foreground: '#222222' })"),
    },
    async ({ projectPath, themeName, theme }) => {
      const ctx = await resolvePbipContext(projectPath);
      const res = await applyCustomTheme(ctx.reportDir, themeName, theme);
      return ok({ status: "applied", themeName, ...res });
    }
  );

  return server;
}

async function main() {
  const server = createPowerBiPbipServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("powerbi-pbip-mcp running on stdio");
}

// Only auto-start stdio server when invoked directly as CLI entrypoint
const isDirectRun =
  process.argv[1] &&
  import.meta.url.endsWith(
    process.argv[1].replace(/\\/g, "/").split("/").pop() ?? ""
  );

if (isDirectRun) {
  main().catch((err) => {
    console.error("Fatal error in powerbi-pbip-mcp:", err);
    process.exit(1);
  });
}

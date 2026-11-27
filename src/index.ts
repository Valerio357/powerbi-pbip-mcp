#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { resolvePbipContext } from "./utils/fs.js";
import {
  listQueryGroups,
  upsertQueryGroup,
} from "./tmdl/scaffold.js";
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
import {
  deleteRole,
  listRoles,
  upsertRole,
} from "./tmdl/roles.js";
import {
  createFieldParameter,
  createWhatIfParameter,
  deleteHierarchy,
  upsertCalculationGroup,
  upsertHierarchy,
} from "./tmdl/advanced.js";
import { createPbipProject } from "./pbir/scaffold.js";
import {
  configureDrillthroughPage,
  createPage,
  createTooltipPage,
  deletePage,
  listPages,
  setVisualInteractions,
} from "./pbir/pages.js";
import {
  addVisual,
  deleteVisual,
  groupVisuals,
  updateVisual,
} from "./pbir/visuals.js";
import {
  addActionButton,
  addImageVisual,
  addNavbar,
  addShapeVisual,
} from "./pbir/navigation.js";
import {
  deleteBookmark,
  listBookmarks,
  setFilters,
  upsertBookmark,
} from "./pbir/filters_bookmarks.js";
import { applyCustomTheme } from "./pbir/themes.js";
import { auditReportLayout } from "./pbir/audit.js";
import { renderReportPreview } from "./pbir/preview.js";

const FieldBindingSchema = z.object({
  table: z.string().min(1).describe("Semantic model table name"),
  field: z.string().min(1).describe("Column or measure name"),
  kind: z
    .enum(["column", "measure"])
    .describe("Whether the field is a column or DAX measure"),
  displayName: z.string().optional().describe("Optional display label override"),
});

const VisualPositionSchema = z.object({
  x: z
    .number()
    .describe("X coordinate in canvas pixels (standard page width: 1280)"),
  y: z
    .number()
    .describe("Y coordinate in canvas pixels (standard page height: 720)"),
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
  "hundredPercentStackedColumnChart",
  "hundredPercentStackedBarChart",
  "lineChart",
  "areaChart",
  "stackedAreaChart",
  "lineStackedColumnComboChart",
  "lineClusteredColumnComboChart",
  "ribbonChart",
  "waterfallChart",
  "funnel",
  "scatterChart",
  "pieChart",
  "donutChart",
  "treemap",
  "card",
  "cardVisual",
  "kpi",
  "gauge",
  "tableEx",
  "pivotTable",
  "decompositionTreeVisual",
  "map",
  "filledMap",
  "slicer",
  "textbox",
]);

const ButtonActionTypeSchema = z.enum([
  "PageNavigation",
  "Bookmark",
  "Back",
  "Drillthrough",
  "WebUrl",
]);

const ShapeKindSchema = z.enum([
  "Rectangle",
  "RoundedRectangle",
  "Line",
  "Oval",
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
    version: "0.3.0",
  });

  // ===========================================================================
  // 1. PROJECT MANAGEMENT (2 tools)
  // ===========================================================================

  server.tool(
    "pbip_create_project",
    "Create a new cross-platform Power BI Project (.pbip) with TMDL semantic model and PBIR report structure, ready to open in Power BI Desktop or deploy to Fabric.",
    {
      parentDir: z
        .string()
        .min(1)
        .describe("Parent directory where the project folder will be created"),
      projectName: z
        .string()
        .min(1)
        .describe(
          "Project name (used for folder, .pbip, .Report, and .SemanticModel)"
        ),
      culture: z
        .string()
        .optional()
        .describe("Model culture (default: en-US, e.g. it-IT)"),
      compatibilityLevel: z
        .number()
        .int()
        .optional()
        .describe("Tabular compatibility level (default: 1567)"),
      initialPageName: z
        .string()
        .optional()
        .describe(
          "Display name for the initial report page (default: Overview; pass empty string to skip)"
        ),
    },
    async (args) => {
      const created = await createPbipProject(args);
      return ok({ status: "created", ...created });
    }
  );

  server.tool(
    "pbip_inspect_project",
    "Inspect an existing Power BI Project (.pbip) and summarize its semantic model (tables, columns, hierarchies, calculation groups, measures, M partitions, expressions, query groups, relationships, RLS roles) and PBIR report (pages, drillthrough/tooltips, visuals, groups, bookmarks).",
    {
      projectPath: z
        .string()
        .min(1)
        .describe("Path to the .pbip file or project root folder"),
    },
    async ({ projectPath }) => {
      const ctx = await resolvePbipContext(projectPath);
      const [
        tables,
        measures,
        relationships,
        expressions,
        queryGroups,
        roles,
        pages,
        bookmarks,
      ] = await Promise.all([
        listTables(ctx.semanticModelDefinitionDir),
        listMeasures(ctx.semanticModelDefinitionDir),
        listRelationships(ctx.semanticModelDefinitionDir),
        listExpressions(ctx.semanticModelDefinitionDir),
        listQueryGroups(ctx.semanticModelDefinitionDir),
        listRoles(ctx.semanticModelDefinitionDir),
        listPages(ctx.reportDefinitionDir),
        listBookmarks(ctx.reportDefinitionDir),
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
            isCalculationGroup: t.isCalculationGroup,
            columns: t.columns,
            measures: t.measures,
            hierarchies: t.hierarchies,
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
            queryGroup: e.queryGroup,
            expression: e.expression,
          })),
          queryGroups,
          roles: roles.map((r) => ({
            roleName: r.roleName,
            tablePermissions: r.tablePermissions,
          })),
        },
        report: {
          pageCount: pages.length,
          pages,
          bookmarkCount: bookmarks.length,
          bookmarks,
        },
      });
    }
  );

  // ===========================================================================
  // 2. POWER QUERY (M) (4 tools)
  // ===========================================================================

  server.tool(
    "pq_set_table_query",
    "Create or replace the Power Query M partition script for a table in the TMDL semantic model.",
    {
      projectPath: z
        .string()
        .min(1)
        .describe("Path to the .pbip file or project root folder"),
      tableName: z.string().min(1).describe("Target table name"),
      mExpression: z
        .string()
        .min(1)
        .describe("Power Query M script (e.g. let ... in ...)"),
      partitionName: z
        .string()
        .optional()
        .describe("Optional partition name (default: <tableName>-Partition)"),
      mode: z
        .enum(["import", "directQuery", "dual"])
        .optional()
        .describe("Storage mode (default: import)"),
      queryGroup: z
        .string()
        .optional()
        .describe("Optional Power Query folder / queryGroup"),
    },
    async ({
      projectPath,
      tableName,
      mExpression,
      partitionName,
      mode,
      queryGroup,
    }) => {
      const ctx = await resolvePbipContext(projectPath);
      const res = await upsertTable(ctx.semanticModelDefinitionDir, {
        name: tableName,
        partition: {
          name: partitionName,
          type: "m",
          mode: mode ?? "import",
          source: mExpression,
          queryGroup,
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
      projectPath: z
        .string()
        .min(1)
        .describe("Path to the .pbip file or project root folder"),
      name: z.string().min(1).describe("Expression or parameter name"),
      mExpression: z
        .string()
        .min(1)
        .describe(
          "Power Query M expression or literal parameter value (e.g. '\"https://api.example.com\"' or 'let ... in ...')"
        ),
      isParameter: z
        .boolean()
        .optional()
        .describe(
          "Mark as a Power Query parameter (adds meta [IsParameterQuery=true, ...])"
        ),
      parameterType: z
        .enum(["Text", "Number", "Date", "DateTime", "Logical", "Any"])
        .optional()
        .describe("Parameter type when isParameter is true"),
      queryGroup: z
        .string()
        .optional()
        .describe("Optional Power Query folder / queryGroup"),
      description: z.string().optional().describe("Optional doc comment"),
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
    "pq_upsert_query_group",
    "Create a Power Query folder (queryGroup) in model.tmdl to organize queries and parameters.",
    {
      projectPath: z
        .string()
        .min(1)
        .describe("Path to the .pbip file or project root folder"),
      folder: z
        .string()
        .min(1)
        .describe("Folder path (e.g. 'Staging' or 'Dimensions\\Geo')"),
      description: z.string().optional(),
    },
    async ({ projectPath, folder, description }) => {
      const ctx = await resolvePbipContext(projectPath);
      await upsertQueryGroup(ctx.semanticModelDefinitionDir, {
        folder,
        description,
      });
      return ok({ status: "ok", folder });
    }
  );

  server.tool(
    "pq_get_queries",
    "Read all Power Query M partitions across tables, shared expressions/parameters, and query groups.",
    {
      projectPath: z
        .string()
        .min(1)
        .describe("Path to the .pbip file or project root folder"),
      tableName: z.string().optional().describe("Optional table name filter"),
    },
    async ({ projectPath, tableName }) => {
      const ctx = await resolvePbipContext(projectPath);
      const [tables, expressions, queryGroups] = await Promise.all([
        listTables(ctx.semanticModelDefinitionDir),
        listExpressions(ctx.semanticModelDefinitionDir),
        listQueryGroups(ctx.semanticModelDefinitionDir),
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
              queryGroup: e.queryGroup,
              expression: e.expression,
            })),
        queryGroups: tableName ? [] : queryGroups,
      });
    }
  );

  // ===========================================================================
  // 3. SEMANTIC MODEL (TMDL) (12 tools)
  // ===========================================================================

  server.tool(
    "model_upsert_table",
    "Create or update a semantic model table (.tmdl) with physical or calculated columns (including dataCategory like WebUrl/ImageUrl/City, sortByColumn, displayFolder) and optional M or DAX calculated partition.",
    {
      projectPath: z
        .string()
        .min(1)
        .describe("Path to the .pbip file or project root folder"),
      tableName: z.string().min(1).describe("Table name"),
      description: z.string().optional().describe("Optional table description"),
      isHidden: z.boolean().optional().describe("Hide table in report view"),
      dataCategory: z
        .string()
        .optional()
        .describe("Table data category (e.g. 'Time' for Date tables)"),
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
            sourceColumn: z.string().optional(),
            expression: z
              .string()
              .optional()
              .describe("DAX expression for a calculated column"),
            formatString: z.string().optional(),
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
            sortByColumn: z
              .string()
              .optional()
              .describe("Column name used to sort this column (e.g. MonthNumber)"),
            dataCategory: z
              .string()
              .optional()
              .describe(
                "Semantic category: WebUrl, ImageUrl, Barcode, Country, StateOrProvince, City, PostalCode, Latitude, Longitude"
              ),
            displayFolder: z.string().optional(),
            description: z.string().optional(),
          })
        )
        .optional(),
      partition: z
        .object({
          name: z.string().optional(),
          type: z.enum(["m", "calculated"]),
          mode: z.enum(["import", "directQuery", "dual"]).optional(),
          source: z.string().min(1),
          queryGroup: z.string().optional(),
        })
        .optional(),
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
      projectPath: z
        .string()
        .min(1)
        .describe("Path to the .pbip file or project root folder"),
      tableName: z.string().min(1).describe("Table name to delete"),
    },
    async ({ projectPath, tableName }) => {
      const ctx = await resolvePbipContext(projectPath);
      const deleted = await deleteTable(
        ctx.semanticModelDefinitionDir,
        tableName
      );
      return ok({ deleted, tableName });
    }
  );

  server.tool(
    "model_upsert_relationship",
    "Create or update a relationship between two tables in definition/relationships.tmdl (supports 1:*, *:1, 1:1, *:*, single/both cross-filtering, active/inactive).",
    {
      projectPath: z
        .string()
        .min(1)
        .describe("Path to the .pbip file or project root folder"),
      fromTable: z.string().min(1).describe("Many-side (fact) table name"),
      fromColumn: z.string().min(1).describe("Many-side column name"),
      toTable: z.string().min(1).describe("One-side (dimension) table name"),
      toColumn: z.string().min(1).describe("One-side column name"),
      crossFilteringBehavior: z
        .enum(["oneDirection", "bothDirections"])
        .optional()
        .describe("Cross-filter direction (default: oneDirection)"),
      isActive: z
        .boolean()
        .optional()
        .describe("Whether relationship is active (default: true)"),
      fromCardinality: z.enum(["many", "one"]).optional(),
      toCardinality: z.enum(["one", "many"]).optional(),
    },
    async ({ projectPath, ...input }) => {
      const ctx = await resolvePbipContext(projectPath);
      const res = await upsertRelationship(
        ctx.semanticModelDefinitionDir,
        input
      );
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
      projectPath: z
        .string()
        .min(1)
        .describe("Path to the .pbip file or project root folder"),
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

  server.tool(
    "model_list_relationships",
    "List all semantic model relationships defined in relationships.tmdl.",
    {
      projectPath: z
        .string()
        .min(1)
        .describe("Path to the .pbip file or project root folder"),
    },
    async ({ projectPath }) => {
      const ctx = await resolvePbipContext(projectPath);
      const rels = await listRelationships(ctx.semanticModelDefinitionDir);
      return ok({
        count: rels.length,
        relationships: rels.map((r) => ({
          id: r.id,
          fromColumn: r.fromColumn,
          toColumn: r.toColumn,
          crossFilteringBehavior: r.crossFilteringBehavior ?? "oneDirection",
          isActive: r.isActive,
        })),
      });
    }
  );

  server.tool(
    "model_upsert_hierarchy",
    "Create or update a drill-down hierarchy inside a table .tmdl (e.g. Year -> Quarter -> Month -> Day).",
    {
      projectPath: z
        .string()
        .min(1)
        .describe("Path to the .pbip file or project root folder"),
      tableName: z.string().min(1).describe("Host table name"),
      hierarchyName: z.string().min(1).describe("Hierarchy name"),
      levels: z
        .array(
          z.object({
            name: z.string().optional().describe("Level display name (defaults to column)"),
            column: z.string().min(1).describe("Column name in the table"),
          })
        )
        .min(1)
        .describe("Ordered hierarchy levels from top to bottom"),
      displayFolder: z.string().optional(),
      isHidden: z.boolean().optional(),
      description: z.string().optional(),
    },
    async ({ projectPath, ...input }) => {
      const ctx = await resolvePbipContext(projectPath);
      const res = await upsertHierarchy(ctx.semanticModelDefinitionDir, input);
      return ok({
        status: res.created ? "created" : "updated",
        ...res,
      });
    }
  );

  server.tool(
    "model_delete_hierarchy",
    "Delete a hierarchy from a table .tmdl file.",
    {
      projectPath: z
        .string()
        .min(1)
        .describe("Path to the .pbip file or project root folder"),
      tableName: z.string().min(1),
      hierarchyName: z.string().min(1),
    },
    async ({ projectPath, tableName, hierarchyName }) => {
      const ctx = await resolvePbipContext(projectPath);
      const deleted = await deleteHierarchy(
        ctx.semanticModelDefinitionDir,
        tableName,
        hierarchyName
      );
      return ok({ deleted, tableName, hierarchyName });
    }
  );

  server.tool(
    "model_upsert_calculation_group",
    "Create or update a Calculation Group table (e.g. Time Intelligence: Current, YTD, YoY %) with calculationItem expressions and dynamic formatStringDefinition.",
    {
      projectPath: z
        .string()
        .min(1)
        .describe("Path to the .pbip file or project root folder"),
      tableName: z
        .string()
        .min(1)
        .describe("Calculation group table name (e.g. 'Time Intelligence')"),
      columnName: z
        .string()
        .optional()
        .describe("Visible calculation column name (defaults to tableName)"),
      precedence: z.number().int().optional().describe("Calculation precedence"),
      description: z.string().optional(),
      items: z
        .array(
          z.object({
            name: z.string().min(1).describe("Item label (e.g. YTD, YoY %)"),
            expression: z
              .string()
              .min(1)
              .describe("DAX expression using SELECTEDMEASURE()"),
            formatStringDefinition: z
              .string()
              .optional()
              .describe("Optional DAX expression returning a format string (e.g. '\"0.0%\"')"),
            ordinal: z.number().int().optional(),
          })
        )
        .min(1),
    },
    async ({ projectPath, ...input }) => {
      const ctx = await resolvePbipContext(projectPath);
      const res = await upsertCalculationGroup(
        ctx.semanticModelDefinitionDir,
        input
      );
      return ok({ status: "upserted", tableName: input.tableName, ...res });
    }
  );

  server.tool(
    "model_upsert_role",
    "Create or update a Row-Level Security (RLS) / Object-Level Security (OLS) role in definition/roles/<Role>.tmdl and register it in model.tmdl.",
    {
      projectPath: z
        .string()
        .min(1)
        .describe("Path to the .pbip file or project root folder"),
      roleName: z.string().min(1).describe("Security role name"),
      modelPermission: z.enum(["read", "none"]).optional(),
      description: z.string().optional(),
      tablePermissions: z
        .array(
          z.object({
            tableName: z.string().min(1),
            filterExpression: z
              .string()
              .optional()
              .describe("RLS DAX filter (e.g. '[Region] = \"EMEA\"' or '[Email] = USERPRINCIPALNAME()')"),
            hiddenColumns: z
              .array(z.string())
              .optional()
              .describe("Columns restricted via OLS (metadataPermission: none)"),
          })
        )
        .min(1),
      members: z
        .array(
          z.object({
            memberName: z.string().min(1).describe("UPN email or Entra group"),
            memberType: z.enum(["user", "group"]).optional(),
          })
        )
        .optional(),
    },
    async ({ projectPath, ...input }) => {
      const ctx = await resolvePbipContext(projectPath);
      const res = await upsertRole(ctx.semanticModelDefinitionDir, input);
      return ok({
        status: res.created ? "created" : "updated",
        roleName: input.roleName,
        filePath: res.filePath,
      });
    }
  );

  server.tool(
    "model_delete_role",
    "Delete an RLS/OLS security role .tmdl file and remove its ref from model.tmdl.",
    {
      projectPath: z
        .string()
        .min(1)
        .describe("Path to the .pbip file or project root folder"),
      roleName: z.string().min(1),
    },
    async ({ projectPath, roleName }) => {
      const ctx = await resolvePbipContext(projectPath);
      const deleted = await deleteRole(
        ctx.semanticModelDefinitionDir,
        roleName
      );
      return ok({ deleted, roleName });
    }
  );

  server.tool(
    "model_create_what_if_parameter",
    "Create a numeric range What-If Parameter table (GENERATESERIES) plus its companion SELECTEDVALUE() DAX measure.",
    {
      projectPath: z
        .string()
        .min(1)
        .describe("Path to the .pbip file or project root folder"),
      parameterName: z
        .string()
        .min(1)
        .describe("Parameter table/column name (e.g. 'Discount %')"),
      dataType: z.enum(["int64", "double", "decimal"]),
      min: z.number(),
      max: z.number(),
      increment: z.number().positive(),
      defaultValue: z.number().optional(),
      formatString: z.string().optional(),
    },
    async ({ projectPath, ...input }) => {
      const ctx = await resolvePbipContext(projectPath);
      const res = await createWhatIfParameter(
        ctx.semanticModelDefinitionDir,
        input
      );
      return ok({ status: "created", ...res });
    }
  );

  server.tool(
    "model_create_field_parameter",
    "Create a dynamic Field Parameter table using NAMEOF() and ParameterMetadata so users can dynamically switch measures or dimensions in visuals via a slicer.",
    {
      projectPath: z
        .string()
        .min(1)
        .describe("Path to the .pbip file or project root folder"),
      parameterName: z
        .string()
        .min(1)
        .describe("Field parameter table name (e.g. 'Metric Selector')"),
      items: z
        .array(
          z.object({
            label: z.string().min(1).describe("Display label in slicer"),
            table: z.string().min(1).describe("Target table name"),
            field: z.string().min(1).describe("Target measure or column name"),
          })
        )
        .min(1),
    },
    async ({ projectPath, ...input }) => {
      const ctx = await resolvePbipContext(projectPath);
      const res = await createFieldParameter(
        ctx.semanticModelDefinitionDir,
        input
      );
      return ok({ status: "created", parameterName: input.parameterName, ...res });
    }
  );

  // ===========================================================================
  // 4. DAX EDITOR (3 tools)
  // ===========================================================================

  server.tool(
    "dax_upsert_measure",
    "Create or update a DAX measure inside a table's .tmdl file (supports static formatString OR dynamic formatStringDefinition, displayFolder, description, and preserves lineageTag).",
    {
      projectPath: z
        .string()
        .min(1)
        .describe("Path to the .pbip file or project root folder"),
      tableName: z
        .string()
        .min(1)
        .describe("Host table name (e.g. Sales or _Measures)"),
      measureName: z.string().min(1).describe("DAX measure name"),
      expression: z
        .string()
        .min(1)
        .describe("DAX formula (single-line or multi-line)"),
      formatString: z
        .string()
        .optional()
        .describe("Static format string (e.g. €#,0.00, 0.0%, #,0)"),
      formatStringDefinition: z
        .string()
        .optional()
        .describe("Dynamic DAX format string expression (overrides formatString)"),
      displayFolder: z
        .string()
        .optional()
        .describe("Display folder path (e.g. KPIs\\Revenue)"),
      description: z
        .string()
        .optional()
        .describe("Measure description (written as TMDL /// doc comments)"),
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
      projectPath: z
        .string()
        .min(1)
        .describe("Path to the .pbip file or project root folder"),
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
    "List all DAX measures (with expressions, static/dynamic format strings, folders, descriptions) across the model or for a single table.",
    {
      projectPath: z
        .string()
        .min(1)
        .describe("Path to the .pbip file or project root folder"),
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

  // ===========================================================================
  // 5. PBIR PAGES, DRILLTHROUGH, TOOLTIPS & INTERACTIONS (5 tools)
  // ===========================================================================

  server.tool(
    "report_create_page",
    "Create a new PBIR report page (page.json) with custom dimensions, visibility, and background color.",
    {
      projectPath: z
        .string()
        .min(1)
        .describe("Path to the .pbip file or project root folder"),
      displayName: z.string().min(1).describe("Visible tab title of the page"),
      width: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("Canvas width in px (default: 1280)"),
      height: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("Canvas height in px (default: 720)"),
      displayOption: z
        .enum(["FitToPage", "FitToWidth", "ActualSize"])
        .optional(),
      visibility: z
        .enum(["AlwaysVisible", "HiddenInViewMode"])
        .optional()
        .describe("Hide page tab from viewers when set to HiddenInViewMode"),
      backgroundColor: z
        .string()
        .optional()
        .describe("Optional hex background color (e.g. '#F8FAFC')"),
      setActive: z
        .boolean()
        .optional()
        .describe("Set as the active default page"),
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
      projectPath: z
        .string()
        .min(1)
        .describe("Path to the .pbip file or project root folder"),
      pageId: z.string().min(1).describe("Internal page ID"),
    },
    async ({ projectPath, pageId }) => {
      const ctx = await resolvePbipContext(projectPath);
      const deleted = await deletePage(ctx.reportDefinitionDir, pageId);
      return ok({ deleted, pageId });
    }
  );

  server.tool(
    "report_configure_drillthrough",
    "Configure a page as a Drillthrough destination (sets pageBinding Drillthrough parameters, Passthrough filters, HiddenInViewMode, and adds an automatic Back button).",
    {
      projectPath: z
        .string()
        .min(1)
        .describe("Path to the .pbip file or project root folder"),
      pageId: z.string().min(1).describe("Target page ID"),
      fields: z
        .array(FieldBindingSchema)
        .min(1)
        .describe("Columns or measures that trigger drillthrough to this page"),
      crossReport: z
        .boolean()
        .optional()
        .describe("Allow cross-report drillthrough"),
      hideInViewMode: z
        .boolean()
        .optional()
        .describe("Hide drillthrough tab in view mode (default: true)"),
      addBackButton: z
        .boolean()
        .optional()
        .describe("Automatically insert a Back action button (default: true)"),
      backButtonLabel: z.string().optional().describe("Label for Back button"),
    },
    async ({ projectPath, ...input }) => {
      const ctx = await resolvePbipContext(projectPath);
      const res = await configureDrillthroughPage(
        ctx.reportDefinitionDir,
        input
      );
      return ok({ status: "configured_drillthrough", ...res });
    }
  );

  server.tool(
    "report_create_tooltip_page",
    "Create a custom Report Tooltip page (compact 320x240 canvas, HiddenInViewMode, Tooltip pageBinding) that can be attached to visuals via tooltipPageId.",
    {
      projectPath: z
        .string()
        .min(1)
        .describe("Path to the .pbip file or project root folder"),
      displayName: z.string().min(1).describe("Tooltip page name"),
      width: z.number().int().positive().optional().describe("Default: 320"),
      height: z.number().int().positive().optional().describe("Default: 240"),
      fields: z
        .array(FieldBindingSchema)
        .optional()
        .describe("Optional tooltip binding fields"),
      backgroundColor: z.string().optional(),
    },
    async ({ projectPath, ...input }) => {
      const ctx = await resolvePbipContext(projectPath);
      const res = await createTooltipPage(ctx.reportDefinitionDir, input);
      return ok({ status: "created_tooltip_page", ...res });
    }
  );

  server.tool(
    "report_set_visual_interactions",
    "Configure cross-filtering / cross-highlighting / NoFilter rules between visuals on a page (visualInteractions in page.json).",
    {
      projectPath: z
        .string()
        .min(1)
        .describe("Path to the .pbip file or project root folder"),
      pageId: z.string().min(1),
      interactions: z
        .array(
          z.object({
            sourceVisualId: z.string().min(1),
            targetVisualId: z.string().min(1),
            type: z.enum([
              "Default",
              "DataFilter",
              "HighlightFilter",
              "NoFilter",
            ]),
          })
        )
        .min(1),
    },
    async ({ projectPath, pageId, interactions }) => {
      const ctx = await resolvePbipContext(projectPath);
      const res = await setVisualInteractions(
        ctx.reportDefinitionDir,
        pageId,
        interactions
      );
      return ok({ status: "updated_interactions", ...res });
    }
  );

  // ===========================================================================
  // 6. PBIR VISUALS, NAVBAR, LOGOS, BUTTONS, FILTERS & BOOKMARKS (12 tools)
  // ===========================================================================

  server.tool(
    "report_add_visual",
    "Add any of 29 Power BI visuals to a page (charts, combo, waterfall, funnel, scatter, treemap, KPI, gauge, cards, tables, matrices, decomposition tree, maps, slicers, textboxes) with optional custom tooltipPageId and group binding.",
    {
      projectPath: z
        .string()
        .min(1)
        .describe("Path to the .pbip file or project root folder"),
      pageId: z.string().min(1).describe("Target page ID"),
      visualType: SupportedVisualTypeSchema.describe("Power BI visual type"),
      position: VisualPositionSchema.describe("Canvas position and dimensions"),
      title: z.string().optional().describe("Visual title shown in the header"),
      parentGroupName: z
        .string()
        .optional()
        .describe("Optional parent visualGroup ID"),
      isHidden: z.boolean().optional().describe("Start hidden (for bookmarks)"),
      tooltipPageId: z
        .string()
        .optional()
        .describe("Page ID of a custom Report Tooltip page"),
      category: z
        .array(FieldBindingSchema)
        .optional()
        .describe(
          "Category / X-axis / Group / TrendLine / ExplainBy / Location fields"
        ),
      values: z
        .array(FieldBindingSchema)
        .optional()
        .describe("Primary Measure / Value / Y-axis / Table / Slicer fields"),
      secondaryValues: z
        .array(FieldBindingSchema)
        .optional()
        .describe(
          "LineY (combo chart), Y (scatter), Goal (KPI), or TargetValue (gauge)"
        ),
      series: z
        .array(FieldBindingSchema)
        .optional()
        .describe("Legend / Series / Breakdown / Details split field"),
      rows: z
        .array(FieldBindingSchema)
        .optional()
        .describe("Row fields (for pivotTable / matrix)"),
      columns: z
        .array(FieldBindingSchema)
        .optional()
        .describe("Column fields (for pivotTable / matrix)"),
      sortBy: z
        .object({
          binding: FieldBindingSchema,
          direction: z.enum(["Ascending", "Descending"]),
        })
        .optional(),
      text: z
        .string()
        .optional()
        .describe("Text content (when visualType is 'textbox')"),
      fontSizePt: z.number().positive().optional(),
    },
    async ({ projectPath, ...input }) => {
      const ctx = await resolvePbipContext(projectPath);
      const res = await addVisual(ctx.reportDefinitionDir, input);
      return ok({ status: "created", ...res });
    }
  );

  server.tool(
    "report_update_visual",
    "Update position, size, title, tooltipPageId, visibility, text, or data bindings of an existing PBIR visual.",
    {
      projectPath: z
        .string()
        .min(1)
        .describe("Path to the .pbip file or project root folder"),
      pageId: z.string().min(1),
      visualId: z.string().min(1),
      position: VisualPositionSchema.partial().optional(),
      title: z.string().optional(),
      parentGroupName: z.string().optional(),
      isHidden: z.boolean().optional(),
      tooltipPageId: z.string().optional(),
      category: z.array(FieldBindingSchema).optional(),
      values: z.array(FieldBindingSchema).optional(),
      secondaryValues: z.array(FieldBindingSchema).optional(),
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
    "Remove a visual or visualGroup from a PBIR report page.",
    {
      projectPath: z
        .string()
        .min(1)
        .describe("Path to the .pbip file or project root folder"),
      pageId: z.string().min(1),
      visualId: z.string().min(1),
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
    "report_group_visuals",
    "Group multiple visuals on a page into a single PBIR visualGroup container (ideal for headers, navbars, KPI cards).",
    {
      projectPath: z
        .string()
        .min(1)
        .describe("Path to the .pbip file or project root folder"),
      pageId: z.string().min(1),
      displayName: z.string().min(1).describe("Group name in Selection pane"),
      visualIds: z.array(z.string().min(1)).min(1),
      groupMode: z.enum(["ScaleMode", "ScrollMode"]).optional(),
    },
    async ({ projectPath, ...input }) => {
      const ctx = await resolvePbipContext(projectPath);
      const res = await groupVisuals(ctx.reportDefinitionDir, input);
      return ok({ status: "grouped", ...res });
    }
  );

  server.tool(
    "report_add_image",
    "Embed a logo or image (from a local PNG/JPG/SVG file, inline SVG markup, or base64 data) into RegisteredResources, register it in report.json, and place an image visual on a page (with optional click navigation action).",
    {
      projectPath: z
        .string()
        .min(1)
        .describe("Path to the .pbip file or project root folder"),
      pageId: z.string().min(1),
      position: VisualPositionSchema,
      sourceFilePath: z
        .string()
        .optional()
        .describe("Local path to PNG/JPG/SVG/GIF file to copy into report"),
      svgText: z
        .string()
        .optional()
        .describe("Raw <svg>...</svg> markup (great for crisp vector logos)"),
      base64Data: z
        .string()
        .optional()
        .describe("Base64-encoded image bytes"),
      fileName: z
        .string()
        .optional()
        .describe("Target filename inside RegisteredResources (e.g. company-logo.svg)"),
      scaling: z.enum(["Normal", "Fit", "Fill"]).optional(),
      parentGroupName: z.string().optional(),
      action: z
        .object({
          actionType: ButtonActionTypeSchema,
          targetPageId: z.string().optional(),
          targetBookmarkId: z.string().optional(),
          webUrl: z.string().optional(),
          tooltipText: z.string().optional(),
        })
        .optional()
        .describe("Optional click action on the image (e.g. jump to Home page)"),
    },
    async ({ projectPath, ...input }) => {
      const ctx = await resolvePbipContext(projectPath);
      const res = await addImageVisual(ctx.reportDir, input);
      return ok({ status: "created_image", ...res });
    }
  );

  server.tool(
    "report_add_button",
    "Add an interactive Action Button (PageNavigation, Bookmark, Back, Drillthrough, or WebUrl) to a page.",
    {
      projectPath: z
        .string()
        .min(1)
        .describe("Path to the .pbip file or project root folder"),
      pageId: z.string().min(1),
      position: VisualPositionSchema,
      text: z.string().describe("Button label"),
      actionType: ButtonActionTypeSchema,
      targetPageId: z
        .string()
        .optional()
        .describe("Destination pageId (for PageNavigation or Drillthrough)"),
      targetBookmarkId: z
        .string()
        .optional()
        .describe("Destination bookmarkId (for Bookmark)"),
      webUrl: z.string().optional().describe("External URL (for WebUrl)"),
      tooltipText: z.string().optional(),
      shapeType: ShapeKindSchema.optional(),
      fillColor: z.string().optional().describe("Hex fill color (e.g. '#2563EB')"),
      fontColor: z.string().optional().describe("Hex text color (e.g. '#FFFFFF')"),
      parentGroupName: z.string().optional(),
    },
    async ({ projectPath, ...input }) => {
      const ctx = await resolvePbipContext(projectPath);
      const res = await addActionButton(ctx.reportDefinitionDir, input);
      return ok({ status: "created_button", ...res });
    }
  );

  server.tool(
    "report_add_shape",
    "Add a geometric shape / background container / divider (Rectangle, RoundedRectangle, Line, Oval) to a page.",
    {
      projectPath: z
        .string()
        .min(1)
        .describe("Path to the .pbip file or project root folder"),
      pageId: z.string().min(1),
      position: VisualPositionSchema,
      shapeType: ShapeKindSchema.optional(),
      fillColor: z.string().optional(),
      borderColor: z.string().optional(),
      parentGroupName: z.string().optional(),
    },
    async ({ projectPath, ...input }) => {
      const ctx = await resolvePbipContext(projectPath);
      const res = await addShapeVisual(ctx.reportDefinitionDir, input);
      return ok({ status: "created_shape", ...res });
    }
  );

  server.tool(
    "report_add_navbar",
    "Build a complete Navigation Bar (top header or left sidebar) across all visible pages (or selected pages) with background banner, optional company logo, and either Power BI's automatic Page/Bookmark Navigator or active-highlighted page buttons, neatly bundled in a visualGroup.",
    {
      projectPath: z
        .string()
        .min(1)
        .describe("Path to the .pbip file or project root folder"),
      targetPageIds: z
        .array(z.string())
        .optional()
        .describe("Pages to add the navbar to (defaults to all visible standard pages)"),
      layout: z
        .enum(["top", "left"])
        .optional()
        .describe("Horizontal top bar or vertical left sidebar (default: top)"),
      sizePx: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("Height for top bar (default: 56) or width for left sidebar (default: 200)"),
      mode: z
        .enum(["pageNavigator", "buttons", "bookmarkNavigator"])
        .optional()
        .describe(
          "'pageNavigator' (auto-syncs pages), 'buttons' (individual buttons with active-page highlight), or 'bookmarkNavigator'"
        ),
      backgroundColor: z.string().optional().describe("Default: '#0F172A'"),
      buttonFillColor: z.string().optional().describe("Default: '#1E293B'"),
      activeFillColor: z.string().optional().describe("Default: '#2563EB'"),
      textColor: z.string().optional().describe("Default: '#FFFFFF'"),
      logo: z
        .object({
          sourceFilePath: z.string().optional(),
          svgText: z.string().optional(),
          base64Data: z.string().optional(),
          fileName: z.string().optional(),
        })
        .optional()
        .describe("Optional logo embedded in the navbar (clicking navigates to first page)"),
      groupDisplayName: z.string().optional(),
    },
    async ({ projectPath, ...input }) => {
      const ctx = await resolvePbipContext(projectPath);
      const res = await addNavbar(ctx.reportDir, input);
      return ok({ status: "created_navbar", ...res });
    }
  );

  server.tool(
    "report_set_filters",
    "Configure Filter Pane filters at Report level (report.json), Page level (page.json), or Visual level (visual.json) using PBIR Version 2 semantic query filters.",
    {
      projectPath: z
        .string()
        .min(1)
        .describe("Path to the .pbip file or project root folder"),
      scope: z.enum(["report", "page", "visual"]),
      pageId: z
        .string()
        .optional()
        .describe("Required when scope is 'page' or 'visual'"),
      visualId: z
        .string()
        .optional()
        .describe("Required when scope is 'visual'"),
      replaceExisting: z
        .boolean()
        .optional()
        .describe("Replace existing filters instead of appending"),
      filters: z
        .array(
          z.object({
            name: z.string().optional(),
            field: FieldBindingSchema,
            values: z
              .array(z.union([z.string(), z.number(), z.boolean()]))
              .min(1)
              .describe("Included filter values"),
            isHiddenInViewMode: z.boolean().optional(),
            isLockedInViewMode: z.boolean().optional(),
          })
        )
        .min(1),
    },
    async ({ projectPath, ...input }) => {
      const ctx = await resolvePbipContext(projectPath);
      const res = await setFilters(ctx.reportDir, input);
      return ok({ status: "filters_updated", ...res });
    }
  );

  server.tool(
    "report_upsert_bookmark",
    "Create or update a PBIR Bookmark (<id>.bookmark.json + bookmarks.json) to switch pages or toggle visual visibility (e.g. popup filter panels, chart/table view switchers).",
    {
      projectPath: z
        .string()
        .min(1)
        .describe("Path to the .pbip file or project root folder"),
      bookmarkId: z.string().optional(),
      displayName: z.string().min(1).describe("Bookmark name"),
      activePageId: z.string().min(1).describe("Target page ID"),
      hiddenVisualIds: z
        .array(z.string())
        .optional()
        .describe("Visual IDs to hide when this bookmark is activated"),
      visibleVisualIds: z
        .array(z.string())
        .optional()
        .describe("Visual IDs to ensure visible when this bookmark is activated"),
      targetVisualNames: z
        .array(z.string())
        .optional()
        .describe("Restrict bookmark effect only to these visuals (Selected visuals mode)"),
      suppressData: z
        .boolean()
        .optional()
        .describe("Set true for pure UI/visibility bookmarks so user slicer selections aren't reset"),
      suppressDisplay: z.boolean().optional(),
      suppressActiveSection: z.boolean().optional(),
    },
    async ({ projectPath, ...input }) => {
      const ctx = await resolvePbipContext(projectPath);
      const res = await upsertBookmark(ctx.reportDefinitionDir, input);
      return ok({ status: "upserted_bookmark", ...res });
    }
  );

  server.tool(
    "report_delete_bookmark",
    "Delete a bookmark from definition/bookmarks/.",
    {
      projectPath: z
        .string()
        .min(1)
        .describe("Path to the .pbip file or project root folder"),
      bookmarkId: z.string().min(1),
    },
    async ({ projectPath, bookmarkId }) => {
      const ctx = await resolvePbipContext(projectPath);
      const deleted = await deleteBookmark(ctx.reportDefinitionDir, bookmarkId);
      return ok({ deleted, bookmarkId });
    }
  );

  server.tool(
    "report_set_theme",
    "Apply a custom Power BI JSON theme to the report and register it in definition/report.json.",
    {
      projectPath: z
        .string()
        .min(1)
        .describe("Path to the .pbip file or project root folder"),
      themeName: z.string().min(1).describe("Theme name (e.g. CorporateBlue)"),
      theme: z
        .record(z.unknown())
        .describe(
          "Power BI theme JSON object (e.g. { dataColors: [...], background: '#FFFFFF', foreground: '#222222' })"
        ),
    },
    async ({ projectPath, themeName, theme }) => {
      const ctx = await resolvePbipContext(projectPath);
      const res = await applyCustomTheme(ctx.reportDir, themeName, theme);
      return ok({ status: "applied", themeName, ...res });
    }
  );

  // ===========================================================================
  // 7. VISUAL SELF-CHECK: PREVIEW RENDERER & LAYOUT AUDITOR (2 tools)
  // ===========================================================================

  server.tool(
    "report_audit_layout",
    "Run a deterministic geometric & semantic audit on a PBIR report (or single page): detects out-of-bounds visuals, unintended visual overlaps/collisions, low WCAG color contrast, near-miss alignments, broken navigation/tooltip targets, and missing TMDL table/column/measure references.",
    {
      projectPath: z
        .string()
        .min(1)
        .describe("Path to the .pbip file or project root folder"),
      pageId: z
        .string()
        .optional()
        .describe("Optional pageId to audit (defaults to auditing all pages)"),
    },
    async ({ projectPath, pageId }) => {
      const ctx = await resolvePbipContext(projectPath);
      const report = await auditReportLayout(ctx, { pageId });
      return ok(report);
    }
  );

  server.tool(
    "report_render_preview",
    "Render a high-fidelity visual preview of a PBIR report page (or all pages) without Power BI Desktop: generates SVG + PNG mockups (with real theme colors, embedded logos, navbars, charts, coordinate rulers, visual bounding badges, and red dashed borders on layout errors), saves an interactive multi-page HTML viewer (.preview/index.html), and returns PNG ImageContent directly so multimodal AI models can visually inspect their layout.",
    {
      projectPath: z
        .string()
        .min(1)
        .describe("Path to the .pbip file or project root folder"),
      pageId: z
        .string()
        .optional()
        .describe("Specific pageId to render (defaults to rendering all pages)"),
      showRuler: z
        .boolean()
        .optional()
        .describe("Draw 100px X/Y pixel rulers around the canvas (default: true)"),
      annotateVisuals: z
        .boolean()
        .optional()
        .describe("Show visual ID and (x,y w×h) coordinate badges (default: true)"),
      highlightIssues: z
        .boolean()
        .optional()
        .describe("Outline overlapping/out-of-bounds visuals in red (default: true)"),
      returnImageContent: z
        .boolean()
        .optional()
        .describe("Include PNG ImageContent blocks in MCP response for AI vision inspection (default: true)"),
      outputDir: z
        .string()
        .optional()
        .describe("Optional output directory for PNG/SVG/HTML files (default: <projectDir>/.preview)"),
    },
    async ({ projectPath, returnImageContent, ...opts }) => {
      const ctx = await resolvePbipContext(projectPath);
      const rendered = await renderReportPreview(ctx, opts);

      const summary = {
        outputDir: rendered.outputDir,
        htmlGalleryPath: rendered.htmlGalleryPath,
        auditSummary: rendered.auditSummary,
        pages: rendered.renderedPages.map((p) => ({
          pageId: p.pageId,
          displayName: p.displayName,
          pngPath: p.pngPath,
          svgPath: p.svgPath,
          dimensions: `${p.width}x${p.height}`,
        })),
      };

      const content: Array<
        | { type: "text"; text: string }
        | { type: "image"; data: string; mimeType: string }
      > = [{ type: "text", text: JSON.stringify(summary, null, 2) }];

      if (returnImageContent !== false) {
        for (const p of rendered.renderedPages) {
          content.push({
            type: "image",
            data: p.pngBase64,
            mimeType: "image/png",
          });
        }
      }

      return { content };
    }
  );

  return server;
}

async function main() {
  const server = createPowerBiPbipServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("powerbi-pbip-mcp v0.3.0 running on stdio");
}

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

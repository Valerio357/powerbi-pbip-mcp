import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createPowerBiPbipServer } from "../src/index.js";

function parseToolJson(result: unknown): Record<string, unknown> {
  const r = result as { content: Array<{ type: string; text: string }> };
  assert.ok(r.content.length > 0, "Expected tool content");
  return JSON.parse(r.content[0].text) as Record<string, unknown>;
}

test("full suite v0.2.0: 38 tools — TMDL (hierarchies, calc groups, RLS, parameters, dynamic DAX) + PBIR (navbar, SVG logo, buttons, drillthrough, tooltips, filters, bookmarks, interactions)", async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "pbip-mcp-v2-"));

  const server = createPowerBiPbipServer();
  const client = new Client({ name: "test-client", version: "0.2.0" });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();

  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);

  try {
    // 1. Verify all 38 tools are registered
    const listed = await client.listTools();
    assert.equal(listed.tools.length, 38);

    // 2. Create PBIP project + second visible page
    const created = parseToolJson(
      await client.callTool({
        name: "pbip_create_project",
        arguments: {
          parentDir: tmpRoot,
          projectName: "EnterpriseBI",
          culture: "it-IT",
          initialPageName: "Executive Summary",
        },
      })
    );
    const projectDir = created.projectDir as string;
    const homePageId = created.initialPageId as string;

    const regionalPage = parseToolJson(
      await client.callTool({
        name: "report_create_page",
        arguments: {
          projectPath: projectDir,
          displayName: "Regional Analysis",
          backgroundColor: "#F8FAFC",
        },
      })
    );
    const regionalPageId = regionalPage.pageId as string;

    // 3. Query group + Power Query parameter
    await client.callTool({
      name: "pq_upsert_query_group",
      arguments: {
        projectPath: projectDir,
        folder: "Parameters",
        description: "Environment parameters",
      },
    });

    await client.callTool({
      name: "pq_upsert_expression",
      arguments: {
        projectPath: projectDir,
        name: "DataFolder",
        mExpression: '"C:\\\\Data\\\\Sales"',
        isParameter: true,
        parameterType: "Text",
        queryGroup: "Parameters",
      },
    });

    // 4. Tables + Hierarchy + Relationship
    await client.callTool({
      name: "model_upsert_table",
      arguments: {
        projectPath: projectDir,
        tableName: "Sales",
        columns: [
          { name: "OrderDate", dataType: "dateTime", formatString: "yyyy-MM-dd" },
          { name: "Region", dataType: "string", dataCategory: "StateOrProvince" },
          { name: "LogoUrl", dataType: "string", dataCategory: "ImageUrl" },
          { name: "Amount", dataType: "decimal", formatString: "€#,0.00", summarizeBy: "sum" },
        ],
        partition: {
          type: "m",
          mode: "import",
          source: `let\n    Source = Csv.Document(File.Contents(DataFolder & "\\sales.csv"))\nin\n    Source`,
        },
      },
    });

    await client.callTool({
      name: "model_upsert_table",
      arguments: {
        projectPath: projectDir,
        tableName: "Calendar",
        dataCategory: "Time",
        columns: [
          { name: "Date", dataType: "dateTime" },
          { name: "Year", dataType: "int64", expression: "YEAR('Calendar'[Date])" },
          { name: "Month", dataType: "string", expression: "FORMAT('Calendar'[Date], \"MMM\")" },
        ],
        partition: {
          type: "calculated",
          source: "CALENDARAUTO()",
        },
      },
    });

    await client.callTool({
      name: "model_upsert_hierarchy",
      arguments: {
        projectPath: projectDir,
        tableName: "Calendar",
        hierarchyName: "Date Hierarchy",
        levels: [{ column: "Year" }, { column: "Month" }, { column: "Date" }],
      },
    });

    await client.callTool({
      name: "model_upsert_relationship",
      arguments: {
        projectPath: projectDir,
        fromTable: "Sales",
        fromColumn: "OrderDate",
        toTable: "Calendar",
        toColumn: "Date",
      },
    });

    // 5. Calculation Group, RLS Role, What-If & Field Parameters
    await client.callTool({
      name: "model_upsert_calculation_group",
      arguments: {
        projectPath: projectDir,
        tableName: "Time Intelligence",
        items: [
          { name: "Current", expression: "SELECTEDMEASURE()" },
          {
            name: "YTD",
            expression: "CALCULATE(SELECTEDMEASURE(), DATESYTD('Calendar'[Date]))",
          },
          {
            name: "YoY %",
            expression:
              "VAR c = SELECTEDMEASURE()\nVAR p = CALCULATE(SELECTEDMEASURE(), SAMEPERIODLASTYEAR('Calendar'[Date]))\nRETURN DIVIDE(c - p, p)",
            formatStringDefinition: '"0.0%;-0.0%;0.0%"',
          },
        ],
      },
    });

    await client.callTool({
      name: "model_upsert_role",
      arguments: {
        projectPath: projectDir,
        roleName: "EMEA_Managers",
        description: "Restricts access to EMEA sales",
        tablePermissions: [
          {
            tableName: "Sales",
            filterExpression: '[Region] = "EMEA"',
          },
        ],
        members: [{ memberName: "emea-leads@contoso.com", memberType: "group" }],
      },
    });

    await client.callTool({
      name: "model_create_what_if_parameter",
      arguments: {
        projectPath: projectDir,
        parameterName: "DiscountPct",
        dataType: "double",
        min: 0,
        max: 0.5,
        increment: 0.05,
        defaultValue: 0.1,
        formatString: "0%",
      },
    });

    // 6. DAX Measure with Dynamic Format String + Field Parameter
    await client.callTool({
      name: "dax_upsert_measure",
      arguments: {
        projectPath: projectDir,
        tableName: "Sales",
        measureName: "Net Revenue",
        expression: "SUM(Sales[Amount]) * (1 - [DiscountPct Value])",
        formatStringDefinition: '"€#,0.00"',
        displayFolder: "KPIs",
      },
    });

    await client.callTool({
      name: "model_create_field_parameter",
      arguments: {
        projectPath: projectDir,
        parameterName: "Metric Selector",
        items: [
          { label: "Net Revenue", table: "Sales", field: "Net Revenue" },
        ],
      },
    });

    // 7. Tooltip Page + Drillthrough Page (with auto Back button)
    const tooltipPage = parseToolJson(
      await client.callTool({
        name: "report_create_tooltip_page",
        arguments: {
          projectPath: projectDir,
          displayName: "Region Tooltip",
          fields: [{ table: "Sales", field: "Region", kind: "column" }],
        },
      })
    );
    const tooltipPageId = tooltipPage.pageId as string;

    const drillPage = parseToolJson(
      await client.callTool({
        name: "report_create_page",
        arguments: {
          projectPath: projectDir,
          displayName: "Region Drillthrough",
        },
      })
    );
    const drillPageId = drillPage.pageId as string;

    const drillCfg = parseToolJson(
      await client.callTool({
        name: "report_configure_drillthrough",
        arguments: {
          projectPath: projectDir,
          pageId: drillPageId,
          fields: [{ table: "Sales", field: "Region", kind: "column" }],
          addBackButton: true,
        },
      })
    );
    assert.ok(drillCfg.backButtonVisualId);

    // 8. Visuals + Custom Tooltip binding + Interactions + Filters + Bookmarks
    const slicer = parseToolJson(
      await client.callTool({
        name: "report_add_visual",
        arguments: {
          projectPath: projectDir,
          pageId: homePageId,
          visualType: "slicer",
          position: { x: 24, y: 76, width: 220, height: 120 },
          values: [{ table: "Sales", field: "Region", kind: "column" }],
        },
      })
    );

    const kpiCard = parseToolJson(
      await client.callTool({
        name: "report_add_visual",
        arguments: {
          projectPath: projectDir,
          pageId: homePageId,
          visualType: "cardVisual",
          position: { x: 264, y: 76, width: 280, height: 120 },
          title: "Net Revenue",
          values: [{ table: "Sales", field: "Net Revenue", kind: "measure" }],
        },
      })
    );

    const mainChart = parseToolJson(
      await client.callTool({
        name: "report_add_visual",
        arguments: {
          projectPath: projectDir,
          pageId: homePageId,
          visualType: "clusteredColumnChart",
          position: { x: 24, y: 216, width: 720, height: 420 },
          title: "Net Revenue by Region",
          tooltipPageId,
          category: [{ table: "Sales", field: "Region", kind: "column" }],
          values: [{ table: "Sales", field: "Net Revenue", kind: "measure" }],
        },
      })
    );

    await client.callTool({
      name: "report_set_visual_interactions",
      arguments: {
        projectPath: projectDir,
        pageId: homePageId,
        interactions: [
          {
            sourceVisualId: mainChart.visualId as string,
            targetVisualId: kpiCard.visualId as string,
            type: "NoFilter",
          },
        ],
      },
    });

    await client.callTool({
      name: "report_set_filters",
      arguments: {
        projectPath: projectDir,
        scope: "page",
        pageId: homePageId,
        filters: [
          {
            field: { table: "Calendar", field: "Year", kind: "column" },
            values: [2025, 2026],
          },
        ],
      },
    });

    const bm = parseToolJson(
      await client.callTool({
        name: "report_upsert_bookmark",
        arguments: {
          projectPath: projectDir,
          displayName: "Hide Slicer View",
          activePageId: homePageId,
          hiddenVisualIds: [slicer.visualId as string],
          suppressData: true,
        },
      })
    );
    assert.ok(bm.bookmarkId);

    // 9. Build Navbar with embedded SVG Logo across visible pages (Executive Summary + Regional Analysis)
    const navbar = parseToolJson(
      await client.callTool({
        name: "report_add_navbar",
        arguments: {
          projectPath: projectDir,
          layout: "top",
          sizePx: 56,
          mode: "buttons",
          logo: {
            fileName: "brand-logo.svg",
            svgText:
              '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 40"><rect width="120" height="40" rx="6" fill="#2563EB"/><text x="16" y="26" fill="#FFF" font-family="Arial" font-size="16">ACME BI</text></svg>',
          },
        },
      })
    );
    const updatedPages = navbar.pagesUpdated as Array<{ pageId: string }>;
    // Only the 2 visible standard pages receive the navbar (not hidden Drillthrough or Tooltip pages!)
    assert.equal(updatedPages.length, 2);

    // 10. Inspect full project & verify counts
    const inspected = parseToolJson(
      await client.callTool({
        name: "pbip_inspect_project",
        arguments: { projectPath: projectDir },
      })
    );

    const sm = inspected.semanticModel as {
      tableCount: number;
      roles: unknown[];
      queryGroups: string[];
    };
    const rep = inspected.report as {
      pageCount: number;
      bookmarkCount: number;
    };

    assert.equal(sm.tableCount, 5); // Sales, Calendar, Time Intelligence, DiscountPct, Metric Selector
    assert.equal(sm.roles.length, 1);
    assert.deepEqual(sm.queryGroups, ["Parameters"]);
    assert.equal(rep.pageCount, 4); // Home, Regional, Tooltip, Drillthrough
    assert.equal(rep.bookmarkCount, 1);

    // Verify RegisteredResources logo exists on disk
    const logoStat = await fs.stat(
      path.join(
        projectDir,
        "EnterpriseBI.Report",
        "StaticResources",
        "RegisteredResources",
        "brand-logo.svg"
      )
    );
    assert.ok(logoStat.size > 50);
  } finally {
    await client.close();
    await server.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

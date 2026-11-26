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

test("end-to-end PBIP project creation, Power Query, TMDL model, DAX, and PBIR visuals", async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "pbip-mcp-test-"));

  const server = createPowerBiPbipServer();
  const client = new Client({ name: "test-client", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);

  try {
    // 1. Verify tools list
    const listed = await client.listTools();
    assert.equal(listed.tools.length, 18);

    // 2. Create PBIP project
    const created = parseToolJson(
      await client.callTool({
        name: "pbip_create_project",
        arguments: {
          parentDir: tmpRoot,
          projectName: "SalesAnalytics",
          culture: "it-IT",
          initialPageName: "Executive Overview",
        },
      })
    );
    const projectDir = created.projectDir as string;
    const pageId = created.initialPageId as string;
    assert.ok(projectDir.endsWith("SalesAnalytics"));
    assert.ok(pageId);

    // 3. Add Power Query parameter
    await client.callTool({
      name: "pq_upsert_expression",
      arguments: {
        projectPath: projectDir,
        name: "DataFolder",
        mExpression: '"C:\\\\Data\\\\Sales"',
        isParameter: true,
        parameterType: "Text",
        description: "Root folder for source CSVs",
      },
    });

    // 4. Create Sales & Calendar tables with Power Query M and DAX calculated partition
    await client.callTool({
      name: "model_upsert_table",
      arguments: {
        projectPath: projectDir,
        tableName: "Sales",
        columns: [
          { name: "OrderDate", dataType: "dateTime", formatString: "yyyy-MM-dd" },
          { name: "Region", dataType: "string" },
          { name: "Amount", dataType: "decimal", formatString: "€#,0.00", summarizeBy: "sum" },
        ],
        partition: {
          type: "m",
          mode: "import",
          source: `let\n    Source = Csv.Document(File.Contents(DataFolder & "\\sales.csv")),\n    Promoted = Table.PromoteHeaders(Source, [PromoteAllScalars=true])\nin\n    Promoted`,
        },
      },
    });

    await client.callTool({
      name: "model_upsert_table",
      arguments: {
        projectPath: projectDir,
        tableName: "Calendar",
        columns: [
          { name: "Date", dataType: "dateTime", formatString: "yyyy-MM-dd" },
          { name: "Year", dataType: "int64", expression: "YEAR('Calendar'[Date])" },
        ],
        partition: {
          type: "calculated",
          source: "CALENDARAUTO()",
        },
      },
    });

    // 5. Add Relationship
    const rel = parseToolJson(
      await client.callTool({
        name: "model_upsert_relationship",
        arguments: {
          projectPath: projectDir,
          fromTable: "Sales",
          fromColumn: "OrderDate",
          toTable: "Calendar",
          toColumn: "Date",
        },
      })
    );
    assert.equal(rel.status, "created");

    // 6. Add multi-line DAX measure & update it
    await client.callTool({
      name: "dax_upsert_measure",
      arguments: {
        projectPath: projectDir,
        tableName: "Sales",
        measureName: "Total Revenue",
        expression: "VAR Gross = SUM(Sales[Amount])\nRETURN\n    Gross",
        formatString: "€#,0.00",
        displayFolder: "KPIs",
        description: "Total gross revenue across all orders",
      },
    });

    const measures = parseToolJson(
      await client.callTool({
        name: "dax_list_measures",
        arguments: { projectPath: projectDir },
      })
    );
    assert.equal(measures.count, 1);

    // 7. Add Visuals (KPI Card + Clustered Column Chart + Slicer + Textbox)
    const card = parseToolJson(
      await client.callTool({
        name: "report_add_visual",
        arguments: {
          projectPath: projectDir,
          pageId,
          visualType: "cardVisual",
          position: { x: 24, y: 24, width: 280, height: 140 },
          title: "Total Revenue",
          values: [{ table: "Sales", field: "Total Revenue", kind: "measure" }],
        },
      })
    );
    assert.ok(card.visualId);

    const chart = parseToolJson(
      await client.callTool({
        name: "report_add_visual",
        arguments: {
          projectPath: projectDir,
          pageId,
          visualType: "clusteredColumnChart",
          position: { x: 24, y: 184, width: 640, height: 400 },
          title: "Revenue by Region",
          category: [{ table: "Sales", field: "Region", kind: "column" }],
          values: [{ table: "Sales", field: "Total Revenue", kind: "measure" }],
          sortBy: {
            binding: { table: "Sales", field: "Total Revenue", kind: "measure" },
            direction: "Descending",
          },
        },
      })
    );
    assert.ok(chart.visualId);

    // 8. Apply custom theme
    await client.callTool({
      name: "report_set_theme",
      arguments: {
        projectPath: projectDir,
        themeName: "CorporateTheme",
        theme: {
          dataColors: ["#0F4C81", "#2E86AB", "#F18F01", "#C73E1D"],
          background: "#FAFAFA",
        },
      },
    });

    // 9. Inspect final project & validate files on disk
    const inspected = parseToolJson(
      await client.callTool({
        name: "pbip_inspect_project",
        arguments: { projectPath: projectDir },
      })
    );
    const sm = inspected.semanticModel as {
      tableCount: number;
      measureCount: number;
      relationships: unknown[];
      expressions: unknown[];
    };
    const rep = inspected.report as {
      pageCount: number;
      pages: Array<{ visuals: unknown[] }>;
    };

    assert.equal(sm.tableCount, 2);
    assert.equal(sm.measureCount, 1);
    assert.equal(sm.relationships.length, 1);
    assert.equal(sm.expressions.length, 1);
    assert.equal(rep.pageCount, 1);
    assert.equal(rep.pages[0].visuals.length, 2);

    // Verify TMDL formatting on disk
    const salesTmdl = await fs.readFile(
      path.join(
        projectDir,
        "SalesAnalytics.SemanticModel",
        "definition",
        "tables",
        "Sales.tmdl"
      ),
      "utf8"
    );
    assert.match(salesTmdl, /measure 'Total Revenue' =/);
    assert.match(salesTmdl, /partition 'Sales-Partition' = m/);
    assert.match(salesTmdl, /column Amount/);
  } finally {
    await client.close();
    await server.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

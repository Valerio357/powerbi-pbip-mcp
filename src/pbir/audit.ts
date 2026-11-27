import fs from "node:fs/promises";
import path from "node:path";
import { fileExists, PbipContext, readJson } from "../utils/fs.js";
import { listTables } from "../tmdl/tables.js";
import { listBookmarks } from "./filters_bookmarks.js";
import { listPages, PageDefinition } from "./pages.js";

export type IssueSeverity = "error" | "warning" | "info";

export interface AuditIssue {
  severity: IssueSeverity;
  code:
    | "OUT_OF_BOUNDS"
    | "VISUAL_OVERLAP"
    | "TINY_VISUAL"
    | "BROKEN_MODEL_REF"
    | "BROKEN_NAVIGATION_TARGET"
    | "LOW_COLOR_CONTRAST"
    | "NEAR_MISS_ALIGNMENT";
  pageId?: string;
  pageName?: string;
  visualId?: string;
  relatedVisualId?: string;
  message: string;
  suggestion?: string;
}

export interface ResolvedVisualBox {
  visualId: string;
  visualType: string;
  title?: string;
  parentGroupName?: string;
  isGroup: boolean;
  groupDisplayName?: string;
  isHidden: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
  z: number;
  fillColor?: string;
  fontColor?: string;
  borderColor?: string;
  boundFields: Array<{ role: string; table: string; field: string; kind: string }>;
  rawVisualJson: Record<string, unknown>;
}

export interface PageAuditSummary {
  pageId: string;
  displayName: string;
  width: number;
  height: number;
  visibility: string;
  pageType?: string;
  visualCount: number;
  canvasCoveragePct: number;
  issues: AuditIssue[];
}

export interface ReportAuditResult {
  passed: boolean;
  errorCount: number;
  warningCount: number;
  infoCount: number;
  issues: AuditIssue[];
  pages: PageAuditSummary[];
}

function unquotePbiLiteral(val: unknown): string | undefined {
  if (typeof val !== "string") return undefined;
  if (val.startsWith("'") && val.endsWith("'") && val.length >= 2) {
    return val.slice(1, -1).replace(/''/g, "'");
  }
  return val;
}

function digLiteral(obj: unknown, pathKeys: string[]): string | undefined {
  let cur: unknown = obj;
  for (const k of pathKeys) {
    if (!cur || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[k];
  }
  return unquotePbiLiteral(cur);
}

function parseHexColor(hex?: string): [number, number, number] | null {
  if (!hex) return null;
  const clean = hex.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{3}$/.test(clean)) {
    return [
      parseInt(clean[0] + clean[0], 16),
      parseInt(clean[1] + clean[1], 16),
      parseInt(clean[2] + clean[2], 16),
    ];
  }
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16),
    ];
  }
  return null;
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const chan = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * chan(r) + 0.7152 * chan(g) + 0.0722 * chan(b);
}

export function contrastRatio(hexA?: string, hexB?: string): number | null {
  const rgbA = parseHexColor(hexA);
  const rgbB = parseHexColor(hexB);
  if (!rgbA || !rgbB) return null;
  const l1 = relativeLuminance(rgbA);
  const l2 = relativeLuminance(rgbB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function extractColorFromEntries(
  entries: unknown,
  propName: string
): string | undefined {
  if (!Array.isArray(entries)) return undefined;
  for (const item of entries) {
    const val =
      digLiteral(item, ["properties", propName, "solid", "color", "expr", "Literal", "Value"]) ??
      digLiteral(item, ["properties", "solid", "color", "expr", "Literal", "Value"]);
    if (val) return val;
  }
  return undefined;
}

function extractTextFromEntries(entries: unknown): string | undefined {
  if (!Array.isArray(entries)) return undefined;
  for (const item of entries) {
    const val = digLiteral(item, ["properties", "text", "expr", "Literal", "Value"]);
    if (val !== undefined) return val;
  }
  return undefined;
}

/**
 * Loads and resolves all visual containers on a page into absolute canvas coordinates
 * (accounting for parentGroupName offsets).
 */
export async function loadResolvedPageVisuals(
  reportDefDir: string,
  pageId: string
): Promise<ResolvedVisualBox[]> {
  const visualsDir = path.join(reportDefDir, "pages", pageId, "visuals");
  if (!(await fileExists(visualsDir))) return [];

  const entries = await fs.readdir(visualsDir, { withFileTypes: true });
  const rawMap = new Map<string, Record<string, unknown>>();

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const vPath = path.join(visualsDir, entry.name, "visual.json");
    if (!(await fileExists(vPath))) continue;
    const doc = await readJson<Record<string, unknown>>(vPath);
    rawMap.set((doc.name as string) ?? entry.name, doc);
  }

  const getGroupOffset = (
    groupName?: string,
    seen = new Set<string>()
  ): { dx: number; dy: number; hidden: boolean } => {
    if (!groupName || seen.has(groupName)) {
      return { dx: 0, dy: 0, hidden: false };
    }
    seen.add(groupName);
    const grp = rawMap.get(groupName);
    if (!grp) return { dx: 0, dy: 0, hidden: false };
    const pos = (grp.position as Record<string, number>) ?? {};
    const parent = getGroupOffset(grp.parentGroupName as string | undefined, seen);
    return {
      dx: (pos.x ?? 0) + parent.dx,
      dy: (pos.y ?? 0) + parent.dy,
      hidden: Boolean(grp.isHidden) || parent.hidden,
    };
  };

  const resolved: ResolvedVisualBox[] = [];

  for (const [id, doc] of rawMap.entries()) {
    const pos = (doc.position as Record<string, number>) ?? {};
    const parentName = doc.parentGroupName as string | undefined;
    const offset = getGroupOffset(parentName);
    const visual = (doc.visual as Record<string, unknown>) ?? {};
    const visualGroup = doc.visualGroup as
      | { displayName?: string }
      | undefined;
    const isGroup = Boolean(visualGroup && !doc.visual);
    const visualType = isGroup
      ? "visualGroup"
      : ((visual.visualType as string) ?? "unknown");

    const vco = (visual.visualContainerObjects as Record<string, unknown>) ?? {};
    const objects = (visual.objects as Record<string, unknown>) ?? {};

    const title =
      extractTextFromEntries(vco.title) ??
      (visualType === "actionButton" ? extractTextFromEntries(objects.text) : undefined);

    const fillColor = extractColorFromEntries(objects.fill, "fillColor");
    const fontColor = extractColorFromEntries(objects.text, "fontColor");
    const borderColor = extractColorFromEntries(objects.outline, "lineColor");

    const boundFields: ResolvedVisualBox["boundFields"] = [];
    const queryState = (
      (visual.query as Record<string, unknown> | undefined)?.queryState as
        | Record<string, { projections?: Array<Record<string, unknown>> }>
        | undefined
    );
    if (queryState) {
      for (const [role, bucket] of Object.entries(queryState)) {
        for (const proj of bucket.projections ?? []) {
          const f = (proj.field as Record<string, unknown>) ?? {};
          const col = f.Column as Record<string, unknown> | undefined;
          const meas = f.Measure as Record<string, unknown> | undefined;
          const target = col ?? meas;
          if (target) {
            const entity = (
              ((target.Expression as Record<string, unknown>)
                ?.SourceRef as Record<string, unknown>)?.Entity as string
            ) ?? "";
            const prop = (target.Property as string) ?? "";
            boundFields.push({
              role,
              table: entity,
              field: prop,
              kind: meas ? "measure" : "column",
            });
          }
        }
      }
    }

    resolved.push({
      visualId: id,
      visualType,
      title,
      parentGroupName: parentName,
      isGroup,
      groupDisplayName: visualGroup?.displayName,
      isHidden: Boolean(doc.isHidden) || offset.hidden,
      x: (pos.x ?? 0) + offset.dx,
      y: (pos.y ?? 0) + offset.dy,
      width: pos.width ?? 0,
      height: pos.height ?? 0,
      z: pos.z ?? 0,
      fillColor,
      fontColor,
      borderColor,
      boundFields,
      rawVisualJson: doc,
    });
  }

  return resolved.sort((a, b) => a.z - b.z);
}

function collectFieldExprRefs(
  node: unknown,
  aliasMap: Map<string, string>,
  out: Array<{ table: string; field: string; kind: "column" | "measure" }>
): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) collectFieldExprRefs(item, aliasMap, out);
    return;
  }

  const obj = node as Record<string, unknown>;
  for (const kindKey of ["Column", "Measure"] as const) {
    if (obj[kindKey] && typeof obj[kindKey] === "object") {
      const inner = obj[kindKey] as Record<string, unknown>;
      const srcRef = (inner.Expression as Record<string, unknown> | undefined)
        ?.SourceRef as Record<string, string> | undefined;
      const table =
        srcRef?.Entity ?? (srcRef?.Source ? aliasMap.get(srcRef.Source) : undefined);
      const field = inner.Property as string | undefined;
      if (table && field) {
        out.push({
          table,
          field,
          kind: kindKey === "Measure" ? "measure" : "column",
        });
      }
    }
  }

  for (const val of Object.values(obj)) {
    collectFieldExprRefs(val, aliasMap, out);
  }
}

function checkFilterConfigRefs(
  filterConfig: unknown,
  modelLookup: Map<string, { columns: Set<string>; measures: Set<string> }>,
  issues: AuditIssue[],
  context: { pageId?: string; pageName?: string; visualId?: string; scopeLabel: string }
): void {
  if (!filterConfig || typeof filterConfig !== "object") return;
  const filters = (filterConfig as { filters?: Array<Record<string, unknown>> }).filters;
  if (!Array.isArray(filters)) return;

  for (const f of filters) {
    const aliasMap = new Map<string, string>();
    const fromArr = (f.filter as { From?: Array<{ Name?: string; Entity?: string }> } | undefined)?.From;
    if (Array.isArray(fromArr)) {
      for (const src of fromArr) {
        if (src.Name && src.Entity) aliasMap.set(src.Name, src.Entity);
      }
    }

    const refs: Array<{ table: string; field: string; kind: "column" | "measure" }> = [];
    collectFieldExprRefs(f.field, aliasMap, refs);
    collectFieldExprRefs(f.filter, aliasMap, refs);

    for (const ref of refs) {
      const tbl = modelLookup.get(ref.table.toLowerCase());
      if (!tbl) {
        issues.push({
          severity: "error",
          code: "BROKEN_MODEL_REF",
          pageId: context.pageId,
          pageName: context.pageName,
          visualId: context.visualId,
          message: `${context.scopeLabel} references unknown table "${ref.table}" (field "${ref.field}").`,
          suggestion: `Create table "${ref.table}" in TMDL or update the filter binding.`,
        });
      } else {
        const exists =
          tbl.columns.has(ref.field.toLowerCase()) ||
          tbl.measures.has(ref.field.toLowerCase());
        if (!exists) {
          issues.push({
            severity: "error",
            code: "BROKEN_MODEL_REF",
            pageId: context.pageId,
            pageName: context.pageName,
            visualId: context.visualId,
            message: `${context.scopeLabel} references unknown ${ref.kind} "${ref.table}[${ref.field}]".`,
            suggestion: `Verify column/measure names in table "${ref.table}".`,
          });
        }
      }
    }
  }
}

export async function auditReportLayout(
  ctx: PbipContext,
  options: { pageId?: string } = {}
): Promise<ReportAuditResult> {
  const [tables, allPages, bookmarks] = await Promise.all([
    listTables(ctx.semanticModelDefinitionDir),
    listPages(ctx.reportDefinitionDir),
    listBookmarks(ctx.reportDefinitionDir),
  ]);

  const modelLookup = new Map<
    string,
    { columns: Set<string>; measures: Set<string> }
  >();
  for (const t of tables) {
    modelLookup.set(t.name.toLowerCase(), {
      columns: new Set(t.columns.map((c) => c.toLowerCase())),
      measures: new Set(t.measures.map((m) => m.toLowerCase())),
    });
  }

  const validPageIds = new Set(allPages.map((p) => p.pageId));
  const validBookmarkIds = new Set(bookmarks.map((b) => b.bookmarkId));

  const allIssues: AuditIssue[] = [];

  // Check report-level filters if no specific page filter is given
  if (!options.pageId) {
    const repJsonPath = path.join(ctx.reportDefinitionDir, "report.json");
    if (await fileExists(repJsonPath)) {
      const repDoc = await readJson<{ filterConfig?: unknown }>(repJsonPath);
      checkFilterConfigRefs(repDoc.filterConfig, modelLookup, allIssues, {
        scopeLabel: "Report-level filter",
      });
    }
  }

  const targetPages = options.pageId
    ? allPages.filter((p) => p.pageId === options.pageId)
    : allPages;

  if (options.pageId && targetPages.length === 0) {
    throw new Error(`Page "${options.pageId}" not found.`);
  }

  const pageSummaries: PageAuditSummary[] = [];

  for (const pageMeta of targetPages) {
    const pageIssues: AuditIssue[] = [];
    const pageJsonPath = path.join(
      ctx.reportDefinitionDir,
      "pages",
      pageMeta.pageId,
      "page.json"
    );
    const pageDoc = await readJson<PageDefinition>(pageJsonPath);

    // Check page-level filters & pageBinding refs
    checkFilterConfigRefs(pageDoc.filterConfig, modelLookup, pageIssues, {
      pageId: pageMeta.pageId,
      pageName: pageMeta.displayName,
      scopeLabel: `Page "${pageMeta.displayName}" filter`,
    });

    if (pageDoc.pageBinding?.parameters) {
      const refs: Array<{ table: string; field: string; kind: "column" | "measure" }> = [];
      collectFieldExprRefs(pageDoc.pageBinding.parameters, new Map(), refs);
      for (const r of refs) {
        const tbl = modelLookup.get(r.table.toLowerCase());
        if (
          !tbl ||
          (!tbl.columns.has(r.field.toLowerCase()) &&
            !tbl.measures.has(r.field.toLowerCase()))
        ) {
          pageIssues.push({
            severity: "error",
            code: "BROKEN_MODEL_REF",
            pageId: pageMeta.pageId,
            pageName: pageMeta.displayName,
            message: `Page binding on "${pageMeta.displayName}" references missing field "${r.table}[${r.field}]".`,
          });
        }
      }
    }

    const boxes = await loadResolvedPageVisuals(
      ctx.reportDefinitionDir,
      pageMeta.pageId
    );
    const visibleLeafs = boxes.filter((b) => !b.isGroup && !b.isHidden);

    // 1. Per-visual checks: bounds, size, contrast, TMDL bindings, navigation links
    for (const v of visibleLeafs) {
      if (
        v.x < 0 ||
        v.y < 0 ||
        v.x + v.width > pageMeta.width + 0.5 ||
        v.y + v.height > pageMeta.height + 0.5
      ) {
        const overRight = Math.round(v.x + v.width - pageMeta.width);
        const overBottom = Math.round(v.y + v.height - pageMeta.height);
        const details: string[] = [];
        if (v.x < 0) details.push(`x=${Math.round(v.x)} < 0`);
        if (v.y < 0) details.push(`y=${Math.round(v.y)} < 0`);
        if (overRight > 0) details.push(`right edge +${overRight}px past ${pageMeta.width}px`);
        if (overBottom > 0) details.push(`bottom edge +${overBottom}px past ${pageMeta.height}px`);

        pageIssues.push({
          severity: "error",
          code: "OUT_OF_BOUNDS",
          pageId: pageMeta.pageId,
          pageName: pageMeta.displayName,
          visualId: v.visualId,
          message: `Visual "${v.title ?? v.visualType}" (${v.visualId}) extends outside ${pageMeta.width}x${pageMeta.height} canvas (${details.join(", ")}).`,
          suggestion: `Move or resize visual "${v.visualId}" using report_update_visual so x >= 0, y >= 0, x+width <= ${pageMeta.width}, y+height <= ${pageMeta.height}.`,
        });
      }

      if (v.visualType !== "shape" && (v.width < 40 || v.height < 28)) {
        pageIssues.push({
          severity: "warning",
          code: "TINY_VISUAL",
          pageId: pageMeta.pageId,
          pageName: pageMeta.displayName,
          visualId: v.visualId,
          message: `Visual "${v.title ?? v.visualType}" (${v.visualId}) is very small (${Math.round(v.width)}x${Math.round(v.height)}px) and may clip labels.`,
        });
      }

      if (v.fillColor && v.fontColor) {
        const ratio = contrastRatio(v.fillColor, v.fontColor);
        if (ratio !== null && ratio < 3.0) {
          pageIssues.push({
            severity: "warning",
            code: "LOW_COLOR_CONTRAST",
            pageId: pageMeta.pageId,
            pageName: pageMeta.displayName,
            visualId: v.visualId,
            message: `Low text contrast (${ratio.toFixed(2)}:1 < 3.0:1) on "${v.title ?? v.visualType}" (${v.visualId}: font ${v.fontColor} on fill ${v.fillColor}).`,
            suggestion: `Increase contrast between fillColor and fontColor.`,
          });
        }
      }

      // Check bound fields against TMDL model
      for (const bf of v.boundFields) {
        const tbl = modelLookup.get(bf.table.toLowerCase());
        if (!tbl) {
          pageIssues.push({
            severity: "error",
            code: "BROKEN_MODEL_REF",
            pageId: pageMeta.pageId,
            pageName: pageMeta.displayName,
            visualId: v.visualId,
            message: `Visual "${v.title ?? v.visualType}" (${v.visualId}) binds to non-existent table "${bf.table}" (role ${bf.role}: "${bf.field}").`,
            suggestion: `Create table "${bf.table}" or fix the table name in report_update_visual.`,
          });
        } else {
          const hasCol = tbl.columns.has(bf.field.toLowerCase());
          const hasMeas = tbl.measures.has(bf.field.toLowerCase());
          if (!hasCol && !hasMeas) {
            pageIssues.push({
              severity: "error",
              code: "BROKEN_MODEL_REF",
              pageId: pageMeta.pageId,
              pageName: pageMeta.displayName,
              visualId: v.visualId,
              message: `Visual "${v.title ?? v.visualType}" (${v.visualId}) binds to missing ${bf.kind} "${bf.table}[${bf.field}]".`,
              suggestion: `Add "${bf.field}" to "${bf.table}" or fix the field binding.`,
            });
          }
        }
      }

      // Check visual-level filters
      checkFilterConfigRefs(v.rawVisualJson.filterConfig, modelLookup, pageIssues, {
        pageId: pageMeta.pageId,
        pageName: pageMeta.displayName,
        visualId: v.visualId,
        scopeLabel: `Visual "${v.visualId}" filter`,
      });

      // Check navigation & tooltip targets
      const vObj = (v.rawVisualJson.visual as Record<string, unknown>) ?? {};
      const vco = (vObj.visualContainerObjects as Record<string, unknown>) ?? {};

      if (Array.isArray(vco.visualLink)) {
        for (const link of vco.visualLink) {
          const navSec = digLiteral(link, [
            "properties",
            "navigationSection",
            "expr",
            "Literal",
            "Value",
          ]);
          const drillSec = digLiteral(link, [
            "properties",
            "drillthroughSection",
            "expr",
            "Literal",
            "Value",
          ]);
          const bmTarget = digLiteral(link, [
            "properties",
            "bookmark",
            "expr",
            "Literal",
            "Value",
          ]);

          if (navSec && !validPageIds.has(navSec)) {
            pageIssues.push({
              severity: "error",
              code: "BROKEN_NAVIGATION_TARGET",
              pageId: pageMeta.pageId,
              pageName: pageMeta.displayName,
              visualId: v.visualId,
              message: `Visual "${v.visualId}" PageNavigation points to non-existent pageId "${navSec}".`,
            });
          }
          if (drillSec && !validPageIds.has(drillSec)) {
            pageIssues.push({
              severity: "error",
              code: "BROKEN_NAVIGATION_TARGET",
              pageId: pageMeta.pageId,
              pageName: pageMeta.displayName,
              visualId: v.visualId,
              message: `Visual "${v.visualId}" Drillthrough action points to non-existent pageId "${drillSec}".`,
            });
          }
          if (bmTarget && !validBookmarkIds.has(bmTarget)) {
            pageIssues.push({
              severity: "error",
              code: "BROKEN_NAVIGATION_TARGET",
              pageId: pageMeta.pageId,
              pageName: pageMeta.displayName,
              visualId: v.visualId,
              message: `Visual "${v.visualId}" Bookmark action points to non-existent bookmarkId "${bmTarget}".`,
            });
          }
        }
      }

      if (Array.isArray(vco.visualTooltip)) {
        for (const tt of vco.visualTooltip) {
          const sec = digLiteral(tt, [
            "properties",
            "section",
            "expr",
            "Literal",
            "Value",
          ]);
          if (sec && !validPageIds.has(sec)) {
            pageIssues.push({
              severity: "error",
              code: "BROKEN_NAVIGATION_TARGET",
              pageId: pageMeta.pageId,
              pageName: pageMeta.displayName,
              visualId: v.visualId,
              message: `Visual "${v.visualId}" custom tooltip points to non-existent pageId "${sec}".`,
            });
          }
        }
      }
    }

    // 2. Pairwise collision & near-miss alignment checks
    for (let i = 0; i < visibleLeafs.length; i++) {
      for (let j = i + 1; j < visibleLeafs.length; j++) {
        const a = visibleLeafs[i];
        const b = visibleLeafs[j];

        // Intentional background shape behind another visual is expected
        const aIsBgShape = a.visualType === "shape" && a.z <= b.z;
        const bIsBgShape = b.visualType === "shape" && b.z <= a.z;
        if (aIsBgShape || bIsBgShape) continue;

        const ix1 = Math.max(a.x, b.x);
        const iy1 = Math.max(a.y, b.y);
        const ix2 = Math.min(a.x + a.width, b.x + b.width);
        const iy2 = Math.min(a.y + a.height, b.y + b.height);

        if (ix2 > ix1 + 1 && iy2 > iy1 + 1) {
          const interArea = (ix2 - ix1) * (iy2 - iy1);
          const minArea = Math.max(
            1,
            Math.min(a.width * a.height, b.width * b.height)
          );
          const pct = (interArea / minArea) * 100;

          pageIssues.push({
            severity: pct >= 10 ? "error" : "warning",
            code: "VISUAL_OVERLAP",
            pageId: pageMeta.pageId,
            pageName: pageMeta.displayName,
            visualId: b.visualId,
            relatedVisualId: a.visualId,
            message: `Visual "${b.title ?? b.visualType}" (${b.visualId}) overlaps "${a.title ?? a.visualType}" (${a.visualId}) by ${Math.round(ix2 - ix1)}x${Math.round(iy2 - iy1)}px (${pct.toFixed(0)}% of smaller visual) at (${Math.round(ix1)}, ${Math.round(iy1)}).`,
            suggestion: `Reposition "${b.visualId}" (currently at x=${Math.round(b.x)}, y=${Math.round(b.y)}) so it clears "${a.visualId}" (ends at x=${Math.round(a.x + a.width)}, y=${Math.round(a.y + a.height)}).`,
          });
        } else if (!a.parentGroupName && !b.parentGroupName) {
          // Near-miss alignment check (1..4px off)
          const dx = Math.abs(a.x - b.x);
          const dy = Math.abs(a.y - b.y);
          if (dx >= 1 && dx <= 4) {
            pageIssues.push({
              severity: "info",
              code: "NEAR_MISS_ALIGNMENT",
              pageId: pageMeta.pageId,
              pageName: pageMeta.displayName,
              visualId: b.visualId,
              relatedVisualId: a.visualId,
              message: `Visuals "${a.visualId}" (x=${a.x}) and "${b.visualId}" (x=${b.x}) are off by ${dx}px horizontally.`,
              suggestion: `Snap both to x=${a.x} for clean left alignment.`,
            });
          } else if (dy >= 1 && dy <= 4) {
            pageIssues.push({
              severity: "info",
              code: "NEAR_MISS_ALIGNMENT",
              pageId: pageMeta.pageId,
              pageName: pageMeta.displayName,
              visualId: b.visualId,
              relatedVisualId: a.visualId,
              message: `Visuals "${a.visualId}" (y=${a.y}) and "${b.visualId}" (y=${b.y}) are off by ${dy}px vertically.`,
              suggestion: `Snap both to y=${a.y} for clean top alignment.`,
            });
          }
        }
      }
    }

    // Approximate canvas coverage (clamped union estimate via coarse 8px grid)
    const cell = 8;
    const cols = Math.ceil(pageMeta.width / cell);
    const rows = Math.ceil(pageMeta.height / cell);
    const grid = new Uint8Array(cols * rows);
    for (const v of visibleLeafs) {
      const c1 = Math.max(0, Math.floor(v.x / cell));
      const r1 = Math.max(0, Math.floor(v.y / cell));
      const c2 = Math.min(cols, Math.ceil((v.x + v.width) / cell));
      const r2 = Math.min(rows, Math.ceil((v.y + v.height) / cell));
      for (let r = r1; r < r2; r++) {
        for (let c = c1; c < c2; c++) {
          grid[r * cols + c] = 1;
        }
      }
    }
    let filled = 0;
    for (let i = 0; i < grid.length; i++) filled += grid[i];
    const canvasCoveragePct =
      grid.length > 0 ? Math.round((filled / grid.length) * 1000) / 10 : 0;

    allIssues.push(...pageIssues);
    pageSummaries.push({
      pageId: pageMeta.pageId,
      displayName: pageMeta.displayName,
      width: pageMeta.width,
      height: pageMeta.height,
      visibility: pageMeta.visibility,
      pageType: pageMeta.pageType,
      visualCount: visibleLeafs.length,
      canvasCoveragePct,
      issues: pageIssues,
    });
  }

  const errorCount = allIssues.filter((i) => i.severity === "error").length;
  const warningCount = allIssues.filter((i) => i.severity === "warning").length;
  const infoCount = allIssues.filter((i) => i.severity === "info").length;

  return {
    passed: errorCount === 0,
    errorCount,
    warningCount,
    infoCount,
    issues: allIssues,
    pages: pageSummaries,
  };
}

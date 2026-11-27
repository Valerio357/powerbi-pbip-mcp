import fs from "node:fs/promises";
import path from "node:path";
import { Resvg } from "@resvg/resvg-js";
import { ensureDir, fileExists, PbipContext, readJson } from "../utils/fs.js";
import { safeFileName } from "../utils/ids.js";
import {
  auditReportLayout,
  loadResolvedPageVisuals,
  ResolvedVisualBox,
} from "./audit.js";
import { listBookmarks } from "./filters_bookmarks.js";
import { listPages, PageDefinition } from "./pages.js";

const DEFAULT_PALETTE = [
  "#118DFF",
  "#12239E",
  "#E66C37",
  "#6B007B",
  "#E044A7",
  "#744EC2",
  "#D9B300",
  "#D64550",
];

export interface RenderPreviewOptions {
  pageId?: string;
  showRuler?: boolean;
  annotateVisuals?: boolean;
  highlightIssues?: boolean;
  outputDir?: string;
  writeHtmlGallery?: boolean;
}

export interface RenderedPagePreview {
  pageId: string;
  displayName: string;
  svgPath: string;
  pngPath: string;
  pngBase64: string;
  width: number;
  height: number;
}

export interface RenderPreviewResult {
  outputDir: string;
  htmlGalleryPath?: string;
  renderedPages: RenderedPagePreview[];
  auditSummary: {
    passed: boolean;
    errorCount: number;
    warningCount: number;
  };
}

function escXml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(1, maxChars - 1))}…`;
}

async function loadThemePalette(reportDir: string): Promise<{
  palette: string[];
  canvasBg: string;
}> {
  const reportJsonPath = path.join(reportDir, "definition", "report.json");
  if (!(await fileExists(reportJsonPath))) {
    return { palette: DEFAULT_PALETTE, canvasBg: "#F1F5F9" };
  }

  const rep = await readJson<{
    themeCollection?: {
      customTheme?: { name?: string };
      baseTheme?: { name?: string };
    };
  }>(reportJsonPath);

  const customName = rep.themeCollection?.customTheme?.name;
  if (customName) {
    const customPath = path.join(
      reportDir,
      "StaticResources",
      "RegisteredResources",
      customName
    );
    if (await fileExists(customPath)) {
      const theme = await readJson<{
        dataColors?: string[];
        background?: string;
      }>(customPath);
      return {
        palette:
          theme.dataColors && theme.dataColors.length > 0
            ? theme.dataColors
            : DEFAULT_PALETTE,
        canvasBg: theme.background ?? "#F1F5F9",
      };
    }
  }

  return { palette: DEFAULT_PALETTE, canvasBg: "#F1F5F9" };
}

async function resolveEmbeddedImageDataUri(
  reportDir: string,
  visualJson: Record<string, unknown>
): Promise<string | null> {
  const v = (visualJson.visual as Record<string, unknown>) ?? {};
  const general = ((v.objects as Record<string, unknown>)?.general as
    | Array<Record<string, unknown>>
    | undefined)?.[0];
  const rpi = (
    ((general?.properties as Record<string, unknown>)?.imageUrl as
      | Record<string, unknown>
      | undefined)?.expr as Record<string, unknown> | undefined
  )?.ResourcePackageItem as { ItemName?: string } | undefined;

  if (!rpi?.ItemName) return null;
  const imgPath = path.join(
    reportDir,
    "StaticResources",
    "RegisteredResources",
    rpi.ItemName
  );
  if (!(await fileExists(imgPath))) return null;

  const buf = await fs.readFile(imgPath);
  const ext = path.extname(rpi.ItemName).toLowerCase();
  if (ext === ".svg") {
    const renderedLogo = new Resvg(buf.toString("utf8"), {
      font: { loadSystemFonts: true, defaultFontFamily: "Arial" },
    })
      .render()
      .asPng();
    return `data:image/png;base64,${Buffer.from(renderedLogo).toString("base64")}`;
  }
  const mime =
    ext === ".jpg" || ext === ".jpeg"
      ? "image/jpeg"
      : ext === ".gif"
        ? "image/gif"
        : "image/png";
  return `data:${mime};base64,${buf.toString("base64")}`;
}

function extractPageBgColor(
  pageDoc: PageDefinition,
  fallback: string
): string {
  const bgArr = (pageDoc.objects as Record<string, unknown> | undefined)
    ?.background as Array<Record<string, unknown>> | undefined;
  const raw = (
    (
      ((bgArr?.[0]?.properties as Record<string, unknown>)?.color as
        | Record<string, unknown>
        | undefined)?.solid as Record<string, unknown> | undefined
    )?.color as Record<string, unknown> | undefined
  )?.expr as { Literal?: { Value?: string } } | undefined;

  const val = raw?.Literal?.Value;
  if (val && val.startsWith("'") && val.endsWith("'")) {
    return val.slice(1, -1);
  }
  return fallback;
}

function extractTextboxContent(visualJson: Record<string, unknown>): {
  text: string;
  fontSize: number;
} {
  const v = (visualJson.visual as Record<string, unknown>) ?? {};
  const gen = ((v.objects as Record<string, unknown>)?.general as
    | Array<Record<string, unknown>>
    | undefined)?.[0];
  const paragraphs = (gen?.properties as Record<string, unknown> | undefined)
    ?.paragraphs as
    | Array<{
        textRuns?: Array<{ value?: string; textStyle?: { fontSize?: string } }>;
      }>
    | undefined;
  const run = paragraphs?.[0]?.textRuns?.[0];
  const sizeMatch = run?.textStyle?.fontSize?.match(/(\d+)/);
  return {
    text: run?.value ?? "Text",
    fontSize: sizeMatch ? Number(sizeMatch[1]) : 14,
  };
}

function renderMockChartInterior(
  box: ResolvedVisualBox,
  inner: { x: number; y: number; w: number; h: number },
  palette: string[],
  pageLabels: string[],
  bookmarkLabels: string[]
): string {
  const { x, y, w, h } = inner;
  if (w < 16 || h < 12) return "";

  const c0 = palette[0] ?? "#118DFF";
  const c1 = palette[1] ?? "#12239E";
  const c2 = palette[2] ?? "#E66C37";
  const c3 = palette[3] ?? "#6B007B";

  const primaryField =
    box.boundFields.find((f) => f.kind === "measure")?.field ??
    box.boundFields[0]?.field ??
    "Metric";
  const catField =
    box.boundFields.find((f) => f.role === "Category" || f.role === "Rows")
      ?.field ?? "";

  switch (box.visualType) {
    case "card":
    case "cardVisual":
    case "kpi": {
      const valFont = Math.max(14, Math.min(34, Math.floor(h * 0.36)));
      const subFont = Math.max(9, Math.min(12, Math.floor(h * 0.14)));
      const badge =
        box.visualType === "kpi"
          ? `<text x="${x + w - 10}" y="${y + Math.floor(h * 0.48)}" text-anchor="end" font-family="Arial, sans-serif" font-size="${subFont}" font-weight="bold" fill="#16A34A">▲ +12.4%</text>`
          : "";
      return [
        `<text x="${x + 12}" y="${y + Math.floor(h * 0.52)}" font-family="Arial, sans-serif" font-size="${valFont}" font-weight="bold" fill="#0F172A">1,248.5K</text>`,
        `<text x="${x + 12}" y="${y + Math.floor(h * 0.52) + subFont + 6}" font-family="Arial, sans-serif" font-size="${subFont}" fill="#64748B">${escXml(truncateText(primaryField, Math.floor(w / 6)))}</text>`,
        badge,
      ].join("\n");
    }

    case "gauge": {
      const cx = x + w / 2;
      const cy = y + h * 0.78;
      const r = Math.max(16, Math.min(w * 0.38, h * 0.62));
      return [
        `<path d="M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${cx + r} ${cy}" fill="none" stroke="#E2E8F0" stroke-width="${Math.max(8, r * 0.24)}" stroke-linecap="round"/>`,
        `<path d="M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${cx + r * 0.45} ${cy - r * 0.89}" fill="none" stroke="${c0}" stroke-width="${Math.max(8, r * 0.24)}" stroke-linecap="round"/>`,
        `<text x="${cx}" y="${cy - 4}" text-anchor="middle" font-family="Arial, sans-serif" font-size="${Math.max(12, Math.floor(r * 0.36))}" font-weight="bold" fill="#0F172A">74%</text>`,
      ].join("\n");
    }

    case "clusteredColumnChart":
    case "stackedColumnChart":
    case "hundredPercentStackedColumnChart":
    case "waterfallChart":
    case "ribbonChart":
    case "lineStackedColumnComboChart":
    case "lineClusteredColumnComboChart": {
      const plotH = Math.max(16, h - 22);
      const plotY = y + 4;
      const bars = [0.85, 0.68, 0.54, 0.42, 0.29];
      const gap = Math.max(6, Math.floor(w * 0.05));
      const barW = Math.max(8, Math.floor((w - gap * (bars.length + 1)) / bars.length));
      const els: string[] = [
        `<line x1="${x + 4}" y1="${plotY + plotH}" x2="${x + w - 4}" y2="${plotY + plotH}" stroke="#CBD5E1" stroke-width="1"/>`,
      ];
      const comboPts: string[] = [];
      bars.forEach((pct, idx) => {
        const bx = x + gap + idx * (barW + gap);
        const bh = Math.max(6, Math.floor(plotH * pct));
        const by = plotY + plotH - bh;
        els.push(
          `<rect x="${bx}" y="${by}" width="${barW}" height="${bh}" rx="2" fill="${box.visualType.includes("Stacked") && idx % 2 === 1 ? c1 : c0}" opacity="0.9"/>`
        );
        comboPts.push(`${bx + barW / 2},${by - 4}`);
      });
      if (box.visualType.includes("Combo")) {
        els.push(
          `<polyline points="${comboPts.join(" ")}" fill="none" stroke="${c2}" stroke-width="2.5"/>`
        );
      }
      if (catField) {
        els.push(
          `<text x="${x + w / 2}" y="${y + h - 4}" text-anchor="middle" font-family="Arial, sans-serif" font-size="10" fill="#64748B">${escXml(truncateText(`${catField} • ${primaryField}`, Math.floor(w / 6)))}</text>`
        );
      }
      return els.join("\n");
    }

    case "clusteredBarChart":
    case "stackedBarChart":
    case "hundredPercentStackedBarChart":
    case "funnel": {
      const bars = [0.88, 0.72, 0.55, 0.38];
      const rowH = Math.max(8, Math.floor((h - 16) / bars.length) - 6);
      return bars
        .map((pct, idx) => {
          const by = y + 6 + idx * (rowH + 6);
          const bw = Math.max(12, Math.floor((w - 20) * pct));
          const bx =
            box.visualType === "funnel" ? x + (w - bw) / 2 : x + 8;
          return `<rect x="${bx}" y="${by}" width="${bw}" height="${rowH}" rx="2" fill="${idx === 0 ? c0 : c1}" opacity="${0.95 - idx * 0.12}"/>`;
        })
        .join("\n");
    }

    case "lineChart":
    case "areaChart":
    case "stackedAreaChart": {
      const pts = [0.65, 0.52, 0.6, 0.35, 0.42, 0.18, 0.24];
      const plotH = Math.max(16, h - 18);
      const coords = pts.map((p, i) => {
        const px = x + 8 + (i / (pts.length - 1)) * Math.max(10, w - 16);
        const py = y + 6 + p * plotH;
        return `${px.toFixed(1)},${py.toFixed(1)}`;
      });
      const areaPoly = `${x + 8},${y + 6 + plotH} ${coords.join(" ")} ${x + w - 8},${y + 6 + plotH}`;
      return [
        box.visualType.includes("area") || box.visualType.includes("Area")
          ? `<polygon points="${areaPoly}" fill="${c0}" opacity="0.22"/>`
          : "",
        `<polyline points="${coords.join(" ")}" fill="none" stroke="${c0}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>`,
      ].join("\n");
    }

    case "pieChart":
    case "donutChart": {
      const cx = x + w * 0.42;
      const cy = y + h * 0.5;
      const r = Math.max(12, Math.min(w * 0.32, h * 0.42));
      return [
        `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${c0}"/>`,
        `<path d="M ${cx} ${cy} L ${cx} ${cy - r} A ${r} ${r} 0 0 1 ${cx + r * 0.92} ${cy + r * 0.38} Z" fill="${c1}"/>`,
        `<path d="M ${cx} ${cy} L ${cx + r * 0.92} ${cy + r * 0.38} A ${r} ${r} 0 0 1 ${cx - r * 0.5} ${cy + r * 0.86} Z" fill="${c2}"/>`,
        box.visualType === "donutChart"
          ? `<circle cx="${cx}" cy="${cy}" r="${r * 0.55}" fill="#FFFFFF"/>`
          : "",
        `<rect x="${x + w * 0.76}" y="${cy - 18}" width="8" height="8" rx="2" fill="${c0}"/>`,
        `<rect x="${x + w * 0.76}" y="${cy - 4}" width="8" height="8" rx="2" fill="${c1}"/>`,
        `<rect x="${x + w * 0.76}" y="${cy + 10}" width="8" height="8" rx="2" fill="${c2}"/>`,
      ].join("\n");
    }

    case "treemap": {
      const w1 = Math.floor(w * 0.56);
      const h1 = Math.floor(h * 0.55);
      return [
        `<rect x="${x + 4}" y="${y + 4}" width="${w1 - 6}" height="${h - 8}" rx="3" fill="${c0}" opacity="0.88"/>`,
        `<rect x="${x + w1 + 2}" y="${y + 4}" width="${w - w1 - 6}" height="${h1 - 6}" rx="3" fill="${c1}" opacity="0.88"/>`,
        `<rect x="${x + w1 + 2}" y="${y + h1 + 2}" width="${w - w1 - 6}" height="${h - h1 - 6}" rx="3" fill="${c2}" opacity="0.88"/>`,
      ].join("\n");
    }

    case "scatterChart": {
      const dots = [
        [0.2, 0.7, 5, c0],
        [0.38, 0.5, 8, c0],
        [0.55, 0.35, 6, c1],
        [0.72, 0.25, 9, c2],
        [0.82, 0.45, 5, c3],
      ] as const;
      return dots
        .map(
          ([dx, dy, r, col]) =>
            `<circle cx="${x + dx * w}" cy="${y + dy * h}" r="${r}" fill="${col}" opacity="0.8"/>`
        )
        .join("\n");
    }

    case "tableEx":
    case "pivotTable": {
      const cols =
        box.boundFields.length > 0
          ? box.boundFields.slice(0, 4).map((f) => f.field)
          : ["Column 1", "Value"];
      const colW = Math.floor((w - 12) / cols.length);
      const els: string[] = [
        `<rect x="${x + 4}" y="${y + 2}" width="${w - 8}" height="20" fill="#E2E8F0" rx="2"/>`,
      ];
      cols.forEach((colName, idx) => {
        els.push(
          `<text x="${x + 10 + idx * colW}" y="${y + 16}" font-family="Arial, sans-serif" font-size="10" font-weight="bold" fill="#1E293B">${escXml(truncateText(colName, Math.max(4, Math.floor(colW / 6.5))))}</text>`
        );
      });
      const maxRows = Math.min(5, Math.floor((h - 26) / 18));
      for (let r = 0; r < maxRows; r++) {
        const ry = y + 24 + r * 18;
        if (r % 2 === 1) {
          els.push(
            `<rect x="${x + 4}" y="${ry}" width="${w - 8}" height="17" fill="#F8FAFC"/>`
          );
        }
        cols.forEach((_, idx) => {
          els.push(
            `<rect x="${x + 10 + idx * colW}" y="${ry + 5}" width="${Math.max(16, Math.floor(colW * 0.65))}" height="6" rx="2" fill="#CBD5E1"/>`
          );
        });
      }
      return els.join("\n");
    }

    case "slicer": {
      const label = box.boundFields[0]?.field ?? "Filter";
      return [
        `<text x="${x + 10}" y="${y + 15}" font-family="Arial, sans-serif" font-size="11" font-weight="bold" fill="#334155">${escXml(truncateText(label, Math.floor(w / 6.5)))}</text>`,
        `<rect x="${x + 8}" y="${y + 22}" width="${Math.max(24, w - 16)}" height="${Math.min(26, Math.max(16, h - 28))}" rx="4" fill="#F8FAFC" stroke="#CBD5E1"/>`,
        `<text x="${x + 16}" y="${y + 39}" font-family="Arial, sans-serif" font-size="10" fill="#475569">All ▾</text>`,
      ].join("\n");
    }

    case "pageNavigator":
    case "bookmarkNavigator": {
      const items =
        box.visualType === "pageNavigator"
          ? pageLabels.length > 0
            ? pageLabels
            : ["Overview", "Details"]
          : bookmarkLabels.length > 0
            ? bookmarkLabels
            : ["Default View"];
      const horizontal = w >= h * 1.5;
      if (horizontal) {
        const pillW = Math.min(
          140,
          Math.max(60, Math.floor((w - 8) / items.length) - 6)
        );
        return items
          .map((lbl, idx) => {
            const px = x + 4 + idx * (pillW + 6);
            return [
              `<rect x="${px}" y="${y + 2}" width="${pillW}" height="${Math.max(20, h - 4)}" rx="4" fill="${idx === 0 ? c0 : "#334155"}"/>`,
              `<text x="${px + pillW / 2}" y="${y + h / 2 + 4}" text-anchor="middle" font-family="Arial, sans-serif" font-size="11" font-weight="bold" fill="#FFFFFF">${escXml(truncateText(lbl, Math.floor(pillW / 7)))}</text>`,
            ].join("\n");
          })
          .join("\n");
      } else {
        const pillH = Math.min(36, Math.max(22, Math.floor((h - 8) / items.length) - 6));
        return items
          .map((lbl, idx) => {
            const py = y + 4 + idx * (pillH + 6);
            return [
              `<rect x="${x + 4}" y="${py}" width="${w - 8}" height="${pillH}" rx="4" fill="${idx === 0 ? c0 : "#334155"}"/>`,
              `<text x="${x + w / 2}" y="${py + pillH / 2 + 4}" text-anchor="middle" font-family="Arial, sans-serif" font-size="11" font-weight="bold" fill="#FFFFFF">${escXml(truncateText(lbl, Math.floor(w / 7)))}</text>`,
            ].join("\n");
          })
          .join("\n");
      }
    }

    case "map":
    case "filledMap": {
      return [
        `<rect x="${x + 4}" y="${y + 4}" width="${w - 8}" height="${h - 8}" rx="4" fill="#E0F2FE"/>`,
        `<circle cx="${x + w * 0.35}" cy="${y + h * 0.42}" r="10" fill="${c0}" opacity="0.65"/>`,
        `<circle cx="${x + w * 0.58}" cy="${y + h * 0.36}" r="14" fill="${c0}" opacity="0.65"/>`,
        `<circle cx="${x + w * 0.72}" cy="${y + h * 0.62}" r="8" fill="${c2}" opacity="0.7"/>`,
      ].join("\n");
    }

    case "decompositionTreeVisual": {
      const midY = y + h / 2;
      return [
        `<rect x="${x + 12}" y="${midY - 12}" width="${Math.min(90, w * 0.28)}" height="24" rx="4" fill="${c0}"/>`,
        `<line x1="${x + 12 + Math.min(90, w * 0.28)}" y1="${midY}" x2="${x + w * 0.52}" y2="${midY - 22}" stroke="#94A3B8" stroke-width="1.5"/>`,
        `<line x1="${x + 12 + Math.min(90, w * 0.28)}" y1="${midY}" x2="${x + w * 0.52}" y2="${midY + 22}" stroke="#94A3B8" stroke-width="1.5"/>`,
        `<rect x="${x + w * 0.52}" y="${midY - 32}" width="${w * 0.38}" height="18" rx="3" fill="${c1}" opacity="0.85"/>`,
        `<rect x="${x + w * 0.52}" y="${midY + 14}" width="${w * 0.28}" height="18" rx="3" fill="${c2}" opacity="0.85"/>`,
      ].join("\n");
    }

    default:
      return `<text x="${x + w / 2}" y="${y + h / 2}" text-anchor="middle" font-family="Arial, sans-serif" font-size="11" fill="#64748B">${escXml(box.visualType)}</text>`;
  }
}

export async function renderReportPreview(
  ctx: PbipContext,
  options: RenderPreviewOptions = {}
): Promise<RenderPreviewResult> {
  const showRuler = options.showRuler !== false;
  const annotateVisuals = options.annotateVisuals !== false;
  const highlightIssues = options.highlightIssues !== false;
  const outDir =
    options.outputDir ?? path.join(ctx.projectDir, ".preview");
  await ensureDir(outDir);

  const [allPages, bookmarks, themeInfo, audit] = await Promise.all([
    listPages(ctx.reportDefinitionDir),
    listBookmarks(ctx.reportDefinitionDir),
    loadThemePalette(ctx.reportDir),
    auditReportLayout(ctx, { pageId: options.pageId }),
  ]);

  const visiblePageLabels = allPages
    .filter((p) => p.visibility === "AlwaysVisible" && !p.pageType)
    .map((p) => p.displayName);
  const bookmarkLabels = bookmarks.map((b) => b.displayName);

  const targetPages = options.pageId
    ? allPages.filter((p) => p.pageId === options.pageId)
    : allPages;

  if (targetPages.length === 0) {
    throw new Error("No matching pages found to render.");
  }

  const issueVisualIdsByPage = new Map<string, Set<string>>();
  for (const issue of audit.issues) {
    if (issue.severity === "error" && issue.pageId && issue.visualId) {
      let s = issueVisualIdsByPage.get(issue.pageId);
      if (!s) {
        s = new Set();
        issueVisualIdsByPage.set(issue.pageId, s);
      }
      s.add(issue.visualId);
      if (issue.relatedVisualId) s.add(issue.relatedVisualId);
    }
  }

  const renderedPages: RenderedPagePreview[] = [];

  for (const pageMeta of targetPages) {
    const pageJsonPath = path.join(
      ctx.reportDefinitionDir,
      "pages",
      pageMeta.pageId,
      "page.json"
    );
    const pageDoc = await readJson<PageDefinition>(pageJsonPath);
    const pageBg = extractPageBgColor(pageDoc, themeInfo.canvasBg);
    const boxes = await loadResolvedPageVisuals(
      ctx.reportDefinitionDir,
      pageMeta.pageId
    );
    const visibleLeafs = boxes.filter((b) => !b.isGroup && !b.isHidden);
    const flaggedIds = issueVisualIdsByPage.get(pageMeta.pageId) ?? new Set();

    const marginX = showRuler ? 30 : 0;
    const marginTop = showRuler ? 40 : 0;
    const marginBottom = showRuler ? 20 : 0;
    const totalW = pageMeta.width + marginX * 2;
    const totalH = pageMeta.height + marginTop + marginBottom;

    const svgParts: string[] = [
      `<svg xmlns="http://www.w3.org/2000/svg" width="${totalW}" height="${totalH}" viewBox="0 0 ${totalW} ${totalH}">`,
      `<rect width="${totalW}" height="${totalH}" fill="#1E293B"/>`,
    ];

    if (showRuler) {
      svgParts.push(
        `<text x="${marginX}" y="16" font-family="Arial, sans-serif" font-size="11" font-weight="bold" fill="#E2E8F0">${escXml(pageMeta.displayName)} (${pageMeta.width}×${pageMeta.height}px${pageMeta.pageType ? ` • ${pageMeta.pageType}` : ""})</text>`
      );
      for (let rx = 0; rx <= pageMeta.width; rx += 100) {
        const sx = marginX + rx;
        svgParts.push(
          `<line x1="${sx}" y1="${marginTop - 5}" x2="${sx}" y2="${marginTop}" stroke="#94A3B8" stroke-width="1"/>`
        );
        svgParts.push(
          `<text x="${sx}" y="${marginTop - 8}" text-anchor="middle" font-family="Arial, sans-serif" font-size="9" fill="#94A3B8">${rx}</text>`
        );
      }
      for (let ry = 0; ry <= pageMeta.height; ry += 100) {
        const sy = marginTop + ry;
        svgParts.push(
          `<line x1="${marginX - 5}" y1="${sy}" x2="${marginX}" y2="${sy}" stroke="#94A3B8" stroke-width="1"/>`
        );
        svgParts.push(
          `<text x="${marginX - 8}" y="${sy + 3}" text-anchor="end" font-family="Arial, sans-serif" font-size="9" fill="#94A3B8">${ry}</text>`
        );
      }
    }

    // Clip canvas region + page background
    svgParts.push(
      `<g transform="translate(${marginX}, ${marginTop})">`,
      `<rect x="0" y="0" width="${pageMeta.width}" height="${pageMeta.height}" fill="${escXml(pageBg)}" stroke="#475569" stroke-width="1"/>`
    );

    for (const box of visibleLeafs) {
      const { x, y, width: w, height: h } = box;
      const hasError = highlightIssues && flaggedIds.has(box.visualId);

      if (box.visualType === "shape") {
        const fill = box.fillColor ?? "#E2E8F0";
        const stroke = box.borderColor ?? "none";
        svgParts.push(
          `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${escXml(fill)}" stroke="${escXml(stroke)}"/>`
        );
        continue;
      }

      if (box.visualType === "image") {
        const dataUri = await resolveEmbeddedImageDataUri(
          ctx.reportDir,
          box.rawVisualJson
        );
        if (dataUri) {
          svgParts.push(
            `<image href="${dataUri}" x="${x}" y="${y}" width="${w}" height="${h}" preserveAspectRatio="xMidYMid meet"/>`
          );
        } else {
          svgParts.push(
            `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="4" fill="#E2E8F0" stroke="#94A3B8" stroke-dasharray="4 2"/>`,
            `<text x="${x + w / 2}" y="${y + h / 2 + 4}" text-anchor="middle" font-family="Arial, sans-serif" font-size="11" fill="#475569">[Image]</text>`
          );
        }
        continue;
      }

      if (box.visualType === "actionButton") {
        const fill = box.fillColor ?? "#2563EB";
        const fontCol = box.fontColor ?? "#FFFFFF";
        svgParts.push(
          `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6" fill="${escXml(fill)}"/>`,
          `<text x="${x + w / 2}" y="${y + h / 2 + 4}" text-anchor="middle" font-family="Arial, sans-serif" font-size="12" font-weight="bold" fill="${escXml(fontCol)}">${escXml(truncateText(box.title ?? "Button", Math.max(4, Math.floor(w / 7))))}</text>`
        );
        continue;
      }

      if (box.visualType === "textbox") {
        const tb = extractTextboxContent(box.rawVisualJson);
        svgParts.push(
          `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="none"/>`,
          `<text x="${x + 6}" y="${y + tb.fontSize + 6}" font-family="Arial, sans-serif" font-size="${tb.fontSize}" fill="#0F172A">${escXml(truncateText(tb.text, Math.max(6, Math.floor(w / (tb.fontSize * 0.55)))))}</text>`
        );
        continue;
      }

      // Standard Data Visual Container Card
      const isNav =
        box.visualType === "pageNavigator" ||
        box.visualType === "bookmarkNavigator";

      if (!isNav) {
        svgParts.push(
          `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6" fill="#FFFFFF" stroke="${hasError ? "#EF4444" : "#CBD5E1"}" stroke-width="${hasError ? 2.5 : 1}" ${hasError ? 'stroke-dasharray="6 3"' : ""}/>`
        );
      }

      let titleOffset = 4;
      if (box.title && !isNav) {
        svgParts.push(
          `<text x="${x + 12}" y="${y + 19}" font-family="Arial, sans-serif" font-size="12" font-weight="bold" fill="#0F172A">${escXml(truncateText(box.title, Math.max(6, Math.floor((w - 24) / 6.8))))}</text>`
        );
        titleOffset = 26;
      }

      svgParts.push(
        renderMockChartInterior(
          box,
          {
            x: x + 4,
            y: y + titleOffset,
            w: Math.max(8, w - 8),
            h: Math.max(8, h - titleOffset - 4),
          },
          themeInfo.palette,
          visiblePageLabels,
          bookmarkLabels
        )
      );

      if (annotateVisuals && !isNav && w >= 90 && h >= 44) {
        const badgeText = `${box.visualId.slice(0, 6)} (${Math.round(x)},${Math.round(y)} ${Math.round(w)}×${Math.round(h)})`;
        const badgeW = Math.min(w - 8, badgeText.length * 5.2 + 8);
        svgParts.push(
          `<rect x="${x + w - badgeW - 4}" y="${y + 4}" width="${badgeW}" height="14" rx="3" fill="${hasError ? "#FEE2E2" : "#F1F5F9"}" opacity="0.92"/>`,
          `<text x="${x + w - 8}" y="${y + 14}" text-anchor="end" font-family="Arial, sans-serif" font-size="8.5" fill="${hasError ? "#B91C1C" : "#475569"}">${escXml(badgeText)}</text>`
        );
      }
    }

    svgParts.push("</g>", "</svg>");
    const svgString = svgParts.join("\n");

    const resvg = new Resvg(svgString, {
      font: {
        loadSystemFonts: true,
        defaultFontFamily: "Arial",
      },
    });
    const pngBytes = resvg.render().asPng();
    const pngBase64 = Buffer.from(pngBytes).toString("base64");

    const baseFile = `${safeFileName(pageMeta.displayName)}_${pageMeta.pageId.slice(0, 6)}`;
    const svgPath = path.join(outDir, `${baseFile}.svg`);
    const pngPath = path.join(outDir, `${baseFile}.png`);

    await Promise.all([
      fs.writeFile(svgPath, svgString, "utf8"),
      fs.writeFile(pngPath, pngBytes),
    ]);

    renderedPages.push({
      pageId: pageMeta.pageId,
      displayName: pageMeta.displayName,
      svgPath,
      pngPath,
      pngBase64,
      width: totalW,
      height: totalH,
    });
  }

  let htmlGalleryPath: string | undefined;
  if (options.writeHtmlGallery !== false) {
    htmlGalleryPath = path.join(outDir, "index.html");
    const tabsHtml = renderedPages
      .map(
        (p, idx) =>
          `<button class="tab ${idx === 0 ? "active" : ""}" onclick="showPage('${p.pageId}', this)">${escXml(p.displayName)}</button>`
      )
      .join("\n");

    const panelsHtml = renderedPages
      .map(
        (p, idx) =>
          `<div id="page-${p.pageId}" class="panel" style="display:${idx === 0 ? "block" : "none"}"><img src="data:image/png;base64,${p.pngBase64}" style="max-width:100%;height:auto;border-radius:8px;box-shadow:0 8px 24px rgba(0,0,0,0.25);"/></div>`
      )
      .join("\n");

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<title>${escXml(ctx.projectName)} — PBIR Preview</title>
<style>
  body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #0F172A; color: #F8FAFC; display: flex; flex-direction: column; min-height: 100vh; }
  header { padding: 12px 20px; background: #1E293B; display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid #334155; }
  .badge { padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 600; background: ${audit.passed ? "#166534" : "#991B1B"}; }
  main { flex: 1; display: flex; justify-content: center; align-items: center; padding: 20px; }
  footer { padding: 10px 20px; background: #1E293B; border-top: 1px solid #334155; display: flex; gap: 8px; flex-wrap: wrap; }
  .tab { background: #334155; color: #E2E8F0; border: none; padding: 8px 16px; border-radius: 6px; cursor: pointer; font-weight: 600; }
  .tab.active { background: #2563EB; color: #FFF; }
</style>
</head>
<body>
<header>
  <div><strong>${escXml(ctx.projectName)}</strong> — Power BI PBIR Visual Preview</div>
  <div class="badge">${audit.passed ? "✓ Layout Audit Passed" : `⚠ ${audit.errorCount} Errors, ${audit.warningCount} Warnings`}</div>
</header>
<main>${panelsHtml}</main>
<footer>${tabsHtml}</footer>
<script>
function showPage(id, btn) {
  document.querySelectorAll('.panel').forEach(el => el.style.display = 'none');
  document.querySelectorAll('.tab').forEach(el => el.classList.remove('active'));
  document.getElementById('page-' + id).style.display = 'block';
  btn.classList.add('active');
}
</script>
</body>
</html>`;
    await fs.writeFile(htmlGalleryPath, html, "utf8");
  }

  return {
    outputDir: outDir,
    htmlGalleryPath,
    renderedPages,
    auditSummary: {
      passed: audit.passed,
      errorCount: audit.errorCount,
      warningCount: audit.warningCount,
    },
  };
}

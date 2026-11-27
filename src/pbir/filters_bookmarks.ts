import fs from "node:fs/promises";
import path from "node:path";
import { ensureDir, fileExists, readJson, writeJson } from "../utils/fs.js";
import { newPbiId } from "../utils/ids.js";
import { buildFieldExpr, escapePbiLiteral, FieldBinding } from "./visuals.js";

export interface CategoricalFilterInput {
  name?: string;
  field: FieldBinding;
  values: Array<string | number | boolean>;
  isHiddenInViewMode?: boolean;
  isLockedInViewMode?: boolean;
}

export interface SetFiltersInput {
  scope: "report" | "page" | "visual";
  pageId?: string;
  visualId?: string;
  replaceExisting?: boolean;
  filters: CategoricalFilterInput[];
}

function toPbiLiteral(val: string | number | boolean): string {
  if (typeof val === "boolean") {
    return val ? "true" : "false";
  }
  if (typeof val === "number") {
    return Number.isInteger(val) ? `${val}L` : `${val}D`;
  }
  return escapePbiLiteral(val);
}

function buildFilterContainer(input: CategoricalFilterInput): Record<string, unknown> {
  const alias = input.field.table.charAt(0).toLowerCase() || "t";
  const exprKey = input.field.kind === "measure" ? "Measure" : "Column";

  return {
    name: input.name ?? `Filter_${newPbiId().slice(0, 14)}`,
    field: buildFieldExpr(input.field),
    type: "Categorical",
    filter: {
      Version: 2,
      From: [
        {
          Name: alias,
          Entity: input.field.table,
          Type: 0,
        },
      ],
      Where: [
        {
          Condition: {
            In: {
              Expressions: [
                {
                  [exprKey]: {
                    Expression: {
                      SourceRef: {
                        Source: alias,
                      },
                    },
                    Property: input.field.field,
                  },
                },
              ],
              Values: input.values.map((v) => [
                {
                  Literal: {
                    Value: toPbiLiteral(v),
                  },
                },
              ]),
            },
          },
        },
      ],
    },
    howCreated: "User",
    ...(input.isHiddenInViewMode ? { isHiddenInViewMode: true } : {}),
    ...(input.isLockedInViewMode ? { isLockedInViewMode: true } : {}),
  };
}

export async function setFilters(
  reportDir: string,
  input: SetFiltersInput
): Promise<{ targetPath: string; filterCount: number }> {
  const defDir = path.join(reportDir, "definition");
  let targetPath: string;

  if (input.scope === "report") {
    targetPath = path.join(defDir, "report.json");
  } else if (input.scope === "page") {
    if (!input.pageId) {
      throw new Error("pageId is required when scope is 'page'.");
    }
    targetPath = path.join(defDir, "pages", input.pageId, "page.json");
  } else {
    if (!input.pageId || !input.visualId) {
      throw new Error(
        "Both pageId and visualId are required when scope is 'visual'."
      );
    }
    targetPath = path.join(
      defDir,
      "pages",
      input.pageId,
      "visuals",
      input.visualId,
      "visual.json"
    );
  }

  if (!(await fileExists(targetPath))) {
    throw new Error(`Target definition file not found: ${targetPath}`);
  }

  const doc = await readJson<{
    filterConfig?: { filters?: Array<Record<string, unknown>> };
    [key: string]: unknown;
  }>(targetPath);

  const built = input.filters.map(buildFilterContainer);
  const previous = input.replaceExisting
    ? []
    : doc.filterConfig?.filters ?? [];

  doc.filterConfig = {
    ...(doc.filterConfig ?? {}),
    filters: [...previous, ...built],
  };

  await writeJson(targetPath, doc);
  return { targetPath, filterCount: doc.filterConfig.filters!.length };
}

// ---------------------------------------------------------------------------
// BOOKMARKS (PBIR bookmark/1.0.0 + bookmarksMetadata/1.0.0)
// ---------------------------------------------------------------------------

interface BookmarksMetadataJson {
  $schema: string;
  items: Array<
    | { name: string }
    | { name: string; displayName: string; children: string[] }
  >;
}

export interface UpsertBookmarkInput {
  bookmarkId?: string;
  displayName: string;
  activePageId: string;
  hiddenVisualIds?: string[];
  visibleVisualIds?: string[];
  targetVisualNames?: string[];
  suppressData?: boolean;
  suppressDisplay?: boolean;
  suppressActiveSection?: boolean;
}

export interface BookmarkSummary {
  bookmarkId: string;
  displayName: string;
  activePageId: string;
}

function bookmarksDir(reportDefDir: string): string {
  return path.join(reportDefDir, "bookmarks");
}

function bookmarksMetaPath(reportDefDir: string): string {
  return path.join(bookmarksDir(reportDefDir), "bookmarks.json");
}

async function readBookmarksMeta(
  reportDefDir: string
): Promise<BookmarksMetadataJson> {
  const p = bookmarksMetaPath(reportDefDir);
  if (await fileExists(p)) {
    return readJson<BookmarksMetadataJson>(p);
  }
  return {
    $schema:
      "https://developer.microsoft.com/json-schemas/fabric/item/report/definition/bookmarksMetadata/1.0.0/schema.json",
    items: [],
  };
}

export async function upsertBookmark(
  reportDefDir: string,
  input: UpsertBookmarkInput
): Promise<{ bookmarkId: string; bookmarkPath: string }> {
  const dir = bookmarksDir(reportDefDir);
  await ensureDir(dir);

  const bookmarkId = input.bookmarkId ?? newPbiId();
  const bookmarkPath = path.join(dir, `${bookmarkId}.bookmark.json`);

  const visualContainers: Record<string, unknown> = {};
  for (const vid of input.hiddenVisualIds ?? []) {
    visualContainers[vid] = {
      singleVisual: {
        display: {
          mode: "hidden",
        },
      },
    };
  }
  for (const vid of input.visibleVisualIds ?? []) {
    visualContainers[vid] = {
      singleVisual: {},
    };
  }

  const options: Record<string, unknown> = {};
  if (input.targetVisualNames && input.targetVisualNames.length > 0) {
    options.applyOnlyToTargetVisuals = true;
    options.targetVisualNames = input.targetVisualNames;
  }
  if (input.suppressData !== undefined) {
    options.suppressData = input.suppressData;
  }
  if (input.suppressDisplay !== undefined) {
    options.suppressDisplay = input.suppressDisplay;
  }
  if (input.suppressActiveSection !== undefined) {
    options.suppressActiveSection = input.suppressActiveSection;
  }

  const bookmarkJson: Record<string, unknown> = {
    $schema:
      "https://developer.microsoft.com/json-schemas/fabric/item/report/definition/bookmark/1.0.0/schema.json",
    displayName: input.displayName,
    name: bookmarkId,
    ...(Object.keys(options).length > 0 ? { options } : {}),
    explorationState: {
      version: "1.3",
      activeSection: input.activePageId,
      sections: {
        [input.activePageId]: {
          visualContainers,
        },
      },
    },
  };

  await writeJson(bookmarkPath, bookmarkJson);

  const meta = await readBookmarksMeta(reportDefDir);
  const alreadyListed = meta.items.some((item) =>
    "children" in item
      ? item.children.includes(bookmarkId)
      : item.name === bookmarkId
  );
  if (!alreadyListed) {
    meta.items.push({ name: bookmarkId });
    await writeJson(bookmarksMetaPath(reportDefDir), meta);
  }

  return { bookmarkId, bookmarkPath };
}

export async function deleteBookmark(
  reportDefDir: string,
  bookmarkId: string
): Promise<boolean> {
  const bPath = path.join(
    bookmarksDir(reportDefDir),
    `${bookmarkId}.bookmark.json`
  );
  if (!(await fileExists(bPath))) {
    return false;
  }
  await fs.unlink(bPath);

  const meta = await readBookmarksMeta(reportDefDir);
  meta.items = meta.items
    .map((item) => {
      if ("children" in item) {
        return {
          ...item,
          children: item.children.filter((c) => c !== bookmarkId),
        };
      }
      return item;
    })
    .filter((item) => ("children" in item ? item.children.length > 0 : item.name !== bookmarkId));

  await writeJson(bookmarksMetaPath(reportDefDir), meta);
  return true;
}

export async function listBookmarks(
  reportDefDir: string
): Promise<BookmarkSummary[]> {
  const dir = bookmarksDir(reportDefDir);
  if (!(await fileExists(dir))) {
    return [];
  }

  const files = (await fs.readdir(dir)).filter((f) =>
    f.endsWith(".bookmark.json")
  );
  const out: BookmarkSummary[] = [];

  for (const f of files) {
    const doc = await readJson<{
      name: string;
      displayName: string;
      explorationState?: { activeSection?: string };
    }>(path.join(dir, f));
    out.push({
      bookmarkId: doc.name,
      displayName: doc.displayName,
      activePageId: doc.explorationState?.activeSection ?? "",
    });
  }
  return out;
}

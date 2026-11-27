import fs from "node:fs/promises";
import path from "node:path";
import { ensureDir, fileExists, readJson, writeJson } from "../utils/fs.js";
import { newPbiId, safeFileName } from "../utils/ids.js";
import { escapePbiLiteral, groupVisuals, VisualPosition } from "./visuals.js";
import { listPages } from "./pages.js";

export type ButtonActionType =
  | "PageNavigation"
  | "Bookmark"
  | "Back"
  | "Drillthrough"
  | "WebUrl";

export type ShapeKind = "Rectangle" | "RoundedRectangle" | "Line" | "Oval";

interface ReportJsonResourceShape {
  resourcePackages?: Array<{
    name: string;
    type: string;
    items: Array<{
      name: string;
      path: string;
      type: string;
    }>;
  }>;
  [key: string]: unknown;
}

export interface ImageAssetSource {
  sourceFilePath?: string;
  base64Data?: string;
  svgText?: string;
  fileName?: string;
}

export async function registerImageResource(
  reportDir: string,
  asset: ImageAssetSource
): Promise<{ resourceName: string; filePath: string }> {
  const registeredDir = path.join(
    reportDir,
    "StaticResources",
    "RegisteredResources"
  );
  await ensureDir(registeredDir);

  let fileName: string;
  let targetPath: string;

  if (asset.sourceFilePath) {
    const srcAbs = path.resolve(asset.sourceFilePath);
    fileName = safeFileName(asset.fileName ?? path.basename(srcAbs));
    targetPath = path.join(registeredDir, fileName);
    await fs.copyFile(srcAbs, targetPath);
  } else if (asset.svgText) {
    fileName = safeFileName(asset.fileName ?? `logo_${newPbiId().slice(0, 8)}.svg`);
    if (!fileName.toLowerCase().endsWith(".svg")) {
      fileName = `${fileName}.svg`;
    }
    targetPath = path.join(registeredDir, fileName);
    await fs.writeFile(targetPath, asset.svgText, "utf8");
  } else if (asset.base64Data) {
    const stripped = asset.base64Data.replace(/^data:image\/\w+;base64,/, "");
    fileName = safeFileName(asset.fileName ?? `image_${newPbiId().slice(0, 8)}.png`);
    targetPath = path.join(registeredDir, fileName);
    await fs.writeFile(targetPath, Buffer.from(stripped, "base64"));
  } else {
    throw new Error(
      "Provide one of sourceFilePath, svgText, or base64Data for the image."
    );
  }

  const reportJsonPath = path.join(reportDir, "definition", "report.json");
  const reportJson = await readJson<ReportJsonResourceShape>(reportJsonPath);
  const packages = reportJson.resourcePackages ?? [];
  let regPkg = packages.find((p) => p.name === "RegisteredResources");
  if (!regPkg) {
    regPkg = {
      name: "RegisteredResources",
      type: "RegisteredResources",
      items: [],
    };
    packages.push(regPkg);
  }

  if (!regPkg.items.some((i) => i.name === fileName)) {
    regPkg.items.push({
      name: fileName,
      path: fileName,
      type: "Image",
    });
  }

  reportJson.resourcePackages = packages;
  await writeJson(reportJsonPath, reportJson);

  return { resourceName: fileName, filePath: targetPath };
}

function buildVisualLinkObject(action: {
  actionType: ButtonActionType;
  targetPageId?: string;
  targetBookmarkId?: string;
  webUrl?: string;
  tooltipText?: string;
}): Record<string, unknown> {
  const props: Record<string, unknown> = {
    show: { expr: { Literal: { Value: "true" } } },
    type: { expr: { Literal: { Value: escapePbiLiteral(action.actionType) } } },
  };

  if (action.actionType === "PageNavigation" && action.targetPageId) {
    props.navigationSection = {
      expr: { Literal: { Value: escapePbiLiteral(action.targetPageId) } },
    };
  } else if (action.actionType === "Drillthrough" && action.targetPageId) {
    props.drillthroughSection = {
      expr: { Literal: { Value: escapePbiLiteral(action.targetPageId) } },
    };
  } else if (action.actionType === "Bookmark" && action.targetBookmarkId) {
    props.bookmark = {
      expr: { Literal: { Value: escapePbiLiteral(action.targetBookmarkId) } },
    };
  } else if (action.actionType === "WebUrl" && action.webUrl) {
    props.webUrl = {
      expr: { Literal: { Value: escapePbiLiteral(action.webUrl) } },
    };
  }

  if (action.tooltipText) {
    props.tooltip = {
      expr: { Literal: { Value: escapePbiLiteral(action.tooltipText) } },
    };
  }

  return {
    visualLink: [{ properties: props }],
  };
}

export interface AddImageVisualInput extends ImageAssetSource {
  pageId: string;
  visualId?: string;
  position: VisualPosition;
  scaling?: "Normal" | "Fit" | "Fill";
  parentGroupName?: string;
  action?: {
    actionType: ButtonActionType;
    targetPageId?: string;
    targetBookmarkId?: string;
    webUrl?: string;
    tooltipText?: string;
  };
}

export async function addImageVisual(
  reportDir: string,
  input: AddImageVisualInput
): Promise<{ visualId: string; visualPath: string; resourceName: string }> {
  const reportDefDir = path.join(reportDir, "definition");
  const pageDir = path.join(reportDefDir, "pages", input.pageId);
  if (!(await fileExists(path.join(pageDir, "page.json")))) {
    throw new Error(`Page "${input.pageId}" not found.`);
  }

  const { resourceName } = await registerImageResource(reportDir, input);
  const visualId = input.visualId ?? newPbiId();
  const visualDir = path.join(pageDir, "visuals", visualId);
  await ensureDir(visualDir);

  const visualObj: Record<string, unknown> = {
    visualType: "image",
    objects: {
      general: [
        {
          properties: {
            imageUrl: {
              expr: {
                ResourcePackageItem: {
                  PackageName: "RegisteredResources",
                  PackageType: 1,
                  ItemName: resourceName,
                },
              },
            },
          },
        },
      ],
      imageScaling: [
        {
          properties: {
            imageScalingType: {
              expr: {
                Literal: {
                  Value: escapePbiLiteral(input.scaling ?? "Fit"),
                },
              },
            },
          },
        },
      ],
    },
  };

  if (input.action) {
    visualObj.visualContainerObjects = buildVisualLinkObject(input.action);
  }

  const visualJson: Record<string, unknown> = {
    $schema:
      "https://developer.microsoft.com/json-schemas/fabric/item/report/definition/visualContainer/1.7.0/schema.json",
    name: visualId,
    position: {
      x: input.position.x,
      y: input.position.y,
      z: input.position.z ?? 2000,
      height: input.position.height,
      width: input.position.width,
      tabOrder: input.position.tabOrder ?? 0,
    },
    visual: visualObj,
  };

  if (input.parentGroupName) {
    visualJson.parentGroupName = input.parentGroupName;
  }

  const visualPath = path.join(visualDir, "visual.json");
  await writeJson(visualPath, visualJson);
  return { visualId, visualPath, resourceName };
}

export interface AddShapeInput {
  pageId: string;
  visualId?: string;
  position: VisualPosition;
  shapeType?: ShapeKind;
  fillColor?: string;
  borderColor?: string;
  parentGroupName?: string;
}

export async function addShapeVisual(
  reportDefDir: string,
  input: AddShapeInput
): Promise<{ visualId: string; visualPath: string }> {
  const pageDir = path.join(reportDefDir, "pages", input.pageId);
  if (!(await fileExists(path.join(pageDir, "page.json")))) {
    throw new Error(`Page "${input.pageId}" not found.`);
  }

  const visualId = input.visualId ?? newPbiId();
  const visualDir = path.join(pageDir, "visuals", visualId);
  await ensureDir(visualDir);

  const objects: Record<string, unknown> = {
    shape: [
      {
        properties: {
          tileShape: {
            expr: {
              Literal: {
                Value: escapePbiLiteral(
                  (input.shapeType ?? "Rectangle").toLowerCase()
                ),
              },
            },
          },
        },
      },
    ],
  };

  if (input.fillColor) {
    objects.fill = [
      {
        selector: { id: "default" },
        properties: {
          show: { expr: { Literal: { Value: "true" } } },
          fillColor: {
            solid: {
              color: {
                expr: { Literal: { Value: escapePbiLiteral(input.fillColor) } },
              },
            },
          },
        },
      },
    ];
  }

  if (input.borderColor) {
    objects.outline = [
      {
        selector: { id: "default" },
        properties: {
          show: { expr: { Literal: { Value: "true" } } },
          lineColor: {
            solid: {
              color: {
                expr: {
                  Literal: { Value: escapePbiLiteral(input.borderColor) },
                },
              },
            },
          },
        },
      },
    ];
  }

  const visualJson: Record<string, unknown> = {
    $schema:
      "https://developer.microsoft.com/json-schemas/fabric/item/report/definition/visualContainer/1.7.0/schema.json",
    name: visualId,
    position: {
      x: input.position.x,
      y: input.position.y,
      z: input.position.z ?? 100,
      height: input.position.height,
      width: input.position.width,
      tabOrder: input.position.tabOrder ?? 0,
    },
    visual: {
      visualType: "shape",
      objects,
    },
  };

  if (input.parentGroupName) {
    visualJson.parentGroupName = input.parentGroupName;
  }

  const visualPath = path.join(visualDir, "visual.json");
  await writeJson(visualPath, visualJson);
  return { visualId, visualPath };
}

export interface AddActionButtonInput {
  pageId: string;
  visualId?: string;
  position: VisualPosition;
  text: string;
  actionType: ButtonActionType;
  targetPageId?: string;
  targetBookmarkId?: string;
  webUrl?: string;
  tooltipText?: string;
  shapeType?: ShapeKind;
  fillColor?: string;
  fontColor?: string;
  parentGroupName?: string;
}

export async function addActionButton(
  reportDefDir: string,
  input: AddActionButtonInput
): Promise<{ visualId: string; visualPath: string }> {
  const pageDir = path.join(reportDefDir, "pages", input.pageId);
  if (!(await fileExists(path.join(pageDir, "page.json")))) {
    throw new Error(`Page "${input.pageId}" not found.`);
  }

  const visualId = input.visualId ?? newPbiId();
  const visualDir = path.join(pageDir, "visuals", visualId);
  await ensureDir(visualDir);

  const objects: Record<string, unknown> = {
    icon: [
      {
        selector: { id: "default" },
        properties: {
          shapeType: {
            expr: {
              Literal: {
                Value: escapePbiLiteral(
                  input.actionType === "Back" ? "back" : "blank"
                ),
              },
            },
          },
        },
      },
    ],
    text: [
      {
        properties: {
          show: { expr: { Literal: { Value: "true" } } },
        },
      },
      {
        selector: { id: "default" },
        properties: {
          text: { expr: { Literal: { Value: escapePbiLiteral(input.text) } } },
          ...(input.fontColor
            ? {
                fontColor: {
                  solid: {
                    color: {
                      expr: {
                        Literal: { Value: escapePbiLiteral(input.fontColor) },
                      },
                    },
                  },
                },
              }
            : {}),
        },
      },
    ],
  };

  if (input.fillColor) {
    objects.fill = [
      {
        properties: {
          show: { expr: { Literal: { Value: "true" } } },
        },
      },
      {
        selector: { id: "default" },
        properties: {
          fillColor: {
            solid: {
              color: {
                expr: { Literal: { Value: escapePbiLiteral(input.fillColor) } },
              },
            },
          },
          transparency: { expr: { Literal: { Value: "0D" } } },
        },
      },
    ];
  }

  const visualJson: Record<string, unknown> = {
    $schema:
      "https://developer.microsoft.com/json-schemas/fabric/item/report/definition/visualContainer/1.7.0/schema.json",
    name: visualId,
    position: {
      x: input.position.x,
      y: input.position.y,
      z: input.position.z ?? 3000,
      height: input.position.height,
      width: input.position.width,
      tabOrder: input.position.tabOrder ?? 0,
    },
    visual: {
      visualType: "actionButton",
      objects,
      visualContainerObjects: buildVisualLinkObject(input),
    },
    howCreated: "InsertVisualButton",
  };

  if (input.parentGroupName) {
    visualJson.parentGroupName = input.parentGroupName;
  }

  const visualPath = path.join(visualDir, "visual.json");
  await writeJson(visualPath, visualJson);
  return { visualId, visualPath };
}

export interface AddNavbarInput {
  targetPageIds?: string[];
  layout?: "top" | "left";
  sizePx?: number;
  mode?: "pageNavigator" | "buttons" | "bookmarkNavigator";
  backgroundColor?: string;
  buttonFillColor?: string;
  activeFillColor?: string;
  textColor?: string;
  logo?: ImageAssetSource;
  groupDisplayName?: string;
}

export async function addNavbar(
  reportDir: string,
  input: AddNavbarInput
): Promise<{
  pagesUpdated: Array<{ pageId: string; groupId: string; visualIds: string[] }>;
}> {
  const reportDefDir = path.join(reportDir, "definition");
  const allPages = await listPages(reportDefDir);
  const visiblePages = allPages.filter(
    (p) => p.visibility === "AlwaysVisible" && !p.pageType
  );

  const targetPages =
    input.targetPageIds && input.targetPageIds.length > 0
      ? allPages.filter((p) => input.targetPageIds!.includes(p.pageId))
      : visiblePages;

  if (targetPages.length === 0) {
    throw new Error("No target visible pages found to attach the navbar.");
  }

  const layout = input.layout ?? "top";
  const barSize = input.sizePx ?? (layout === "top" ? 56 : 200);
  const bgColor = input.backgroundColor ?? "#0F172A";
  const btnFill = input.buttonFillColor ?? "#1E293B";
  const activeFill = input.activeFillColor ?? "#2563EB";
  const txtColor = input.textColor ?? "#FFFFFF";
  const mode = input.mode ?? "pageNavigator";

  let registeredLogoName: string | undefined;
  if (input.logo) {
    const reg = await registerImageResource(reportDir, input.logo);
    registeredLogoName = reg.resourceName;
  }

  const pagesUpdated: Array<{
    pageId: string;
    groupId: string;
    visualIds: string[];
  }> = [];

  for (const page of targetPages) {
    const childVisualIds: string[] = [];

    // 1. Navbar background banner shape
    const bgPos: VisualPosition =
      layout === "top"
        ? { x: 0, y: 0, width: page.width, height: barSize, z: 4000 }
        : { x: 0, y: 0, width: barSize, height: page.height, z: 4000 };

    const bg = await addShapeVisual(reportDefDir, {
      pageId: page.pageId,
      position: bgPos,
      shapeType: "Rectangle",
      fillColor: bgColor,
    });
    childVisualIds.push(bg.visualId);

    // 2. Optional Logo
    let contentOffset = 16;
    if (registeredLogoName) {
      const logoPos: VisualPosition =
        layout === "top"
          ? {
              x: 16,
              y: Math.max(4, Math.floor((barSize - 36) / 2)),
              width: 120,
              height: Math.min(40, barSize - 8),
              z: 4100,
            }
          : {
              x: 16,
              y: 16,
              width: barSize - 32,
              height: 48,
              z: 4100,
            };

      const logoVisualId = newPbiId();
      const logoDir = path.join(
        reportDefDir,
        "pages",
        page.pageId,
        "visuals",
        logoVisualId
      );
      await ensureDir(logoDir);
      await writeJson(path.join(logoDir, "visual.json"), {
        $schema:
          "https://developer.microsoft.com/json-schemas/fabric/item/report/definition/visualContainer/1.7.0/schema.json",
        name: logoVisualId,
        position: { ...logoPos, tabOrder: 0 },
        visual: {
          visualType: "image",
          objects: {
            general: [
              {
                properties: {
                  imageUrl: {
                    expr: {
                      ResourcePackageItem: {
                        PackageName: "RegisteredResources",
                        PackageType: 1,
                        ItemName: registeredLogoName,
                      },
                    },
                  },
                },
              },
            ],
          },
          visualContainerObjects:
            visiblePages.length > 0
              ? buildVisualLinkObject({
                  actionType: "PageNavigation",
                  targetPageId: visiblePages[0].pageId,
                  tooltipText: visiblePages[0].displayName,
                })
              : undefined,
        },
      });
      childVisualIds.push(logoVisualId);
      contentOffset = layout === "top" ? 152 : 80;
    }

    // 3. Navigation items: built-in Navigator OR individual page buttons
    if (mode === "pageNavigator" || mode === "bookmarkNavigator") {
      const navVisualId = newPbiId();
      const navDir = path.join(
        reportDefDir,
        "pages",
        page.pageId,
        "visuals",
        navVisualId
      );
      await ensureDir(navDir);

      const navPos =
        layout === "top"
          ? {
              x: contentOffset,
              y: Math.max(4, Math.floor((barSize - 40) / 2)),
              z: 4200,
              width: Math.max(200, page.width - contentOffset - 16),
              height: Math.min(40, barSize - 8),
              tabOrder: 1,
            }
          : {
              x: 12,
              y: contentOffset,
              z: 4200,
              width: barSize - 24,
              height: Math.max(120, page.height - contentOffset - 16),
              tabOrder: 1,
            };

      await writeJson(path.join(navDir, "visual.json"), {
        $schema:
          "https://developer.microsoft.com/json-schemas/fabric/item/report/definition/visualContainer/1.7.0/schema.json",
        name: navVisualId,
        position: navPos,
        visual: {
          visualType: mode,
          objects: {
            layout: [
              {
                properties: {
                  orientation: {
                    expr: {
                      Literal: { Value: layout === "top" ? "0L" : "1L" },
                    },
                  },
                },
              },
            ],
            pages:
              mode === "pageNavigator"
                ? [
                    {
                      properties: {
                        showHiddenPages: {
                          expr: { Literal: { Value: "false" } },
                        },
                        showTooltipPages: {
                          expr: { Literal: { Value: "false" } },
                        },
                      },
                    },
                  ]
                : undefined,
          },
        },
      });
      childVisualIds.push(navVisualId);
    } else {
      // Explicit actionButtons for every visible page (highlights current page!)
      let cursor = contentOffset;
      for (const dest of visiblePages) {
        const isCurrent = dest.pageId === page.pageId;
        const btnPos: VisualPosition =
          layout === "top"
            ? {
                x: cursor,
                y: Math.max(4, Math.floor((barSize - 36) / 2)),
                width: 140,
                height: Math.min(36, barSize - 8),
                z: 4200,
              }
            : {
                x: 12,
                y: cursor,
                width: barSize - 24,
                height: 38,
                z: 4200,
              };

        const btn = await addActionButton(reportDefDir, {
          pageId: page.pageId,
          position: btnPos,
          text: dest.displayName,
          actionType: "PageNavigation",
          targetPageId: dest.pageId,
          fillColor: isCurrent ? activeFill : btnFill,
          fontColor: txtColor,
        });
        childVisualIds.push(btn.visualId);
        cursor += layout === "top" ? 148 : 46;
      }
    }

    // 4. Group all navbar visuals into a clean visualGroup container
    const grp = await groupVisuals(reportDefDir, {
      pageId: page.pageId,
      displayName: input.groupDisplayName ?? "Navigation Bar",
      visualIds: childVisualIds,
    });

    pagesUpdated.push({
      pageId: page.pageId,
      groupId: grp.groupId,
      visualIds: childVisualIds,
    });
  }

  return { pagesUpdated };
}

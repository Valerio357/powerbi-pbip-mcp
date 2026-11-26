import path from "node:path";
import { ensureDir, writeJson } from "../utils/fs.js";
import { newGuid, safeFileName } from "../utils/ids.js";
import { createSemanticModelScaffold } from "../tmdl/scaffold.js";
import { createPage } from "./pages.js";

const DEFAULT_BASE_THEME = {
  name: "CY24SU10",
  dataColors: [
    "#118DFF",
    "#12239E",
    "#E66C37",
    "#6B007B",
    "#E044A7",
    "#744EC2",
    "#D9B300",
    "#D64550",
  ],
  foreground: "#252423",
  foregroundNeutralSecondary: "#605E5C",
  backgroundLight: "#FFFFFF",
  background: "#FFFFFF",
  tableAccent: "#118DFF",
  good: "#1AAB40",
  neutral: "#D9B300",
  bad: "#D64554",
  maximum: "#118DFF",
  center: "#D9B300",
  minimum: "#DEEFFF",
  null: "#FF7F48",
};

export interface CreatePbipProjectOptions {
  parentDir: string;
  projectName: string;
  culture?: string;
  compatibilityLevel?: number;
  initialPageName?: string;
}

export interface CreatedPbipProject {
  projectDir: string;
  pbipFilePath: string;
  reportDir: string;
  semanticModelDir: string;
  initialPageId?: string;
}

export async function createReportScaffold(
  reportDir: string,
  semanticModelFolderName: string,
  displayName: string
): Promise<void> {
  const defDir = path.join(reportDir, "definition");
  const pagesDir = path.join(defDir, "pages");
  const baseThemesDir = path.join(
    reportDir,
    "StaticResources",
    "SharedResources",
    "BaseThemes"
  );

  await ensureDir(pagesDir);
  await ensureDir(baseThemesDir);

  await writeJson(path.join(reportDir, "definition.pbir"), {
    $schema:
      "https://developer.microsoft.com/json-schemas/fabric/item/report/definitionProperties/2.0.0/schema.json",
    version: "4.0",
    datasetReference: {
      byPath: {
        path: `../${semanticModelFolderName}`,
      },
    },
  });

  await writeJson(path.join(defDir, "version.json"), {
    $schema:
      "https://developer.microsoft.com/json-schemas/fabric/item/report/definition/versionMetadata/1.0.0/schema.json",
    version: "2.0.0",
  });

  await writeJson(path.join(baseThemesDir, "CY24SU10.json"), DEFAULT_BASE_THEME);

  await writeJson(path.join(defDir, "report.json"), {
    $schema:
      "https://developer.microsoft.com/json-schemas/fabric/item/report/definition/report/2.0.0/schema.json",
    themeCollection: {
      baseTheme: {
        name: "CY24SU10",
        reportVersionAtImport: "5.59",
        type: "SharedResources",
      },
    },
    resourcePackages: [
      {
        name: "SharedResources",
        type: "SharedResources",
        items: [
          {
            name: "CY24SU10",
            path: "BaseThemes/CY24SU10.json",
            type: "BaseTheme",
          },
        ],
      },
    ],
    settings: {
      useStylableVisualContainerHeader: true,
      defaultDrillFilterOtherVisuals: true,
    },
  });

  await writeJson(path.join(pagesDir, "pages.json"), {
    $schema:
      "https://developer.microsoft.com/json-schemas/fabric/item/report/definition/pagesMetadata/1.0.0/schema.json",
    pageOrder: [],
  });

  await writeJson(path.join(reportDir, ".platform"), {
    $schema:
      "https://developer.microsoft.com/json-schemas/fabric/gitIntegration/platformProperties/2.0.0/schema.json",
    metadata: {
      type: "Report",
      displayName,
    },
    config: {
      version: "2.0",
      logicalId: newGuid(),
    },
  });
}

export async function createPbipProject(
  options: CreatePbipProjectOptions
): Promise<CreatedPbipProject> {
  const safeName = safeFileName(options.projectName);
  const projectDir = path.resolve(options.parentDir, safeName);
  const pbipFilePath = path.join(projectDir, `${safeName}.pbip`);
  const reportFolderName = `${safeName}.Report`;
  const semanticModelFolderName = `${safeName}.SemanticModel`;
  const reportDir = path.join(projectDir, reportFolderName);
  const semanticModelDir = path.join(projectDir, semanticModelFolderName);

  await ensureDir(projectDir);

  await writeJson(pbipFilePath, {
    $schema:
      "https://developer.microsoft.com/json-schemas/fabric/pbip/pbipProperties/1.0.0/schema.json",
    version: "1.0",
    artifacts: [
      {
        report: {
          path: reportFolderName,
        },
      },
    ],
    settings: {
      enableAutoRecovery: true,
    },
  });

  await createSemanticModelScaffold(semanticModelDir, {
    culture: options.culture,
    compatibilityLevel: options.compatibilityLevel,
  });

  await createReportScaffold(reportDir, semanticModelFolderName, safeName);

  let initialPageId: string | undefined;
  if (options.initialPageName !== "") {
    const page = await createPage(path.join(reportDir, "definition"), {
      displayName: options.initialPageName ?? "Overview",
    });
    initialPageId = page.pageId;
  }

  return {
    projectDir,
    pbipFilePath,
    reportDir,
    semanticModelDir,
    initialPageId,
  };
}

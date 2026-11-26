import path from "node:path";
import { ensureDir, readJson, writeJson } from "../utils/fs.js";
import { safeFileName } from "../utils/ids.js";

interface ReportJson {
  $schema?: string;
  themeCollection?: {
    baseTheme?: Record<string, unknown>;
    customTheme?: Record<string, unknown>;
  };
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

export async function applyCustomTheme(
  reportDir: string,
  themeName: string,
  themeObject: Record<string, unknown>
): Promise<{ themeFilePath: string }> {
  const safeName = safeFileName(themeName);
  const fileName = `${safeName}.json`;
  const registeredDir = path.join(
    reportDir,
    "StaticResources",
    "RegisteredResources"
  );
  await ensureDir(registeredDir);

  const themePayload = {
    name: safeName,
    ...themeObject,
  };
  const themeFilePath = path.join(registeredDir, fileName);
  await writeJson(themeFilePath, themePayload);

  const reportJsonPath = path.join(reportDir, "definition", "report.json");
  const reportJson = await readJson<ReportJson>(reportJsonPath);

  reportJson.themeCollection = {
    ...(reportJson.themeCollection ?? {}),
    customTheme: {
      name: fileName,
      reportVersionAtImport: "5.59",
      type: "RegisteredResources",
    },
  };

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

  regPkg.items = regPkg.items.filter((item) => item.type !== "CustomTheme");
  regPkg.items.push({
    name: fileName,
    path: fileName,
    type: "CustomTheme",
  });

  reportJson.resourcePackages = packages;
  await writeJson(reportJsonPath, reportJson);

  return { themeFilePath };
}

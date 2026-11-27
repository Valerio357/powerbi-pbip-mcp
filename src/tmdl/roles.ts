import fs from "node:fs/promises";
import path from "node:path";
import { ensureDir, fileExists } from "../utils/fs.js";
import { quoteTmdlIdent, safeFileName, unquoteTmdlIdent } from "../utils/ids.js";
import { ensureRoleRefInModel, removeRoleRefInModel } from "./scaffold.js";
import { formatMultilineTmdlExpression } from "./tables.js";

export interface TablePermissionInput {
  tableName: string;
  filterExpression?: string;
  hiddenColumns?: string[];
}

export interface RoleUpsertInput {
  roleName: string;
  modelPermission?: "read" | "none";
  description?: string;
  tablePermissions: TablePermissionInput[];
  members?: Array<{
    memberName: string;
    memberType?: "user" | "group";
  }>;
}

export interface RoleSummary {
  roleName: string;
  filePath: string;
  tablePermissions: Array<{ tableName: string; filterExpression: string }>;
}

function getRolesDir(semanticModelDefDir: string): string {
  return path.join(semanticModelDefDir, "roles");
}

function getRoleFilePath(semanticModelDefDir: string, roleName: string): string {
  return path.join(
    getRolesDir(semanticModelDefDir),
    `${safeFileName(roleName)}.tmdl`
  );
}

export async function upsertRole(
  semanticModelDefDir: string,
  input: RoleUpsertInput
): Promise<{ filePath: string; created: boolean }> {
  const rolesDir = getRolesDir(semanticModelDefDir);
  await ensureDir(rolesDir);

  const filePath = getRoleFilePath(semanticModelDefDir, input.roleName);
  const created = !(await fileExists(filePath));

  const lines: string[] = [];
  if (input.description) {
    for (const d of input.description.split(/\r?\n/)) {
      lines.push(`/// ${d}`);
    }
  }

  lines.push(`role ${quoteTmdlIdent(input.roleName)}`);
  lines.push(`\tmodelPermission: ${input.modelPermission ?? "read"}`);
  lines.push("");

  for (const tp of input.tablePermissions) {
    if (tp.filterExpression) {
      const expr = tp.filterExpression.replace(/\r\n/g, "\n").trim();
      if (expr.includes("\n")) {
        lines.push(`\ttablePermission ${quoteTmdlIdent(tp.tableName)} =`);
        lines.push(...formatMultilineTmdlExpression(expr, 3));
      } else {
        lines.push(`\ttablePermission ${quoteTmdlIdent(tp.tableName)} = ${expr}`);
      }
    } else {
      lines.push(`\ttablePermission ${quoteTmdlIdent(tp.tableName)}`);
    }

    if (tp.hiddenColumns && tp.hiddenColumns.length > 0) {
      for (const col of tp.hiddenColumns) {
        lines.push(`\t\tcolumnPermission ${quoteTmdlIdent(col)}`);
        lines.push("\t\t\tmetadataPermission: none");
      }
    }
    lines.push("");
  }

  if (input.members && input.members.length > 0) {
    for (const m of input.members) {
      lines.push(
        `\tmember ${quoteTmdlIdent(m.memberName)} = ${m.memberType ?? "user"}`
      );
    }
    lines.push("");
  }

  await fs.writeFile(filePath, `${lines.join("\n").trimEnd()}\n`, "utf8");
  await ensureRoleRefInModel(semanticModelDefDir, input.roleName);

  return { filePath, created };
}

export async function deleteRole(
  semanticModelDefDir: string,
  roleName: string
): Promise<boolean> {
  const filePath = getRoleFilePath(semanticModelDefDir, roleName);
  if (!(await fileExists(filePath))) {
    return false;
  }
  await fs.unlink(filePath);
  await removeRoleRefInModel(semanticModelDefDir, roleName);
  return true;
}

export async function listRoles(
  semanticModelDefDir: string
): Promise<RoleSummary[]> {
  const rolesDir = getRolesDir(semanticModelDefDir);
  if (!(await fileExists(rolesDir))) {
    return [];
  }

  const files = (await fs.readdir(rolesDir))
    .filter((f) => f.endsWith(".tmdl"))
    .sort();
  const summaries: RoleSummary[] = [];

  for (const f of files) {
    const filePath = path.join(rolesDir, f);
    const content = await fs.readFile(filePath, "utf8");
    let roleName = path.basename(f, ".tmdl");
    const tablePermissions: Array<{ tableName: string; filterExpression: string }> =
      [];

    for (const line of content.split(/\r?\n/)) {
      const rMatch = line.match(/^role\s+(.+)$/);
      if (rMatch) {
        roleName = unquoteTmdlIdent(rMatch[1]);
      }
      const tpMatch = line.match(/^\ttablePermission\s+(.+?)(?:\s*=\s*(.*))?$/);
      if (tpMatch) {
        tablePermissions.push({
          tableName: unquoteTmdlIdent(tpMatch[1]),
          filterExpression: (tpMatch[2] ?? "").trim(),
        });
      }
    }

    summaries.push({ roleName, filePath, tablePermissions });
  }

  return summaries;
}

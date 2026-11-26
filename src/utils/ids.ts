import crypto from "node:crypto";

const TMDL_RESERVED_WORDS = new Set([
  "database",
  "model",
  "table",
  "column",
  "measure",
  "partition",
  "relationship",
  "expression",
  "role",
  "culture",
  "perspective",
  "hierarchy",
  "level",
  "annotation",
  "ref",
  "true",
  "false",
  "m",
  "calculated",
  "import",
  "directQuery",
  "dual",
]);

export function newGuid(): string {
  return crypto.randomUUID();
}

export function newPbiId(): string {
  return crypto.randomBytes(10).toString("hex");
}

/**
 * Quotes an identifier according to TMDL rules:
 * Identifiers with spaces, symbols, leading digits, or reserved words must be wrapped in single quotes.
 */
export function quoteTmdlIdent(name: string): string {
  const needsQuotes =
    !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ||
    TMDL_RESERVED_WORDS.has(name.toLowerCase());
  if (!needsQuotes) {
    return name;
  }
  return `'${name.replace(/'/g, "''")}'`;
}

export function unquoteTmdlIdent(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

/**
 * Formats a table.column reference for relationships.tmdl (e.g. Sales.'Product Key').
 */
export function formatTmdlColumnRef(table: string, column: string): string {
  return `${quoteTmdlIdent(table)}.${quoteTmdlIdent(column)}`;
}

/**
 * Sanitizes a name for safe cross-platform filenames (Windows + macOS + Linux).
 */
export function safeFileName(name: string): string {
  return name.replace(/[<>:"/\\|?*\x00-\x1F]/g, "_").trim();
}

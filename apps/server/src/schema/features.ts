import type { EngineId, SchemaFeatures } from "@dpilot/shared";

type Version = readonly [number, number, number];

/** Reads the first dotted number in strings like "11.8.2-MariaDB-ubu2404" or "18.1 (Debian)". */
function parseVersion(engine: EngineId, text: string): Version | null {
  const cleaned = engine === "mariadb" ? text.replace(/^5\.5\.5-/, "") : text;
  const match = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(cleaned);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)];
}

function atLeast(version: Version | null, major: number, minor = 0, patch = 0): boolean {
  if (!version) return false;
  const [a, b, c] = version;
  if (a !== major) return a > major;
  if (b !== minor) return b > minor;
  return c >= patch;
}

export function schemaFeatures(engine: EngineId, serverVersion: string): SchemaFeatures {
  const version = parseVersion(engine, serverVersion);
  switch (engine) {
    case "mysql":
      return {
        columnPosition: true,
        checks: atLeast(version, 8, 0, 16),
        renameColumn: atLeast(version, 8),
        virtualGenerated: atLeast(version, 5, 7),
        nullsNotDistinct: false,
        dropDatabaseForce: false,
      };
    case "mariadb":
      return {
        columnPosition: true,
        checks: atLeast(version, 10, 2),
        renameColumn: atLeast(version, 10, 5),
        virtualGenerated: atLeast(version, 10, 2),
        nullsNotDistinct: false,
        dropDatabaseForce: false,
      };
    case "postgres":
      return {
        columnPosition: false,
        checks: true,
        renameColumn: true,
        virtualGenerated: atLeast(version, 18),
        nullsNotDistinct: atLeast(version, 15),
        dropDatabaseForce: atLeast(version, 13),
      };
  }
}

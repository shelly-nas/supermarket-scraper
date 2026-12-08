import { readFileSync } from "fs";
import path from "path";

/**
 * The release that runs, for /api/health and the version in the web menu. A
 * deploy passes the release (1.2.3) as APP_VERSION, or before the first release
 * the commit, shortened here to 7 characters; locally it is package.json's.
 */
export function appVersion(value: string | undefined, fallback: string): string {
  const version = value?.trim();
  if (!version) return fallback;
  return /^[0-9a-f]{40}$/i.test(version) ? version.slice(0, 7) : version;
}

function packageVersion(): string {
  try {
    return JSON.parse(readFileSync(path.join(__dirname, "..", "..", "package.json"), "utf8")).version;
  } catch {
    return "unknown";
  }
}

export const VERSION = appVersion(process.env.APP_VERSION, packageVersion());

/** The scheduler starts runs against the live sites; SCHEDULER_ENABLED=false leaves it off (tests). */
export const schedulerEnabled = (value: string | undefined): boolean => value !== "false";

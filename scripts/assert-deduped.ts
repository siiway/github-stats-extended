import fs from "fs";

// Packages held at a single version by an override in the root package.json.
// Keep in sync with that block:
// fails if a duplicate returns, or if the package is gone and the entry is stale.
const SINGLE_VERSION: Array<string> = [
  "lightningcss",
  "jsdoc-type-pratt-parser",
];

const lockfile = fs.readFileSync("bun.lock", "utf8").split("\n");

/**
 * Collects every version a package is locked at, read from the lockfile's
 * package entries (`"name": ["name@version", ...]`).
 *
 * @param name package name to look for
 * @returns the distinct locked versions
 */
function lockedVersions(name: string): Set<string> {
  const entry = /^\s*"[^"]+": \["([^"]+)"/;
  const versions = new Set<string>();

  for (const line of lockfile) {
    const spec = entry.exec(line)?.[1];
    const at = spec?.lastIndexOf("@") ?? -1;
    if (!spec || at <= 0) continue;

    if (spec.slice(0, at) === name) {
      versions.add(spec.slice(at + 1));
    }
  }

  return versions;
}

let failed = false;

for (const name of SINGLE_VERSION) {
  const versions = lockedVersions(name);

  if (versions.size === 0) {
    failed = true;
    console.error(
      `${name} is no longer in bun.lock. Drop it from SINGLE_VERSION in ${import.meta.filename}, along with any override it has in the root package.json.`,
    );
  } else if (versions.size > 1) {
    failed = true;
    console.error(
      `${name} resolved to ${versions.size} versions: ${[...versions].join(", ")}. Update its override in the root package.json, or drop the override if upstream no longer needs it.`,
    );
  }
}

process.exit(failed ? 1 : 0);

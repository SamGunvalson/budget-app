// Small JSON files in the data volume:
//   gmail-token.json — Google refresh token (owner read/write only)
//   state.json       — Gmail history position and last successful poll
// Writes go to a temp file first, then rename, so a crash never leaves half a file.

import { chmodSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw new Error(`Could not read ${path}: ${err.message}`);
  }
}

function writeJson(path, value) {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}

export function createStore(dataDir) {
  const tokenPath = join(dataDir, "gmail-token.json");
  const statePath = join(dataDir, "state.json");
  const ensureDir = () => mkdirSync(dataDir, { recursive: true, mode: 0o700 });

  return {
    tokenPath,
    loadToken() {
      const token = readJson(tokenPath);
      if (token && (statSync(tokenPath).mode & 0o077) !== 0) {
        chmodSync(tokenPath, 0o600);
      }
      return token?.refresh_token ? token : null;
    },
    saveToken(token) {
      ensureDir();
      writeJson(tokenPath, {
        refresh_token: token.refresh_token,
        scope: token.scope,
        obtained_at: new Date().toISOString(),
      });
    },
    loadState() {
      return readJson(statePath) ?? {};
    },
    saveState(state) {
      ensureDir();
      writeJson(statePath, state);
    },
  };
}

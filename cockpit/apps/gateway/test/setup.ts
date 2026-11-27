// Préchargé par bun test (bunfig.toml) : base SQLite et cells.json de test hors du dépôt.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.COCKPIT_DATA_DIR ??= mkdtempSync(join(tmpdir(), "cockpit-test-"));
process.env.COCKPIT_CELLS_FILE ??= join(process.env.COCKPIT_DATA_DIR, "cells.json");

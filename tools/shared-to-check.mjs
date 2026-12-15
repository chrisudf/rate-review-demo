// Which entries of the shared reference rate tables were made before a recorded move of
// their lender's variable rates: what the page marks "check" for that reason. Printed as
// JSON for the weekly notification (rates/notify.py --shared).
//
//   node tools/shared-to-check.mjs              # reads site/data
//   node tools/shared-to-check.mjs some/folder  # rates.json and the shared files in there
//
// It uses the page's own code, so the notification and the page always agree.
import { readFileSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sharedReferences, sharedToCheck } from "../site/compare.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const folder = process.argv[2] ? resolve(process.argv[2]) : join(here, "..", "site", "data");
// A shared file that is missing or broken counts as empty, as on the page.
const read = (name, parse) => {
  try {
    return parse(readFileSync(join(folder, name), "utf8"));
  } catch {
    return null;
  }
};

const data = JSON.parse(readFileSync(join(folder, "rates.json"), "utf8"));
const brands = [...new Set((data.rows ?? []).map((row) => row.brand))];
const shared = sharedReferences(read("reference-rates.json", JSON.parse)?.lenders, read("reference-rates.csv", String), brands);
process.stdout.write(`${JSON.stringify(sharedToCheck(data.moves, shared), null, 2)}\n`);

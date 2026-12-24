#!/usr/bin/env node
// Owner/Claude: member review from the files (no server needed). node scripts/member-review.mjs [hours=24] [book]
import { join, dirname } from "node:path"; import { fileURLToPath } from "node:url";
import { memberReview } from "../local-host/member-review.mjs";
import { createAgreements } from "../local-host/member-agreement.mjs";
const dataDir = join(dirname(fileURLToPath(import.meta.url)), "../../desktop-local");
const [hours = "24", only] = process.argv.slice(2);
const agreements = createAgreements({ file: join(dataDir, "agreements.json") }); await agreements.ready;
const out = memberReview({ dataDir, agreements, hours: Number(hours) || 24 }).filter((m) => !only || m.book === only);
console.log(JSON.stringify(out, null, 1));

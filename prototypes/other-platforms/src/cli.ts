// Lowers stories into the intermediate form and reports how portable they are.
//
//   npx tsx prototypes/other-platforms/src/cli.ts <story folder or .squiffy file>... [--json] [--summary]
//
// --json prints the intermediate form of the (first) story; --summary prints one line per story,
// for running over a lot of them.

import * as fs from "fs";
import { compile } from "squiffy-compiler";
import { findStory } from "squiffy-compiler/node";
import { compileSettings } from "../../../cli/dist/file-packager.js";
import { lower } from "./lower.js";
import { formatReport, report } from "./report.js";

const args = process.argv.slice(2);
const json = args.includes("--json");
const summary = args.includes("--summary");
const inputs = args.filter(a => !a.startsWith("--"));

const totals = { stories: 0, failed: 0, groups: [0, 0, 0] };
const unsupported: Record<string, number> = {};

for (const input of inputs) {
    let story;
    try {
        const onDisk = await findStory(input);
        const result = await compile({ ...compileSettings(onDisk, fs.readFileSync(onDisk.mainFile, "utf8")), onWarning: () => {} });
        if (!result.success) {
            totals.failed++;
            if (!summary) console.log(`${input}: doesn't compile`);
            continue;
        }
        story = lower(result);
    }
    catch (e) {
        totals.failed++;
        if (!summary) console.log(`${input}: ${(e as Error).message}`);
        continue;
    }

    if (json) {
        console.log(JSON.stringify(story, null, 2));
        break;
    }
    const r = report(story);
    totals.stories++;
    totals.groups[r.group]++;
    for (const [key, n] of Object.entries(r.unsupported)) {
        // Stories, not occurrences
        unsupported[key] = (unsupported[key] ?? 0) + (n ? 1 : 0);
    }
    if (summary) {
        console.log(`${r.group}\t${r.counts[0]}/${r.counts[1]}/${r.counts[2]}\t${input}`);
    }
    else {
        console.log(formatReport(input, r));
        console.log();
    }
}

if (inputs.length > 1 && !json) {
    console.log(`\n${totals.stories} stories: ${totals.groups[0]} in group 0, ${totals.groups[1]} in group 1, ${totals.groups[2]} in group 2; ${totals.failed} didn't compile`);
    const entries = Object.entries(unsupported).sort((a, b) => b[1] - a[1]).slice(0, 30);
    if (entries.length) {
        console.log("What puts stories in group 2 (number of stories):");
        for (const [key, n] of entries) console.log(`  ${n} × ${key}`);
    }
}

// Runs the portability check over a folder of Squiffy 5 .squiffy files (converted to Squiffy 7's
// syntax first, as --convert-v5 does, but with Squiffy 6's setter rules), and prints totals only.
//
//   npx tsx prototypes/other-platforms/src/corpus.ts <folder> [--limit n] [--min-lines n]

import * as fs from "fs";
import * as path from "path";
import { compile, convertV5Syntax } from "squiffy-compiler";
import { lower } from "./lower.js";
import { report, type Group } from "./report.js";

const args = process.argv.slice(2);
const folder = args[0];
const option = (name: string, fallback: number) => {
    const i = args.indexOf(name);
    return i >= 0 ? parseInt(args[i + 1]) : fallback;
};
const limit = option("--limit", Infinity);
const minLines = option("--min-lines", 15);

const files = fs.readdirSync(folder).filter(f => f.endsWith(".squiffy")).sort();
const seen = new Set<string>();
const groups: Record<Group, number> = { 0: 0, 1: 0, 2: 0 };
const sectionGroups: Record<Group, number> = { 0: 0, 1: 0, 2: 0 };
// Stories in group 2 with only this one kind of problem: what would move the most stories
const onlyProblem: Record<string, number> = {};
const anyProblem: Record<string, number> = {};
const dropped: Record<string, number> = {};
let failed = 0;
let stories = 0;

for (const file of files) {
    if (stories >= limit) break;
    const text = fs.readFileSync(path.join(folder, file), "utf8");
    if (text.split("\n").length < minLines || seen.has(text)) continue;
    seen.add(text);
    let r;
    try {
        const converted = convertV5Syntax(text).script;
        const result = await compile({ scriptBaseFilename: file, script: converted, expressions: false, onWarning: () => {} });
        if (!result.success) {
            failed++;
            continue;
        }
        r = report(lower(result));
    }
    catch {
        failed++;
        continue;
    }
    stories++;
    groups[r.group]++;
    for (const s of r.sections) sectionGroups[s.group]++;
    const kinds = new Set(Object.keys(r.unsupported));
    for (const k of kinds) anyProblem[k] = (anyProblem[k] ?? 0) + 1;
    if (kinds.size == 1) {
        const [k] = kinds;
        onlyProblem[k] = (onlyProblem[k] ?? 0) + 1;
    }
    for (const k of new Set(Object.keys(r.dropped).map(k => k.replace(/ \(.*\)/, "")))) dropped[k] = (dropped[k] ?? 0) + 1;
}

const pct = (n: number, of: number) => `${(100 * n / of).toFixed(1)}%`;
const top = (t: Record<string, number>, n = 25) => Object.entries(t).sort((a, b) => b[1] - a[1]).slice(0, n);
console.log(`${stories} distinct stories with ≥${minLines} lines (${failed} more didn't compile)`);
for (const g of [0, 1, 2] as Group[]) console.log(`  group ${g}: ${groups[g]} (${pct(groups[g], stories)})`);
const sectionTotal = sectionGroups[0] + sectionGroups[1] + sectionGroups[2];
console.log(`sections and passages: ${sectionTotal}`);
for (const g of [0, 1, 2] as Group[]) console.log(`  group ${g}: ${sectionGroups[g]} (${pct(sectionGroups[g], sectionTotal)})`);
console.log("\nStories with each problem:");
for (const [k, n] of top(anyProblem)) console.log(`  ${n} (${pct(n, stories)})  ${k}`);
console.log("\nStories in group 2 with only this problem:");
for (const [k, n] of top(onlyProblem, 15)) console.log(`  ${n}  ${k}`);
console.log("\nStories with something left out:");
for (const [k, n] of top(dropped, 15)) console.log(`  ${n} (${pct(n, stories)})  ${k}`);

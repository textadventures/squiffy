// compare.ts over a folder of Squiffy 5 .squiffy files, converted to Squiffy 7's syntax first:
// how often the interpreter plays them as the runtime does, and what differs when it doesn't.
// Prints totals, and with --examples, the first few differences of each kind.
//
//   npx tsx prototypes/other-platforms/src/compare-corpus.ts <folder> <scratch folder> [--limit n] [--runs n] [--examples n]

import * as fs from "fs";
import * as path from "path";
import { convertV5Syntax } from "squiffy-compiler";
import { compareRun, loadBoth, type RunResult } from "./compare.js";
import { lower } from "./lower.js";
import { report } from "./report.js";

const args = process.argv.slice(2);
const [folder, scratch] = args;
const option = (name: string, fallback: number) => {
    const i = args.indexOf(name);
    return i >= 0 ? parseInt(args[i + 1]) : fallback;
};
const limit = option("--limit", 200);
const runs = option("--runs", 3);
const examples = option("--examples", 0);
const offset = option("--offset", 0);
fs.mkdirSync(scratch, { recursive: true });

const files = fs.readdirSync(folder).filter(f => f.endsWith(".squiffy")).sort().slice(offset);
const seen = new Set<string>();
const tally: Record<string, number> = {};
const storyTally: Record<string, number> = {};
const shown: Record<string, number> = {};
let stories = 0;
let steps = 0;

const key = (r: RunResult) => r.result == "different" ? `different: ${r.what}` : r.result == "unsupported" ? `unsupported: ${r.reason}` : r.result;

for (const file of files) {
    if (stories >= limit) break;
    const text = fs.readFileSync(path.join(folder, file), "utf8");
    if (text.split("\n").length < 15 || seen.has(text)) continue;
    seen.add(text);
    const converted = convertV5Syntax(text).script;
    const mainFile = path.join(scratch, file);
    fs.writeFileSync(mainFile, converted);
    let loaded;
    try {
        loaded = await loadBoth({ mainFile, expressions: false });
    }
    catch {
        continue;
    }
    if (!loaded || report(lower(loaded.compiled)).group == 2) continue;
    stories++;
    // The story's worst result: different, then error, then unsupported, then the same
    let worst = "same";
    for (let seed = 1; seed <= runs; seed++) {
        const r = await compareRun(loaded.playable, loaded.compiled, seed, 40);
        steps += r.steps;
        const k = key(r);
        tally[k] = (tally[k] ?? 0) + 1;
        const rank = (s: string) => s.startsWith("different") ? 3 : s.startsWith("error") ? 2 : s.startsWith("unsupported") ? 1 : 0;
        if (rank(k) > rank(worst)) worst = k;
        if (examples && r.result != "same" && (shown[k] ?? 0) < examples) {
            shown[k] = (shown[k] ?? 0) + 1;
            console.log(`--- ${file} seed ${seed}: ${k} at step ${r.steps}`);
            if (r.result == "different") {
                console.log("runtime:     " + JSON.stringify(r.expected).substring(0, 600));
                console.log("interpreter: " + JSON.stringify(r.actual).substring(0, 600));
            }
            else if (r.result == "error") console.log(r.message.substring(0, 600));
        }
    }
    storyTally[worst] = (storyTally[worst] ?? 0) + 1;
    fs.rmSync(mainFile);
}

const sorted = (t: Record<string, number>) => Object.entries(t).sort((a, b) => b[1] - a[1]);
console.log(`\n${stories} stories in groups 0 and 1, ${runs} runs each, ${steps} steps compared`);
console.log("Runs:");
for (const [k, n] of sorted(tally)) console.log(`  ${n}  ${k}`);
console.log("Stories, by their worst run:");
for (const [k, n] of sorted(storyTally)) console.log(`  ${n}  ${k}`);

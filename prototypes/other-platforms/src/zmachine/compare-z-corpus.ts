// compare-z.ts over a folder of Squiffy 5 .squiffy files, converted to Squiffy 7's syntax first:
// how many build for the Z-machine, and how many of those play as the interpreter does.
//
//   npx tsx prototypes/other-platforms/src/zmachine/compare-z-corpus.ts <folder> <scratch folder> [--limit n] [--examples n]

import * as fs from "fs";
import * as path from "path";
import { compile, convertV5Syntax } from "squiffy-compiler";
import { lower } from "../lower.js";
import { report } from "../report.js";
import { buildStoryZ5 } from "./build.js";
import { compareRun } from "./compare-z.js";
import { NotSupported } from "./emit.js";

const args = process.argv.slice(2);
const [folder, scratch] = args;
const option = (name: string, fallback: number) => {
    const i = args.indexOf(name);
    return i >= 0 ? parseInt(args[i + 1]) : fallback;
};
const limit = option("--limit", 100);
const examples = option("--examples", 0);
fs.mkdirSync(scratch, { recursive: true });

const tally: Record<string, number> = {};
const shown: Record<string, number> = {};
const seen = new Set<string>();
let stories = 0;
let bytes = 0;
const count = (key: string) => tally[key] = (tally[key] ?? 0) + 1;

for (const file of fs.readdirSync(folder).filter(f => f.endsWith(".squiffy")).sort()) {
    if (stories >= limit) break;
    const text = fs.readFileSync(path.join(folder, file), "utf8");
    if (text.split("\n").length < 15 || seen.has(text)) continue;
    seen.add(text);
    let story;
    try {
        const result = await compile({ scriptBaseFilename: file, script: convertV5Syntax(text).script, expressions: false, onWarning: () => {} });
        if (!result.success) continue;
        story = lower(result);
    }
    catch {
        continue;
    }
    if (report(story).group == 2) continue;
    stories++;
    let z5: string;
    try {
        z5 = buildStoryZ5(story, "story", scratch, "inform", true);
        bytes += fs.statSync(z5).size;
    }
    catch (e) {
        const err = e as Error & { stdout?: Buffer };
        const key = e instanceof NotSupported ? `can't build: ${err.message}` : "Inform error";
        count(key);
        if (examples && (shown[key] = (shown[key] ?? 0) + 1) <= examples) {
            console.log(`--- ${file}: ${key}`);
            if (!(e instanceof NotSupported)) console.log((err.stdout?.toString() ?? err.message).split("\n").filter(l => /Error/.test(l)).slice(0, 3).join("\n"));
        }
        continue;
    }
    const r = await compareRun(story, z5, 1, 30);
    const key = r.result == "different" ? "different" : r.result == "stopped" ? `stopped: ${r.reason}` : "same";
    count(key);
    if (examples && r.result == "different" && (shown[key] = (shown[key] ?? 0) + 1) <= examples) {
        console.log(`--- ${file}: different at step ${r.steps}`);
        console.log(`  interpreter: ${r.expected.substring(0, 400)}`);
        console.log(`  z-machine:   ${r.actual.substring(0, 400)}`);
    }
}

console.log(`\n${stories} stories in groups 0 and 1 (average .z5 ${Math.round(bytes / Math.max(1, stories) / 1024)} KB)`);
for (const [k, n] of Object.entries(tally).sort((a, b) => b[1] - a[1])) console.log(`  ${n}  ${k}`);

// Plays a story's .z5 in dfrotz and in the prototype's interpreter (which plays as the runtime
// does: see ../compare.ts) side by side, choosing the same random links, and reports the first
// step where the text differs.
//
//   npx tsx prototypes/other-platforms/src/zmachine/compare-z.ts <story folder or .squiffy file> <scratch folder> [--runs n] [--steps n]

import { spawn, type ChildProcessWithoutNullStreams } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { compile } from "squiffy-compiler";
import { findStory } from "squiffy-compiler/node";
import { compileSettings } from "../../../../cli/dist/file-packager.js";
import { seededRandom } from "../../../../cli/dist/play.js";
import { Interpreter, Unsupported } from "../interpreter.js";
import type { Story } from "../ir.js";
import { lower } from "../lower.js";
import { buildZ5 } from "./build.js";

const TYPOGRAPHIC: Record<string, string> = { "‘": "'", "’": "'", "“": "\"", "”": "\"", "–": "-", "—": "--", "…": "...", " ": " " };

TYPOGRAPHIC["\u2022"] = "*";

const normalise = (text: string) => [...text].map(c => TYPOGRAPHIC[c] ?? c).join("").replace(/\s+/g, " ").replace(/- /g, "-").trim();

// Both show links in [brackets], but the interpreter (as --play) leaves them out for a link that
// can't be clicked yet, so they're taken out of both
const unbracket = (text: string) => text.replace(/\[([^\]]*)\]/g, "$1");

// The interpreter's text as the Z-machine shows it: no text boxes or images. (A testing build
// shows the links at the end of the text, which a story build leaves for the list of choices.)
const fromInterpreter = (text: string) => normalise(unbracket(text.replace(/\[(text box for|image:) [^\]]*\]/g, "")));

// The Z-machine's text without the choice the player made before it (which dfrotz shows after
// the prompt again), and its pauses and pictures. dfrotz wraps lines after a hyphen as well as at
// spaces.
const fromZ = (text: string) => normalise(unbracket(text.replace(/^\s*(> )*\d*\s*\n/, "").replace(/-\n/g, "-").replace(/ \[more\]/g, "")
    .replace(/\[Picture: [^\]]*\]/g, "")));

class Frotz {
    private output = "";
    private exited = false;
    private readonly proc: ChildProcessWithoutNullStreams;

    constructor(z5: string) {
        // A tall screen, as dfrotz can add blank lines where a screenful ends
        // In the story's build folder, so that a SAVE the comparison makes by mistake goes there
        this.proc = spawn("dfrotz", ["-m", "-q", "-w", "2000", "-h", "5000", z5], { cwd: path.dirname(z5) });
        this.proc.stdout.on("data", d => this.output += d.toString());
        this.proc.on("exit", () => this.exited = true);
        this.proc.stdin.on("error", () => {});
    }

    // What it writes until it's waiting for input: a choice (">"), a text box ("...: ") or a key
    async read(): Promise<{ text: string; waiting: "choice" | "input" | "key" | "end" | "exited"; menu?: string[] }> {
        for (let quiet = 0, last = -1; quiet < 40 && !this.exited; quiet++) {
            await new Promise(r => setTimeout(r, 15));
            if (this.output.length != last) {
                last = this.output.length;
                quiet = 0;
            }
            if (/(^|\n)> $/.test(this.output) || /: $/.test(this.output) || /\[more\]$/.test(this.output) || /play again\.\s*$/.test(this.output)) break;
        }
        const text = this.output;
        this.output = "";
        if (process.env.DEBUG_Z) console.error(JSON.stringify(text));
        if (this.exited) return { text, waiting: "exited" };
        if (/(^|\n)> $/.test(text)) {
            // The list of choices, and the hint the first time, before the prompt
            const lines = text.slice(0, -2).replace(/\n\((Press|Type) [^)]*\)\n?$/, "\n").split("\n");
            while (lines.length && lines[lines.length - 1].trim() == "") lines.pop();
            const menu: string[] = [];
            while (lines.length && /^\d+\.( |$)/.test(lines[lines.length - 1])) menu.unshift(lines.pop()!.replace(/^\d+\. ?/, ""));
            return { text: lines.join("\n"), waiting: "choice", menu };
        }
        // dfrotz shows the line so far while it waits for a key, and all of it again afterwards
        if (/\[more\]$/.test(text)) return { text: text.replace(/[^\n]*\[more\]$/, ""), waiting: "key" };
        if (/play again\.\s*$/.test(text)) return { text: text.replace(/The end\.[^]*$/, ""), waiting: "end" };
        // A text box: its prompt is the last line
        return { text: text.replace(/[^\n]*: $/, ""), waiting: "input" };
    }

    send(line: string) {
        if (process.env.DEBUG_Z) console.error("SEND " + JSON.stringify(line));
        this.proc.stdin.write(line + "\n");
    }

    close() {
        this.proc.kill();
    }
}

export type Result = { result: "same" | "stopped"; steps: number; reason?: string } | { result: "different"; steps: number; expected: string; actual: string; choices: string[] };

export async function compareRun(story: Story, z5: string, seed: number, maxSteps: number): Promise<Result> {
    const interpreter = new Interpreter(story, seededRandom(seed));
    const pick = seededRandom(seed + 7919);
    const frotz = new Frotz(z5);
    const chosen: string[] = [];
    try {
        // Every text box gets the same answer
        const inputs = [...JSON.stringify(story).matchAll(/"k":"input","attribute":"((?:[^"\\]|\\.)*)"/g)].map(m => JSON.parse(`"${m[1]}"`) as string);
        for (const attribute of inputs) interpreter.setInput(attribute, "Sam");

        let mine = interpreter.begin().text;
        let waitingForContinue = false;
        // The Z-machine's choices, kept over a "continue", which isn't a step there
        let menu: string[] = [];
        for (let steps = 0; ; steps++) {
            // The Z-machine's text for this step, answering text boxes and pauses as they come
            let zText = "";
            let waiting = "choice";
            for (let answers = 0; !waitingForContinue; answers++) {
                if (answers > 20) return { result: "stopped", steps, reason: "the Z-machine kept asking for input" };
                const out = await frotz.read();
                if (out.waiting == "exited") return { result: "stopped", steps, reason: `the Z-machine stopped: ${normalise(out.text).slice(-120)}` };
                zText += out.text;
                waiting = out.waiting;
                menu = out.menu ?? [];
                if (waiting == "input") frotz.send("sam");
                else if (waiting == "key") frotz.send("");
                else break;
            }
            waitingForContinue = false;
            if (fromZ(zText) != fromInterpreter(mine)) {
                return { result: "different", steps, expected: fromInterpreter(mine), actual: fromZ(zText), choices: chosen };
            }
            const choices = interpreter.choices().filter(c => !c.text.startsWith("Press Enter in the text box"));
            if (!choices.length || waiting == "end" || steps >= maxSteps) return { result: "same", steps };
            const choice = choices[Math.floor(pick() * choices.length)];
            chosen.push(choice.text);
            if (choice.continue) {
                // On the Z-machine it was a pause, which has been answered already
                interpreter.choose(choice.number);
                steps--;
                mine = "";
                waitingForContinue = true;
                continue;
            }
            // The Z-machine's choices are numbered afresh each time: find this one by its text
            const asInterpreter = (text: string) => normalise(text.replace(/\[Picture: /g, "[image: "));
            const number = menu.findIndex(text => asInterpreter(text) == normalise(choice.text)) + 1;
            if (!number) return { result: "different", steps, expected: `a choice "${choice.text}"`, actual: `choices ${menu.map(m => `"${m}"`).join(", ")}`, choices: chosen };
            frotz.send(String(number));
            mine = interpreter.choose(choice.number).text;
        }
    }
    catch (e) {
        if (e instanceof Unsupported) return { result: "stopped", steps: chosen.length, reason: e.message };
        throw e;
    }
    finally {
        frotz.close();
    }
}

if (import.meta.url == `file://${process.argv[1]}`) {
    const args = process.argv.slice(2);
    const option = (name: string, fallback: number) => {
        const i = args.indexOf(name);
        return i >= 0 ? parseInt(args[i + 1]) : fallback;
    };
    const [input, scratch] = args.filter((a, i) => !a.startsWith("--") && !["--runs", "--steps"].includes(args[i - 1]));
    const onDisk = await findStory(input);
    const compiled = await compile({ ...compileSettings(onDisk, fs.readFileSync(onDisk.mainFile, "utf8")), onWarning: () => {} });
    if (!compiled.success) throw new Error("doesn't compile");
    const story = lower(compiled);
    const z5 = await buildZ5(input, scratch, "inform", true);
    for (let seed = 1; seed <= option("--runs", 5); seed++) {
        const r = await compareRun(story, z5, seed, option("--steps", 40));
        if (r.result == "different") {
            console.log(`seed ${seed}: different at step ${r.steps}, after ${r.choices.map(c => `"${c}"`).join(", ") || "starting"}`);
            console.log(`  interpreter: ${r.expected}`);
            console.log(`  z-machine:   ${r.actual}`);
        }
        else console.log(`seed ${seed}: ${r.result == "same" ? `same for ${r.steps} steps` : `stopped at step ${r.steps}: ${r.reason}`}`);
    }
}

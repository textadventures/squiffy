// Plays a story in the real runtime (in jsdom, with --play's StoryPlayer) and in the interpreter
// side by side, clicking the same links, and reports the first place they differ: the sections
// and passages shown, the text, the attributes or the choices. Where they differ, the form or the
// interpreter is missing something.
//
//   npx tsx prototypes/other-platforms/src/compare.ts <story folder or .squiffy file>... [--runs n] [--steps n] [--verbose]

import * as fs from "fs";
import { compile, type CompileSuccess } from "squiffy-compiler";
import { findStory, type StoryOnDisk } from "squiffy-compiler/node";
import { compileSettings } from "../../../cli/dist/file-packager.js";
import { loadPlayableStory, seededRandom, StoryPlayer, type PlayableStory, type PlayStep } from "../../../cli/dist/play.js";
import { Interpreter, Unsupported, type Choice, type Step } from "./interpreter.js";
import { lower } from "./lower.js";

export type RunResult =
    | { result: "same"; steps: number }
    | { result: "unsupported"; steps: number; reason: string }
    | { result: "different"; steps: number; what: string; expected: unknown; actual: unknown; choices: string[] }
    | { result: "error"; steps: number; message: string; choices: string[] };

const normalise = (text: string) => text.replace(/\s+/g, " ").trim();

const stable = (value: unknown): string => JSON.stringify(value, (_, v) =>
    v && typeof v == "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v);

function compareStep(real: PlayStep, mine: Step): { what: string; expected: unknown; actual: unknown } | null {
    const went = (w: { section: string; passage?: string }[]) => w.map(x => x.passage === undefined ? x.section : `${x.section}/${x.passage}`);
    if (stable(went(real.went)) != stable(went(mine.went))) return { what: "went", expected: went(real.went), actual: went(mine.went) };
    if (normalise(real.text) != normalise(mine.text)) return { what: "text", expected: real.text, actual: mine.text };
    return null;
}

const describeChoices = (choices: { text: string; section?: string; passage?: string }[]) =>
    choices.map(c => `${c.text} -> ${c.section !== undefined ? `section ${c.section}` : c.passage !== undefined ? `passage ${c.passage}` : "?"}`);

export async function compareRun(playable: PlayableStory, compiled: CompileSuccess, seed: number, maxSteps: number): Promise<RunResult> {
    const story = lower(compiled);
    const interpreter = new Interpreter(story, seededRandom(seed));
    const pick = seededRandom(seed + 7919);
    // The same text in every text box, on both sides
    const inputs = Object.fromEntries([...JSON.stringify(story).matchAll(/"k":"input","attribute":"((?:[^"\\]|\\.)*)"/g)].map(m => [JSON.parse(`"${m[1]}"`), "Sam"]));
    for (const attribute of Object.keys(inputs)) interpreter.setInput(attribute, "Sam");
    const { player, step: first, stopped } = await StoryPlayer.open(playable, { seed, stepAttributes: true, inputs });
    const chosen: string[] = [];
    let steps = 0;
    try {
        if (stopped || !first) return { result: "error", steps, message: stopped ?? "didn't start", choices: chosen };
        let real: PlayStep = first;
        let mine: Step;
        try {
            mine = interpreter.begin();
        }
        catch (e) {
            if (e instanceof Unsupported) return { result: "unsupported", steps, reason: e.message };
            throw e;
        }
        for (;;) {
            const difference = compareStep(real, mine);
            if (difference) return { result: "different", steps, ...difference, choices: chosen };
            const attributes = stable(real.attributes), myAttributes = stable(interpreter.attributes());
            if (attributes != myAttributes) {
                return { result: "different", steps, what: "attributes", expected: real.attributes, actual: interpreter.attributes(), choices: chosen };
            }

            const realChoices = player.state().choices;
            const myChoices: Choice[] = interpreter.choices();
            const a = describeChoices(realChoices), b = describeChoices(myChoices);
            if (stable(a) != stable(b)) return { result: "different", steps, what: "choices", expected: a, actual: b, choices: chosen };
            const clickable = realChoices.filter(c => !c.needsInput);
            if (!clickable.length || steps >= maxSteps) return { result: "same", steps };

            const choice = clickable[Math.floor(pick() * clickable.length)];
            chosen.push(choice.text);
            steps++;
            // --play reads a choice as a link's text before its number, so a link called "2" would be
            // clicked for choice 2: choose by text, unless another link has the same text
            const unique = realChoices.filter(c => c.text == choice.text).length == 1;
            const result = await player.choose(unique ? choice.text : String(choice.number));
            if (!result.step) return { result: "error", steps, message: result.stopped ?? "couldn't click", choices: chosen };
            real = result.step;
            try {
                mine = interpreter.choose(choice.number);
            }
            catch (e) {
                if (e instanceof Unsupported) return { result: "unsupported", steps, reason: e.message };
                throw e;
            }
        }
    }
    catch (e) {
        return { result: "error", steps, message: (e as Error).stack ?? String(e), choices: chosen };
    }
    finally {
        player.close();
    }
}

export async function loadBoth(onDisk: StoryOnDisk, script?: string): Promise<{ playable: PlayableStory; compiled: CompileSuccess } | null> {
    const text = script ?? fs.readFileSync(onDisk.mainFile, "utf8");
    const compiled = await compile({ ...compileSettings(onDisk, text), onWarning: () => {} });
    if (!compiled.success) return null;
    const loaded = await loadPlayableStory(onDisk);
    if (!loaded.success) return null;
    return { playable: loaded.playable, compiled };
}

function formatResult(r: RunResult, verbose: boolean): string {
    switch (r.result) {
        case "same":
            return `same for ${r.steps} steps`;
        case "unsupported":
            return `stopped at step ${r.steps}: ${r.reason}`;
        case "error":
            return `error at step ${r.steps}: ${verbose ? r.message : r.message.split("\n")[0]}`;
        case "different": {
            const lines = [`different at step ${r.steps} (${r.what}), after ${r.choices.map(c => `"${c}"`).join(", ") || "starting"}`];
            const show = (v: unknown) => typeof v == "string" ? v : JSON.stringify(v, null, 1);
            lines.push("  runtime:     " + show(r.expected).split("\n").join("\n               "));
            lines.push("  interpreter: " + show(r.actual).split("\n").join("\n               "));
            return lines.join("\n");
        }
    }
}

if (import.meta.url == `file://${process.argv[1]}`) {
    const args = process.argv.slice(2);
    const option = (name: string, fallback: number) => {
        const i = args.indexOf(name);
        return i >= 0 ? parseInt(args[i + 1]) : fallback;
    };
    const runs = option("--runs", 5);
    const steps = option("--steps", 40);
    const verbose = args.includes("--verbose");
    const inputs = args.filter((a, i) => !a.startsWith("--") && !(i > 0 && ["--runs", "--steps"].includes(args[i - 1])));
    for (const input of inputs) {
        const loaded = await loadBoth(await findStory(input));
        if (!loaded) {
            console.log(`${input}: doesn't compile`);
            continue;
        }
        console.log(input);
        for (let seed = 1; seed <= runs; seed++) {
            console.log(`  seed ${seed}: ${formatResult(await compareRun(loaded.playable, loaded.compiled, seed, steps), verbose)}`);
        }
    }
}

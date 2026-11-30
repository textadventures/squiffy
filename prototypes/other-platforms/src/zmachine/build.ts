// Builds a Squiffy story into a Z-machine story file (.z5), with the Inform 6 compiler.
//
//   npx tsx prototypes/other-platforms/src/zmachine/build.ts <story folder or .squiffy file> [--out folder] [--inform path]
//
// Writes <name>.inf and <name>.z5 to the folder (by default the story's build folder). Play it
// with Frotz (frotz <name>.z5), or any other Z-machine interpreter.

import { execFileSync } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { compile } from "squiffy-compiler";
import { findStory } from "squiffy-compiler/node";
import { compileSettings } from "../../../../cli/dist/file-packager.js";
import type { Story } from "../ir.js";
import { lower } from "../lower.js";
import { emitInform, NotSupported } from "./emit.js";

export async function buildZ5(input: string, outFolder?: string, inform = "inform", testing = false): Promise<string> {
    const onDisk = await findStory(input);
    const result = await compile({ ...compileSettings(onDisk, fs.readFileSync(onDisk.mainFile, "utf8")), onWarning: () => {} });
    if (!result.success) throw new Error(`${input} doesn't compile`);
    return buildStoryZ5(lower(result), path.basename(onDisk.mainFile, ".squiffy"), outFolder ?? path.join(path.dirname(onDisk.mainFile), "build"), inform, testing);
}

export function buildStoryZ5(story: Story, base: string, folder: string, inform = "inform", testing = false): string {
    const source = emitInform(story, testing);
    fs.mkdirSync(folder, { recursive: true });
    const inf = path.join(folder, `${base}.inf`);
    const z5 = path.join(folder, `${base}.z5`);
    fs.writeFileSync(inf, source);
    // -v5: version 5; -~S: no strict-mode checks, which a story without the library doesn't need
    execFileSync(inform, ["-v5", "-~S", inf, z5], { stdio: ["ignore", "pipe", "pipe"] });
    return z5;
}

if (import.meta.url == `file://${process.argv[1]}`) {
    const args = process.argv.slice(2);
    const option = (name: string) => {
        const i = args.indexOf(name);
        return i >= 0 ? args[i + 1] : undefined;
    };
    const inputs = args.filter((a, i) => !a.startsWith("--") && !["--out", "--inform"].includes(args[i - 1]));
    for (const input of inputs) {
        try {
            const z5 = await buildZ5(input, option("--out"), option("--inform"));
            console.log(`${input}: ${z5} (${fs.statSync(z5).size.toLocaleString()} bytes)`);
        }
        catch (e) {
            const err = e as Error & { stdout?: Buffer; stderr?: Buffer };
            if (e instanceof NotSupported) console.log(`${input}: can't build yet: ${err.message}`);
            else console.log(`${input}: ${err.message}\n${err.stdout?.toString() ?? ""}${err.stderr?.toString() ?? ""}`);
        }
    }
}

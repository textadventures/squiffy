// Builds a Squiffy story into a Z-machine story file (.z5), with the Inform 6 compiler.
//
//   npx tsx prototypes/other-platforms/src/zmachine/build.ts <story folder or .squiffy file> [--out folder] [--inform path]
//       [--c64 <Ozmoo folder>]
//
// Writes <name>.inf and <name>.z5 to the folder (by default the story's build folder). Play it
// with Frotz (frotz <name>.z5), or any other Z-machine interpreter.
//
// --c64 builds it with smaller tables, to fit a C64, and makes a C64 disk image of it with Ozmoo
// (https://github.com/johanberntsson/ozmoo, which needs Ruby, acme and exomizer):
// c64_<name>.d64. Play it in VICE (x64sc c64_<name>.d64) or on a real C64.

import { execFileSync } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { compile } from "squiffy-compiler";
import { findStory } from "squiffy-compiler/node";
import { compileSettings } from "../../../../cli/dist/file-packager.js";
import type { Story } from "../ir.js";
import { lower } from "../lower.js";
import { emitInform, NotSupported } from "./emit.js";

export async function buildZ5(input: string, outFolder?: string, inform = "inform", testing = false, c64 = false): Promise<string> {
    const onDisk = await findStory(input);
    const result = await compile({ ...compileSettings(onDisk, fs.readFileSync(onDisk.mainFile, "utf8")), onWarning: () => {} });
    if (!result.success) throw new Error(`${input} doesn't compile`);
    return buildStoryZ5(lower(result), path.basename(onDisk.mainFile, ".squiffy"), outFolder ?? path.join(path.dirname(onDisk.mainFile), "build"), inform, testing, c64);
}

export function buildStoryZ5(story: Story, base: string, folder: string, inform = "inform", testing = false, c64 = false): string {
    const source = emitInform(story, testing, c64);
    fs.mkdirSync(folder, { recursive: true });
    const inf = path.join(folder, `${base}.inf`);
    const z5 = path.join(folder, `${base}.z5`);
    fs.writeFileSync(inf, source);
    // -v5: version 5; -~S: no strict-mode checks, which a story without the library doesn't need
    execFileSync(inform, ["-v5", "-~S", inf, z5], { stdio: ["ignore", "pipe", "pipe"] });
    return z5;
}

// The dynamic memory a .z5 needs: everything below its static memory, whose address is in the header
export const dynamicMemory = (z5: string) => {
    const header = fs.readFileSync(z5);
    return header[14] * 256 + header[15];
};

// A C64 disk image of a .z5, made by Ozmoo's make.rb, in the .z5's folder. Its .ozmoorc there
// points Ozmoo at the acme and exomizer on the PATH, rather than its own build of exomizer.
export function buildD64(z5: string, ozmoo: string): string {
    const folder = path.dirname(z5);
    fs.writeFileSync(path.join(folder, ".ozmoorc"), "EXOMIZER = exomizer\nACME = acme\nC1541 = c1541\nX64 = x64sc -silent\n");
    execFileSync("ruby", [path.join(ozmoo, "make.rb"), "-t:c64", path.basename(z5)], { cwd: folder, stdio: ["ignore", "pipe", "pipe"] });
    return path.join(folder, `c64_${path.basename(z5, ".z5")}.d64`);
}

if (import.meta.url == `file://${process.argv[1]}`) {
    const args = process.argv.slice(2);
    const option = (name: string) => {
        const i = args.indexOf(name);
        return i >= 0 ? args[i + 1] : undefined;
    };
    const inputs = args.filter((a, i) => !a.startsWith("--") && !["--out", "--inform", "--c64"].includes(args[i - 1]));
    const ozmoo = option("--c64");
    for (const input of inputs) {
        try {
            const z5 = await buildZ5(input, option("--out"), option("--inform"), false, !!ozmoo);
            console.log(`${input}: ${z5} (${fs.statSync(z5).size.toLocaleString()} bytes, ${dynamicMemory(z5).toLocaleString()} of them dynamic memory)`);
            if (ozmoo) console.log(`  ${buildD64(z5, ozmoo)}`);
        }
        catch (e) {
            const err = e as Error & { stdout?: Buffer; stderr?: Buffer };
            if (e instanceof NotSupported) console.log(`${input}: can't build yet: ${err.message}`);
            else console.log(`${input}: ${err.message}\n${err.stdout?.toString() ?? ""}${err.stderr?.toString() ?? ""}`);
        }
    }
}

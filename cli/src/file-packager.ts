import * as fs from "fs";
import * as path from "path";
import { compile, convertSetters, findV5Syntax, formatDiagnostic, type CompileSuccess } from "squiffy-compiler";
import type { StoryOnDisk } from "squiffy-compiler/node";
import { externalFiles } from "./external-files.js";
import { findAssets, findImportedFiles, findStylesheetAssets, getStoryText } from "./assets.js";
import { createPackage, PackageOptions } from "@textadventures/squiffy-packager";

// A story given as a filename is just that file and its @imports, as with no squiffy.json
const toStory = (input: string | StoryOnDisk): StoryOnDisk => typeof input == "string" ? { mainFile: input, expressions: false } : input;

// What to compile a story with, given its main file's text: shared with --play, so it plays the
// story as it's built
export const compileSettings = (story: StoryOnDisk, script: string) => ({
    scriptBaseFilename: path.basename(story.mainFile),
    script,
    externalFiles: externalFiles(story.mainFile),
    storyFiles: story.storyFiles,
    expressions: story.expressions,
    projectId: story.projectId,
    panels: story.panels,
    settings: story.settings,
    persistent: story.persistent,
    headerTitle: story.headerTitle,
    ignore: story.ignore,
});

// A story that's built to be published is compiled without its @test sections, which are for
// testing it. The story that --serve shows is compiled with them (testing), and without
// reporting its problems a second time.
async function getCompileResult(story: StoryOnDisk, testing = false) {
    const inputFilename = story.mainFile;
    const inputFile = fs.readFileSync(inputFilename);
    const inputText = inputFile.toString();
    if (testing) {
        return compile({ ...compileSettings(story, inputText), globalJs: true });
    }
    if (findV5Syntax(inputText).length > 0) {
        console.warn("This story looks like it uses Squiffy 5 text processor syntax. Run with --convert-v5 to convert it to Squiffy 6.");
    }
    else if (!story.expressions && convertSetters(inputText).converted > 0) {
        console.log("This story uses Squiffy 6's rules for @set and link setters. Run with --convert-v6 to convert it to Squiffy 7's.");
    }
    const result = await compile({ ...compileSettings(story, inputText), globalJs: true, omitTestSections: !story.startAnywhere });
    for (const diagnostic of result.diagnostics) {
        if (diagnostic.severity == "error") {
            console.error(formatDiagnostic(diagnostic));
        }
        else {
            console.warn(formatDiagnostic(diagnostic));
        }
    }
    return result;
}

const logLoading = (story: StoryOnDisk) => {
    if (story.note) console.log(story.note);
    for (const warning of story.projectWarnings ?? []) console.warn("Warning: " + warning);
    console.log("Loading " + (story.projectFile ?? story.mainFile));
};

// story.js and index.html from a build say so at their top, in a comment: "// Created with
// Squiffy" on story.js's first line, and "<!-- Created with Squiffy" in index.html's first few
// lines (Squiffy 5 to 7). Squiffy's stylesheet, runtime and output.zip don't, so they count as an
// earlier build's when both the story.js and the index.html beside them are one. (A build with
// --inline writes only index.html.)
const BUILD_MARKERS: Record<string, RegExp> = {
    ".js": /^\/\/ Created with Squiffy /,
    ".html": /^\s*(<!DOCTYPE[^>]*>\s*)?<html[^>]*>\s*<!--\s*Created with Squiffy /i,
};
const madeBySquiffy = (filename: string) => {
    const marker = BUILD_MARKERS[path.extname(filename).toLowerCase()];
    if (!marker) return false;
    try {
        const fd = fs.openSync(filename, "r");
        try {
            const head = Buffer.alloc(512);
            const length = fs.readSync(fd, head, 0, head.length, 0);
            return marker.test(head.subarray(0, length).toString());
        } finally {
            fs.closeSync(fd);
        }
    } catch {
        return false;
    }
};

// A story without a squiffy.json is built next to its main file, as in Squiffy 6, where the
// author may have files of their own with the same names as the build's (#802). Returns the ones
// a build would write over: those the story uses, such as an @imported story.js, and those an
// earlier build didn't write. An earlier build's files are written over even if they've been
// changed since, as they're the build's output: --scriptonly keeps a changed index.html.
export function filesInTheWay(outputPath: string, names: string[], used: string[] = []): string[] {
    const earlierBuild = madeBySquiffy(path.join(outputPath, "index.html")) && madeBySquiffy(path.join(outputPath, "story.js"));
    return names.filter(name => {
        const filename = path.join(outputPath, name);
        if (!fs.existsSync(filename)) return false;
        if (used.includes(name)) return true;
        if (madeBySquiffy(filename)) return false;
        return !(earlierBuild && ["squiffy.css", "squiffy.runtime.global.js", "output.zip"].includes(name));
    });
}

// The story's own stylesheets and scripts, by their paths from its folder, which a build mustn't
// write over
const importedNames = (result: CompileSuccess) => {
    const { externalStylesheets, externalScripts } = result.getUiInfo();
    return [...externalStylesheets, ...externalScripts].map(name => name.replace(/\\/g, "/").replace(/^(\.\/)+/, ""));
};

function reportFilesInTheWay(outputPath: string, names: string[]) {
    const one = names.length == 1;
    console.error(`Not built, as it would write over ${one ? "a file" : "files"} of your own in ${outputPath}: ${names.join(", ")}. `
        + `Move or rename ${one ? "it" : "them"}, or add a squiffy.json, which builds the story into a build folder of its own.`);
}

export const writeScriptFile = async(input: string | StoryOnDisk, outputPath: string, outputFilename: string)=> {
    const story = toStory(input);
    logLoading(story);

    const result = await getCompileResult(story);

    if (!result.success) {
        console.log("Failed.");
        return false;
    }

    if (path.resolve(outputPath) == path.resolve(path.dirname(story.mainFile))) {
        const inTheWay = filesInTheWay(outputPath, [outputFilename], importedNames(result));
        if (inTheWay.length) {
            reportFilesInTheWay(outputPath, inTheWay);
            return false;
        }
    }

    console.log(`Writing ${outputFilename}`);
    fs.mkdirSync(outputPath, { recursive: true });
    fs.writeFileSync(path.join(outputPath, outputFilename), await result.getJs());
};

// Asset files (images etc.) referenced by the story, and its own stylesheets and scripts.
// Assets the story's stylesheets and scripts refer to, such as fonts, are included too.
// The cover image in squiffy.json is published too, though the story itself needn't show it.
const storyAssets = (inputFilename: string, result: CompileSuccess, cover?: string): Record<string, Uint8Array> => {
    const imported = findImportedFiles(inputFilename, result);
    const importedText = Object.values(imported).map(bytes => new TextDecoder().decode(bytes)).join("\n");
    return {
        ...findAssets(inputFilename, getStoryText(result) + "\n" + importedText),
        ...findStylesheetAssets(inputFilename, result, imported),
        ...imported,
        ...coverAsset(inputFilename, cover),
    };
};

const coverAsset = (inputFilename: string, cover?: string): Record<string, Uint8Array> => {
    if (!cover) return {};
    const filename = path.join(path.dirname(inputFilename), cover);
    if (!fs.existsSync(filename) || !fs.statSync(filename).isFile()) {
        console.warn(`The cover image in squiffy.json, ${cover}, doesn't exist.`);
        return {};
    }
    return { [cover]: fs.readFileSync(filename) };
};

// What squiffy.json says about the story, for the page's <head>. The cover is left out if it
// isn't one of the files published with the story.
const storyDetails = (story: StoryOnDisk, assets: Record<string, Uint8Array>): PackageOptions => ({
    id: story.projectId, description: story.description, author: story.author, language: story.language, url: story.url,
    cover: story.cover !== undefined && story.cover in assets ? story.cover : undefined,
});

// The story's page as --serve shows it, for the author to test: with its @test sections, and
// able to start at any section. These are the files that differ from the ones createPackageFiles
// writes, which the server sends in their place, so the files on disk stay as they'll be
// published. Undefined if the story doesn't compile.
export const createTestingFiles = async (input: string | StoryOnDisk, options: PackageOptions = {}): Promise<Record<string, string> | undefined> => {
    const story = toStory(input);
    const result = await getCompileResult(story, true);
    if (!result.success) return undefined;
    const assets = options.assets ?? storyAssets(story.mainFile, result, story.cover);
    const pkg = await createPackage(result, { ...storyDetails(story, assets), ...options, createZip: false, startAnywhere: true, showUnsetNames: true, assets });
    return Object.fromEntries(Object.entries(pkg.files).filter(([name]) => name == "index.html" || name == "story.js"));
};

export const createPackageFiles = async (input: string | StoryOnDisk, outputPath: string, options: PackageOptions = {}) => {
    const story = toStory(input);
    const inputFilename = story.mainFile;
    logLoading(story);

    const result = await getCompileResult(story);

    if (!result.success) {
        console.log("Failed.");
        return false;
    }

    // When the other package files are written to the story's folder, alongside its assets, they
    // only need to be passed on for the zip or for inlining. When they're written somewhere else,
    // such as a project's build folder, they're copied there too.
    const assets = options.assets ?? storyAssets(inputFilename, result, story.cover);
    const assetPaths = Object.keys(assets);
    if (assetPaths.length > 0 && (options.createZip || options.inlineHtml)) {
        console.log(`Including asset${assetPaths.length == 1 ? "" : "s"}: ${assetPaths.join(", ")}`);
    }

    const pkg = await createPackage(result, { ...storyDetails(story, assets), ...options, assets });
    const files = pkg.files;

    const besideStory = path.resolve(outputPath) == path.resolve(path.dirname(inputFilename));
    if (besideStory) {
        const inTheWay = filesInTheWay(outputPath, [...Object.keys(files), ...(options.createZip ? ["output.zip"] : [])], [...assetPaths, ...importedNames(result)]);
        if (inTheWay.length) {
            reportFilesInTheWay(outputPath, inTheWay);
            return false;
        }
    }

    fs.mkdirSync(outputPath, { recursive: true });
    if (!options.inlineHtml && path.resolve(outputPath) != path.resolve(path.dirname(inputFilename))) {
        for (const [asset, bytes] of Object.entries(assets)) {
            // Package files take precedence, as in the zip
            if (asset in files) continue;
            console.log(`Copying ${asset}`);
            const filename = path.join(outputPath, asset);
            fs.mkdirSync(path.dirname(filename), { recursive: true });
            fs.writeFileSync(filename, bytes);
        }
    }

    for (const file of Object.keys(files)) {
        console.log(`Writing ${file}`);
        fs.writeFileSync(path.join(outputPath, file), files[file]);
    }

    if (options.createZip && pkg.zip) {
        console.log("Writing output.zip");
        fs.writeFileSync(path.join(outputPath, "output.zip"), pkg.zip);
    }

    console.log("Done.");
    return true;
};
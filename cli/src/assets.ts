import * as fs from "fs";
import * as path from "path";
import { assetReferences, findCssUrls, mentionedFiles, resolveCssUrl, storyText, type CompileSuccess } from "squiffy-compiler";

/**
 * Finds the asset files referenced by a story: anything in the story text or scripts that looks like a
 * relative path to an asset file (by extension), and exists in the story's folder (or below it), and
 * the files in the folder whose names the text mentions, for names with spaces or accents, as the
 * editor finds them (mentionedFiles). Returns a map of path (relative to the story folder, with "/"
 * separators) to bytes.
 */
export const findAssets = (inputFilename: string, storyText: string): Record<string, Uint8Array> => {
    const basePath = path.resolve(path.dirname(inputFilename));
    const result: Record<string, Uint8Array> = {};
    const references = [...assetReferences(storyText), ...mentionedFiles(storyText, filesInFolder(basePath))];
    for (const reference of references) readFileInFolder(basePath, reference, result);
    return result;
};

// The most files filesInFolder lists, so a story kept in a big folder, such as Downloads, doesn't
// make the build walk all of it
const MAX_FILES = 10000;

// The files in a folder and below it, by path from it with "/" separators. Hidden folders and
// node_modules are skipped, as the editor skips them (project-fs's isSkippedDirectory).
export const filesInFolder = (basePath: string): string[] => {
    const files: string[] = [];
    const walk = (folder: string, prefix: string) => {
        let entries: fs.Dirent[];
        try {
            entries = fs.readdirSync(folder, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            if (files.length >= MAX_FILES) return;
            if (entry.isDirectory()) {
                if (!entry.name.startsWith(".") && entry.name != "node_modules") walk(path.join(folder, entry.name), `${prefix}${entry.name}/`);
            } else if (entry.isFile()) {
                files.push(prefix + entry.name);
            }
        }
    };
    walk(basePath, "");
    return files;
};

// Adds a file to result, by its path relative to basePath, if it's a file in that folder (or below it)
const readFileInFolder = (basePath: string, reference: string, result: Record<string, Uint8Array>) => {
    const filename = path.resolve(basePath, reference);
    const relative = path.relative(basePath, filename);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return;

    let stat: fs.Stats;
    try {
        stat = fs.statSync(filename);
    } catch {
        return;
    }
    if (!stat.isFile()) return;

    result[relative.split(path.sep).join("/")] = fs.readFileSync(filename);
};

/**
 * Reads the story's own stylesheets and scripts (@import of .css and .js files), which the compiler
 * names relative to the story folder, so they can go in the zip or be included in a single HTML file.
 */
export const findImportedFiles = (inputFilename: string, result: CompileSuccess): Record<string, Uint8Array> => {
    const basePath = path.resolve(path.dirname(inputFilename));
    const { externalStylesheets, externalScripts } = result.getUiInfo();
    const files: Record<string, Uint8Array> = {};
    for (const reference of [...externalStylesheets, ...externalScripts]) {
        readFileInFolder(basePath, reference, files);
    }
    return files;
};

/**
 * Finds the files the story's own stylesheets refer to with url(), such as a font's files, by their
 * path from the stylesheet's folder. `imported` is what findImportedFiles read.
 */
export const findStylesheetAssets = (inputFilename: string, result: CompileSuccess, imported: Record<string, Uint8Array>): Record<string, Uint8Array> => {
    const basePath = path.resolve(path.dirname(inputFilename));
    const files: Record<string, Uint8Array> = {};
    for (const sheet of result.getUiInfo().externalStylesheets) {
        const sheetPath = sheet.replace(/\\/g, "/").replace(/^(\.\/)+/, "");
        const bytes = imported[sheetPath];
        if (!bytes) continue;
        for (const url of findCssUrls(new TextDecoder().decode(bytes))) {
            const reference = resolveCssUrl(sheetPath, url);
            if (reference !== null && !(reference in files)) readFileInFolder(basePath, reference, files);
        }
    }
    return files;
};

// All the text and script in a compiled story, which is where we look for asset references.
export const getStoryText = storyText;

import * as fs from "fs";
import * as path from "path";
import { assetReferences, findCssUrls, resolveCssUrl, storyText, type CompileSuccess } from "squiffy-compiler";

/**
 * Finds the asset files referenced by a story: anything in the story text or scripts that looks like a
 * relative path to an asset file (by extension), and exists in the story's folder (or below it).
 * Returns a map of path (relative to the story folder, with "/" separators) to bytes.
 */
export const findAssets = (inputFilename: string, storyText: string): Record<string, Uint8Array> => {
    const basePath = path.resolve(path.dirname(inputFilename));
    const result: Record<string, Uint8Array> = {};
    for (const reference of assetReferences(storyText)) readFileInFolder(basePath, reference, result);
    return result;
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

// Which files a published story needs besides its own code: the images, sounds, fonts and other
// files it refers to (#803). Publishing, exporting and sharing a story take only these, not every
// file in its folder, which could be Downloads or Documents. The CLI finds them the same way.
import type { CompileSuccess } from "./emit.js";
import { findCssUrls, resolveCssUrl } from "./css-urls.js";

// File types looked for in a story. Anything else (.squiffy, .js, .css, .html etc.) is part of the
// story itself, or something we'd be guessing about.
const ASSET_EXTENSIONS = [
    "apng", "avif", "bmp", "gif", "ico", "jpeg", "jpg", "png", "svg", "webp",
    "aac", "flac", "m4a", "mp3", "oga", "ogg", "opus", "wav", "weba",
    "m4v", "mp4", "ogv", "webm", "vtt",
    "otf", "ttf", "woff", "woff2",
    "pdf",
];

// Matches things that look like a relative path to an asset file, e.g. "cat.png", "images/cat.png",
// "./sounds/meow.mp3" or "my%20cat.png". Paths containing spaces aren't matched, so use %20 for those.
const ASSET_PATH = new RegExp(
    String.raw`(?<![\w%./:\\-])((?:\.\/)?[\w%.-]+(?:\/[\w%.-]+)*\.(?:${ASSET_EXTENSIONS.join("|")}))(?![\w%/-])`,
    "gi");

// A path from the story's folder, with "/" separators and without "." parts, or null if it goes
// outside the folder
function normalise(path: string): string | null {
    const parts: string[] = [];
    for (const part of path.replace(/\\/g, "/").split("/")) {
        if (part == "" || part == ".") continue;
        if (part == "..") return null;
        parts.push(part);
    }
    return parts.length ? parts.join("/") : null;
}

/** The paths of the asset files that some text refers to, from the story's folder */
export function assetReferences(text: string): string[] {
    const found = new Set<string>();
    for (const match of text.matchAll(ASSET_PATH)) {
        let reference = match[1];
        try {
            reference = decodeURI(reference);
        }
        catch {
            // Not valid percent-encoding: use it as it is
        }
        const path = normalise(reference);
        if (path !== null) found.add(path);
    }
    return [...found];
}

/** All the text and script in a compiled story, which is where asset references are looked for */
export function storyText(result: CompileSuccess): string {
    const texts: string[] = [];
    for (const section of Object.values(result.output.story.sections)) {
        texts.push(section.text ?? "");
        for (const passage of Object.values(section.passages ?? {})) {
            texts.push(passage.text ?? "");
        }
    }
    for (const js of result.output.js) {
        texts.push(...js);
    }
    // The sound files named by @music and @sound, which aren't in the text
    texts.push(...result.output.story.audio ?? []);
    return texts.join("\n");
}

/**
 * The files a published story needs besides its own code, by their paths from its folder: its
 * stylesheets and scripts, the asset files its text, scripts and stylesheets refer to (a
 * stylesheet's url()s from the stylesheet's own folder), and its cover. `readText` reads one of
 * the story's files, or returns undefined if it can't. The paths may include files that aren't
 * there, which the caller leaves out.
 */
export async function storyAssetPaths(result: CompileSuccess, readText: (path: string) => Promise<string | undefined>, cover?: string): Promise<string[]> {
    const { externalStylesheets, externalScripts } = result.getUiInfo();
    const paths = new Set<string>();
    const add = (path: string | null) => {
        if (path !== null) paths.add(path);
    };
    let text = storyText(result);
    for (const name of [...externalStylesheets, ...externalScripts]) {
        const path = normalise(name);
        if (path === null) continue;
        paths.add(path);
        const content = await readText(path);
        if (content === undefined) continue;
        text += "\n" + content;
        if (externalStylesheets.includes(name)) {
            for (const url of findCssUrls(content)) add(resolveCssUrl(path, url));
        }
    }
    assetReferences(text).forEach(add);
    if (cover) add(normalise(cover));
    return [...paths];
}

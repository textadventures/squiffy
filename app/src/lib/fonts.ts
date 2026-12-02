// Web fonts for a story. A font is downloaded from Fontsource (Google Fonts and other open
// source fonts) into the story's own folder, as fonts/<id>/: its files, its licence, and a
// stylesheet with its @font-face rules. From then on it's an ordinary part of the story, so the
// preview, publishing and the CLI all work offline, and the published story never asks Google
// for anything. Only adding a font needs the internet.
//
// The story's font is the one whose stylesheet sets --squiffy-font-family, in a rule this file
// adds and removes (STORY_FONT_RULE). A font without it can still be used by the story's own CSS.
//
// Finding and downloading fonts, and writing @font-face rules, is @textadventures/fonts, shared
// with Quest Viva's Fonts dialog (textadventures/editor-kit). What's here is Squiffy's own: where a
// story keeps its fonts, and which one is the story's font.

import { dirname, extname, joinPath } from "@textadventures/project-fs";
import {
    article, cssString, downloadFont, faceFileName, faceFormat, fontFaceRule, fontFamilyIn,
    type FontCategory, type FontDetails, type FontFace, type FontSummary,
} from "@textadventures/fonts";
import type { OpenProject } from "./project.svelte.js";

export {
    type FontCategory, type FontSummary, type FontDetails, type FontFace,
    DEFAULT_SUBSETS, subsetLabel, fetchCatalogue, fetchFontDetails, previewUrl, chooseWeights, chooseFaces, fontFamilyIn,
} from "@textadventures/fonts";

export const FONTS_FOLDER = "fonts";

// Good fonts for reading a story in, offered before the whole list is searched
export const RECOMMENDED_FONTS: { id: string; family: string; category: FontCategory }[] = [
    { id: "literata", family: "Literata", category: "serif" },
    { id: "source-serif-4", family: "Source Serif 4", category: "serif" },
    { id: "lora", family: "Lora", category: "serif" },
    { id: "eb-garamond", family: "EB Garamond", category: "serif" },
    { id: "crimson-pro", family: "Crimson Pro", category: "serif" },
    { id: "libre-baskerville", family: "Libre Baskerville", category: "serif" },
    { id: "alegreya", family: "Alegreya", category: "serif" },
    { id: "newsreader", family: "Newsreader", category: "serif" },
    { id: "im-fell-english", family: "IM Fell English", category: "serif" },
    { id: "atkinson-hyperlegible", family: "Atkinson Hyperlegible", category: "sans-serif" },
    { id: "source-sans-3", family: "Source Sans 3", category: "sans-serif" },
    { id: "nunito", family: "Nunito", category: "sans-serif" },
    { id: "lexend", family: "Lexend", category: "sans-serif" },
    { id: "courier-prime", family: "Courier Prime", category: "monospace" },
    { id: "special-elite", family: "Special Elite", category: "display" },
    { id: "vt323", family: "VT323", category: "monospace" },
];

// The fonts to fall back on, for characters the font doesn't have, or while it loads
export function fallbackFor(category: FontCategory): string {
    switch (category) {
        case "sans-serif": return "system-ui, sans-serif";
        case "monospace": return "\"Courier New\", monospace";
        default: return "Georgia, serif";
    }
}

// The comment and rule that make a font the story's font
const STORY_FONT_COMMENT = "/* The story's font. To use this font only where your own CSS says, delete this rule. */";
const STORY_FONT_RULE = /\n*\/\* The story's font\.[^]*?\*\/\s*:root\s*\{[^}]*\}\n?/;

function storyFontRule(family: string, fallback: string): string {
    return `${STORY_FONT_COMMENT}\n:root {\n    --squiffy-font-family: ${cssString(family)}, ${fallback};\n}\n`;
}

// A font's stylesheet: a note of where it came from, the story font rule if it's the story's
// font, and an @font-face rule for each file
export function fontCss(font: FontSummary, faces: FontFace[], options: { storyFont: boolean; licence: boolean }): string {
    const lines = [
        `/* ${font.family}, ${article(font.category)} ${font.category} font from Fontsource: https://fontsource.org/fonts/${font.id}`,
        options.licence
            ? `   Its licence${font.license ? ` (${font.license})` : ""} is in LICENSE.txt, which has to stay with the font. */`
            : `   Its licence${font.license ? ` is ${font.license}` : " is on that page"}. */`,
        "",
    ];
    if (options.storyFont) lines.push(storyFontRule(font.family, fallbackFor(font.category)));
    for (const face of faces) lines.push(fontFaceRule({ ...face, family: font.family, url: faceFileName(face), format: faceFormat(face) }));
    return lines.join("\n");
}

// A font that's in the story: a stylesheet in the fonts folder with @font-face rules
export interface StoryFont {
    // Its stylesheet, and the folder its files are in
    css: string;
    folder: string;
    family: string;
    // Whether it's the story's font
    storyFont: boolean;
}

export const isStoryFont = (css: string) => STORY_FONT_RULE.test(css);

// Makes a font's stylesheet set (or no longer set) the story's font
export function setStoryFontIn(css: string, font: { family: string; fallback?: string } | null): string {
    const without = css.replace(STORY_FONT_RULE, "\n\n").replace(/\n{3,}/g, "\n\n");
    if (!font) return without;
    const rule = storyFontRule(font.family, font.fallback ?? "Georgia, serif");
    // After the comment at the top, if there is one
    const header = /^\s*\/\*[^]*?\*\/\n*/.exec(without)?.[0] ?? "";
    return `${header.trimEnd()}${header ? "\n\n" : ""}${rule}\n${without.slice(header.length).trimStart()}`;
}

// The kind of font a stylesheet this file made is for, from its first line, so it can fall back
// on a font of the same kind
export function categoryIn(css: string): FontCategory | undefined {
    return /^\/\* .+?, an? ([\w-]+) font from Fontsource/.exec(css)?.[1];
}

// The fonts in a story, from the stylesheets in its fonts folder (beside the main file)
export async function storyFonts(project: OpenProject): Promise<StoryFont[]> {
    const folder = joinPath(dirname(project.mainFile), FONTS_FOLDER);
    const sheets = project.files.map(f => f.path)
        .filter(path => path.startsWith(`${folder}/`) && extname(path).toLowerCase() === ".css")
        .sort();
    const fonts = await Promise.all(sheets.map(async (css): Promise<StoryFont | null> => {
        const text = project.fileAt(css)?.text ?? await project.fs.readText(css).catch(() => "");
        const family = fontFamilyIn(text);
        return family ? { css, folder: dirname(css), family, storyFont: isStoryFont(text) } : null;
    }));
    return fonts.filter(f => f !== null);
}

async function readCss(project: OpenProject, path: string): Promise<string> {
    return project.fileAt(path)?.text ?? await project.fs.readText(path);
}

// Makes a font in the story the story's font, or none of them, for Squiffy's own
export async function setStoryFont(project: OpenProject, font: StoryFont | null) {
    for (const other of await storyFonts(project)) {
        if (other.css === font?.css || !other.storyFont) continue;
        await project.writeText(other.css, setStoryFontIn(await readCss(project, other.css), null));
    }
    if (font && !font.storyFont) {
        const css = await readCss(project, font.css);
        await project.writeText(font.css, setStoryFontIn(css, { family: font.family, fallback: fallbackFor(categoryIn(css) ?? "serif") }));
    }
}

// Downloads a font into the story, as fonts/<id>/. Returns its stylesheet's path.
export async function addFont(project: OpenProject, font: FontDetails, subsets: string[], options: {
    storyFont: boolean;
    onprogress?: (done: number, total: number) => void;
}): Promise<string> {
    const { faces, files, licence } = await downloadFont(font, subsets, options.onprogress);

    // Everything's downloaded, so nothing changes in the story unless the whole font can be added
    if (options.storyFont) await setStoryFont(project, null);
    const folder = joinPath(dirname(project.mainFile), FONTS_FOLDER, font.id);
    for (const [i, face] of faces.entries()) await project.writeFile(joinPath(folder, faceFileName(face)), files[i]);
    if (licence) await project.writeFile(joinPath(folder, "LICENSE.txt"), new TextEncoder().encode(licence));
    const css = joinPath(folder, `${font.id}.css`);
    await project.writeText(css, fontCss(font, faces, { storyFont: options.storyFont, licence: !!licence }));
    return css;
}

// Deletes a font's folder from the story
export async function removeFont(project: OpenProject, font: StoryFont) {
    for (const { path } of project.files.filter(f => f.path.startsWith(`${font.folder}/`))) {
        await project.deleteFile(path);
    }
}

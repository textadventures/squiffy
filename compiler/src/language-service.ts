// The Squiffy language service: outline, diagnostics, go to definition, references, rename,
// completion, hover, folding, quick fixes, "which section is this" and the story graph, for a
// multi-file project.
// It has no UI or DOM dependencies, so the web editor, the desktop app (from a Web Worker) and an
// LSP adapter for VS Code can all call it directly.
//
// Positions and ranges are zero-based { line, character }, following LSP conventions.

import { analyse, Analysis, ExternalFiles, ParseCache } from "./analyse.js";
import type {
    DeactivateNode, Diagnostic, EmbedNode, GotoNode, LinkNode, PassageNode, Position, Range, SectionNode, SeenNode, SnippetNode, SquiffyFile,
} from "./syntax.js";
import { getStoryFiles, globToRegExp, parseProjectFile, PROJECT_FILENAME, ProjectFile, storyFileList, updateProjectFile } from "./project.js";
import { convertV5Syntax, findV5Syntax } from "./v5.js";
import { findUnquotedText, splitWithOffsets } from "./setters.js";
import { ignoredDiagnostics } from "./ignore.js";
import { emit } from "./emit.js";
import { formatDiagnostic } from "./syntax.js";
import { resolveCssUrl, rewriteCssUrls } from "./css-urls.js";
import { storyAssetPaths } from "./story-assets.js";
import { insertHeaderEdit, placeNewSection } from "./placement.js";
import { buildStoryGraph, firstScreenSoundDiagnostics, GraphUsage, StoryGraph, storyGraphDiagnostics } from "./story-graph.js";
import { squiffyLinkFor, twineLinkParts } from "./twine/link-syntax.js";
import { BUILT_IN_HELPERS } from "./helpers.js";
import { DEFAULT_DOCS_URL, HELPER_INFO } from "./helper-info.js";
import { snippetText } from "./snippets.js";
import { BUILT_IN_SNIPPETS } from "./snippets.js";

export type { Diagnostic, Position, Range } from "./syntax.js";
export type { GraphEdge, GraphEdgeKind, GraphNode, StoryGraph } from "./story-graph.js";
export { blockOf, insertHeaderEdit, placeNewSection, type Place } from "./placement.js";

// Read access to the project. A ProjectFileSystem from @textadventures/project-fs fits as is.
export interface ProjectFiles {
    // Every file in the project, as project paths: relative, with "/" separators.
    list(): Promise<{ path: string }[]>;
    readText(path: string): Promise<string>;
}

export interface LanguageServiceOptions {
    files: ProjectFiles;
    // The project path of the story's main .squiffy file, which @imports the others. A
    // squiffy.json at the root of the project takes precedence.
    mainFile: string;
    // The docs site that hovers and completions link to, https://squiffystory.com by default
    docsUrl?: string;
}

// How the project's files make up the story
export interface ProjectInfo {
    // The squiffy.json at the root of the project, if there is one and it's valid. Its presence
    // turns on folder mode, where every .squiffy, .css and .js file not excluded is part of the
    // story.
    projectFile?: ProjectFile;
    // Why squiffy.json couldn't be used, if it couldn't
    error?: string;
    // What in squiffy.json this version of Squiffy left out: see ParsedProjectFile
    warnings?: string[];
    // The main file: squiffy.json's "main", or else the one the service was given
    mainFile: string;
    // In folder mode, the story's other files, in the order they're added to the story: its
    // .squiffy files, then its .css and .js files
    storyFiles: string[];
    // In folder mode, the .squiffy, .css and .js files squiffy.json excludes
    excludedFiles: string[];
}

export interface TextEdit {
    range: Range;
    newText: string;
}

// Edits to make, by project path
export type WorkspaceEdit = Record<string, TextEdit[]>;

export interface Location {
    file: string;
    range: Range;
}

export interface DocumentSymbol {
    name: string;
    kind: "title" | "section" | "passage" | "snippet";
    // For sections without a name of their own, what to show instead of the name the story gives
    // them: what the +++ or --- line says, or "(Start)" for the text before the first section.
    detail?: string;
    range: Range;
    // The range to select when the symbol is picked, e.g. the name in its header.
    selectionRange: Range;
    children: DocumentSymbol[];
}

export interface CompletionItem {
    label: string;
    kind: "section" | "passage" | "attribute" | "snippet" | "directive" | "helper" | "keyword";
    // The text to insert, if it isn't the label.
    insertText?: string;
    // Whether insertText has tab stops, as an LSP snippet: ${1:placeholder}, and $0 for where the
    // cursor ends up
    isSnippet?: boolean;
    // The text matched against what's typed, if it isn't the label
    filterText?: string;
    detail?: string;
    // More about it, in Markdown, such as a helper's arguments and a link to its docs
    documentation?: string;
    // The text the item replaces: what has been typed of it so far, and sometimes what follows the
    // cursor, such as the }} an editor closed {{ with.
    range: Range;
}

export interface Hover {
    // Markdown
    contents: string;
    range: Range;
}

export interface FoldingRange {
    startLine: number;
    endLine: number;
}

export interface CodeAction {
    title: string;
    kind: "quickfix";
    // The diagnostic this fixes, if any
    diagnostic?: Diagnostic;
    edit: WorkspaceEdit;
    // The fix to make without asking which, as LSP's isPreferred: the editor offers it at the
    // cursor. "Ignore" fixes never are, so silencing a warning isn't the easy thing to do.
    isPreferred?: boolean;
    // For a fix that adds a missing section or passage: what it adds, so an editor can put it
    // somewhere else, e.g. after the section the link's in
    create?: { kind: "section" | "passage"; name: string };
}

export interface SectionAt {
    // The section's name in the story, including names given to unnamed sections, such as
    // "_default" and "_continue1".
    section: string;
    passage?: string;
}

// The story compiled for a preview (squiffy-runtime's preview page), or its errors
export type PreviewStory =
    // js is the story module, without the global a published story declares. css and scripts are
    // the contents of the story's own stylesheets and scripts, with the stylesheets' url()s made
    // paths from the main file's folder, which is where the preview looks for assets.
    | { success: true; js: string; css: string[]; scripts: string[] }
    | { success: false; errors: string[] };

export type RenameResult = { edit: WorkspaceEdit } | { error: string };

// What a rename at a position renames: the section or passage's name, and where it is at that
// position (in a link, just the name in its target)
export interface RenameTarget {
    name: string;
    range: Range;
}

export interface LanguageService {
    // Sets the text of a file that's open in an editor, which takes precedence over what's in
    // the project. Pass undefined when it's closed, to go back to reading the project.
    updateFile(path: string, text: string | undefined): void;
    // Tells the service a file changed in the project (or was added or deleted), e.g. from a
    // file watcher.
    fileChanged(path: string): void;
    // Sets the main file to use when there's no squiffy.json
    setMainFile(path: string): void;
    getProjectInfo(): Promise<ProjectInfo>;

    // The analysis of the whole project, from the main file. Recomputed after a change, reusing
    // the syntax trees of unchanged files.
    getAnalysis(): Promise<Analysis>;
    getDiagnostics(path: string): Promise<Diagnostic[]>;
    // The diagnostics for every file in the project, e.g. for a command line check
    getAllDiagnostics(): Promise<Diagnostic[]>;
    getDocumentSymbols(path: string): Promise<DocumentSymbol[]>;
    getDefinition(path: string, position: Position): Promise<Location | undefined>;
    getReferences(path: string, position: Position, includeDeclaration?: boolean): Promise<Location[]>;
    // The links to a section, or to a passage in it, not counting its header: what
    // getReferences gives for its name, without searching for what's at a position
    getReferencesTo(target: SectionAt): Promise<Location[]>;
    getRenameTarget(path: string, position: Position): Promise<RenameTarget | undefined>;
    getRenameEdits(path: string, position: Position, newName: string): Promise<RenameResult | undefined>;
    getCompletions(path: string, position: Position): Promise<CompletionItem[]>;
    getHover(path: string, position: Position): Promise<Hover | undefined>;
    getFoldingRanges(path: string): Promise<FoldingRange[]>;
    getCodeActions(path: string, range: Range): Promise<CodeAction[]>;
    getSectionAt(path: string, position: Position): Promise<SectionAt | undefined>;
    // The whole story's sections and passages, and the links between them
    getStoryGraph(): Promise<StoryGraph>;
    // The story compiled for the preview, with the project's panels and settings, from the
    // analysis the service already has, so the story isn't parsed again
    getPreviewStory(): Promise<PreviewStory>;
    // The files that publishing, exporting or sharing the story takes, by their paths in the
    // project (#803): its own (the main file, squiffy.json, its other .squiffy files, stylesheets
    // and scripts), and the assets those refer to (storyAssetPaths). Only files that are there.
    getPublishedFiles(): Promise<PublishedFiles>;
}

export interface PublishedFiles {
    story: string[];
    assets: string[];
}

// ---- What a position refers to ----

type SymbolRef =
    | { kind: "section"; name: string }
    | { kind: "passage"; section: string; name: string };

const sameSymbol = (a: SymbolRef, b: SymbolRef) =>
    a.kind == b.kind && a.name == b.name && (a.kind == "section" || a.section == (b as typeof a).section);

// A link, embed, goto or deactivate, with where it is
interface Usage {
    file: string;
    container: SectionNode | PassageNode;
    // The section the container is in
    sectionNode: SectionNode;
    link?: LinkNode;
    embed?: EmbedNode;
    goto?: GotoNode;
    deactivate?: DeactivateNode;
    seen?: SeenNode;
}

const usageRange = (usage: Usage) => (usage.link ?? usage.embed ?? usage.goto ?? usage.deactivate ?? usage.seen)!.range;

// The analysis, indexed for lookups
interface Index {
    analysis: Analysis;
    project: ProjectInfo;
    files: Map<string, SquiffyFile>;
    texts: Map<string, string>;
    sectionNames: string[];
    // Story section name -> where it's defined
    sections: Map<string, { file: string; node?: SectionNode; passages: Map<string, PassageNode> }>;
    // Tree section -> its name in the story. Missing for sections replaced by a later one of the
    // same name, and for files that aren't part of the story.
    nodeNames: Map<SectionNode, string>;
    usages: Usage[];
    attributes: Set<string>;
    snippets: { file: string; node: SnippetNode }[];
    // Built when it's first needed
    graph?: { graph: StoryGraph; diagnostics: Diagnostic[] };
    // The links to each section and passage, by symbolKey, built when first needed, so that
    // finding the links to every section (as VS Code's code lenses do) is one pass, not one per
    // section (#703)
    references?: Map<string, Location[]>;
    // Section name -> its place in sectionNames, for next-section links, built when first needed
    sectionOrder?: Map<string, number>;
}

const symbolKey = (symbol: SymbolRef) =>
    JSON.stringify(symbol.kind == "section" ? [symbol.name] : [symbol.section, symbol.name]);

// Directives, for completion, with what they do
const DIRECTIVES: [string, string][] = [
    ["title", "Sets the story's title"],
    ["start", "Sets the section the story starts at"],
    ["import", "Adds another file to the story"],
    ["set", "Sets an attribute"],
    ["unset", "Sets an attribute to false"],
    ["inc", "Adds to an attribute"],
    ["dec", "Subtracts from an attribute"],
    ["clear", "Clears the screen"],
    ["repeat", "Lets the player click this passage's links again"],
    ["end", "Marks this section as an ending"],
    ["test", "Marks this section as one for testing the story, which nothing needs to link to"],
    ["music", "Plays music until it's changed, or stops it with @music stop"],
    ["sound", "Plays a sound once, or stops the sounds playing with @sound stop"],
    ["class", "Puts classes on the story while this section is shown, for its stylesheet"],
    ["tag", "Tags this section or passage, so the story can list them with (passages tagged=\"...\")"],
    ["transition", "How this section or passage appears, such as @transition fade 1s"],
    ["leave", "How the old text goes when this clears the screen, such as @leave fade 1s"],
    ["ui", "JavaScript for the story's user interface"],
];

// The warnings with a quick fix that adds a squiffy-ignore comment
const IGNORE_ACTION_CODES = new Set<Diagnostic["code"]>(["squiffy/unknown-name", "squiffy/sound-on-first-screen", "squiffy/unreachable-section", "squiffy/link-to-test-section", "squiffy/end-with-way-out"]);

const contains = (range: Range, pos: Position) =>
    comparePositions(range.start, pos) <= 0 && comparePositions(pos, range.end) <= 0;

function comparePositions(a: Position, b: Position) {
    return a.line - b.line || a.character - b.character;
}

const overlaps = (a: Range, b: Range) =>
    comparePositions(a.start, b.end) <= 0 && comparePositions(b.start, a.end) <= 0;

// Same as the compiler: the whole target if it's a name, otherwise the part before the first comma.
function resolveName(target: string, has: (name: string) => boolean): string | undefined {
    const trimmed = target.trim();
    if (has(trimmed)) return trimmed;
    const destination = trimmed.split(",")[0].trim();
    return has(destination) ? destination : undefined;
}

// The name a broken link was trying to reach
const intendedName = (target: string) => target.trim().split(",")[0].trim();

// The attribute a setter sets, e.g. gold in gold += 1, or hero.hp in hero.hp = 10 (#442)
function attributeName(expression: string) {
    return /^\s*(?:not\s+)?(\w+(?:\.\w+)*)/.exec(expression)?.[1] ?? "";
}

function resolvePath(baseDir: string, relative: string): string | null {
    const parts = baseDir ? baseDir.split("/") : [];
    for (const part of relative.split("/")) {
        if (part == "" || part == ".") continue;
        if (part == "..") {
            if (!parts.length) return null;
            parts.pop();
        }
        else {
            parts.push(part);
        }
    }
    return parts.join("/");
}

const dirname = (path: string) => path.includes("/") ? path.substring(0, path.lastIndexOf("/")) : "";

function relativePath(fromDir: string, path: string): string {
    const from = fromDir ? fromDir.split("/") : [];
    const to = path.split("/");
    let common = 0;
    while (common < from.length && common < to.length - 1 && from[common] == to[common]) common++;
    return [...from.slice(common).map(() => ".."), ...to.slice(common)].join("/");
}

const endOfText = (text: string): Position => {
    const lines = text.split("\n");
    return { line: lines.length - 1, character: lines[lines.length - 1].length };
};

// The one edit that turns `from` into `to`: what differs between them, after the start and
// before the end they share. So a change to one property of squiffy.json leaves the rest of the
// file alone, even if the author has changed it in an editor since it was saved (#697).
function changedPart(from: string, to: string): TextEdit {
    let start = 0;
    while (start < from.length && start < to.length && from[start] == to[start]) start++;
    let end = 0;
    while (end < from.length - start && end < to.length - start && from[from.length - 1 - end] == to[to.length - 1 - end]) end++;
    return { range: { start: endOfText(from.substring(0, start)), end: endOfText(from.substring(0, from.length - end)) }, newText: to.substring(start, to.length - end) };
}

const lineRange = (line: number, start: number, end: number): Range => ({
    start: { line, character: start },
    end: { line, character: end },
});

// How a helper is written, such as {{section "name" text="label"}} or {{#if condition}}…{{/if}}
function helperSignature(name: string): string {
    const info = HELPER_INFO[name];
    const args = info?.args ? ` ${snippetText(info.args)}` : "";
    return info?.block == "only" ? `{{#${name}${args}}}…{{/${name}}}` : `{{${name}${args}}}`;
}

// A helper's signature and a link to its docs, in Markdown, with its description first if `detail`
function helperDocs(name: string, docsUrl: string, detail: boolean): string {
    const info = HELPER_INFO[name];
    const parts = [`\`${helperSignature(name)}\``];
    if (detail) parts.push(info.detail);
    const title = info.block == "only" ? `{{#${name}}}` : `{{${name}}}`;
    if (info.docs) parts.push(`[More about ${title}](${docsUrl}${info.docs})`);
    return parts.join("\n\n");
}

// The helper whose name is at a position in a line, written as {{name, {{#name, {{/name or, inside
// {{ }}, (name
function helperAt(line: string, character: number): { name: string; start: number; end: number } | undefined {
    const before = /\w*$/.exec(line.substring(0, character))![0];
    const after = /^\w*/.exec(line.substring(character))![0];
    const name = before + after;
    const start = character - before.length;
    const info = HELPER_INFO[name];
    if (!name || !info || info.hidden) return undefined;
    const prefix = line.substring(0, start);
    if (/\{\{~?\s*[#/]?\s*$/.test(prefix)) return { name, start, end: start + name.length };
    if (/\(\s*$/.test(prefix)) {
        const open = prefix.lastIndexOf("{{");
        if (open >= 0 && prefix.indexOf("}}", open) < 0 && !/^\{\{~?!/.test(prefix.substring(open))) {
            return { name, start, end: start + name.length };
        }
    }
    return undefined;
}

// Completion of helper names in {{name, {{#name, {{/name and, inside {{ }}, (name, or undefined if
// the cursor isn't at one. `before` is the file's text up to the cursor, `after` the rest of its line.
function helperCompletions(before: string, after: string, position: Position, attributes: string[], docsUrl: string): CompletionItem[] | undefined {
    const match = /\{\{(~?)\s*([#/]?)(\w*)$/.exec(before) ?? /(\()\s*(\w*)$/.exec(before);
    if (!match) return undefined;
    const isSubexpression = match[1] == "(";
    if (isSubexpression) {
        // Only inside {{ }}, not in prose or a link's (target)
        const open = before.lastIndexOf("{{");
        if (open < 0 || before.indexOf("}}", open) >= 0 || /^\{\{~?!/.test(before.substring(open))) return undefined;
    }
    const mark = isSubexpression ? "" : match[2];
    const typed = isSubexpression ? match[2] : match[3];
    const start = position.character - typed.length;
    // The rest of the name, if the cursor's in the middle of one
    const rest = /^\w*/.exec(after)![0];
    const following = after.substring(rest.length);
    const close = isSubexpression ? ")" : "}}";
    // What follows the name: only the closing }} or ) (as an editor adds it after {{ or (), or
    // nothing, and the item inserts its arguments and closes it, replacing the one there. Anything
    // else is an existing call, and only its name is replaced.
    const closer = new RegExp(`^~?${close.replace(/[)}]/g, "\\$&")}`).exec(following)?.[0];
    const whole = closer !== undefined || following.trim() == "";
    const range = (end: number) => lineRange(position.line, start, end);
    const nameOnly = range(position.character + rest.length);
    const withCloser = range(position.character + rest.length + (closer?.length ?? 0));
    const closing = closer ?? close;
    // An item with nothing to fill in: the name, closed if the call's to be
    const plain = (item: Omit<CompletionItem, "range" | "insertText">, text = item.label): CompletionItem =>
        whole ? { ...item, insertText: `${text}${closing}`, range: withCloser } : { ...item, insertText: text == item.label ? undefined : text, range: nameOnly };

    // For {{/, the innermost block still open
    if (mark == "/") {
        const open: string[] = [];
        for (const tag of before.matchAll(/\{\{~?\s*([#/])\s*(\w+)/g)) {
            if (tag[1] == "#") open.push(tag[2]);
            else if (open[open.length - 1] == tag[2]) open.pop();
        }
        const name = open.pop();
        if (!name) return [];
        return [plain({ label: name, kind: "keyword", detail: `Closes {{#${name}}}` })];
    }

    // Whether a block's text goes on lines of its own: only if {{ starts the line
    const ownLines = /^\s*\{\{~?\s*#?\w*$/.test(before.substring(before.lastIndexOf("\n") + 1));
    const blockBody = (name: string, args: string | undefined) => {
        const opening = args ? `${name} ${args}${closing}` : `${name}${closing}`;
        return ownLines ? `${opening}\n$0\n{{/${name}}}` : `${opening}$0{{/${name}}}`;
    };
    const items: CompletionItem[] = [];
    for (const name of [...BUILT_IN_HELPERS].sort()) {
        const info = HELPER_INFO[name];
        if (!info || info.hidden) continue;
        const documentation = helperDocs(name, docsUrl, false);
        if (mark == "#") {
            if (!info.block) continue;
            items.push(whole
                ? { label: name, kind: "helper", detail: info.detail, documentation, insertText: blockBody(name, info.args), isSnippet: true, range: withCloser }
                : plain({ label: name, kind: "helper", detail: info.detail, documentation }));
        }
        else if (info.block == "only") {
            // {{if offers {{#if, as that's what's meant
            if (isSubexpression) continue;
            items.push(whole
                ? { label: `#${name}`, filterText: name, kind: "helper", detail: info.detail, documentation, insertText: `#${blockBody(name, info.args)}`, isSnippet: true, range: withCloser }
                : plain({ label: `#${name}`, filterText: name, kind: "helper", detail: info.detail, documentation }));
        }
        else {
            items.push(whole && info.args
                ? { label: name, kind: "helper", detail: info.detail, documentation, insertText: `${name} ${info.args}${closing}`, isSnippet: true, range: withCloser }
                : plain({ label: name, kind: "helper", detail: info.detail, documentation }));
        }
    }
    if (mark == "") {
        // An attribute's value, which {{name}} shows
        for (const name of [...attributes].sort()) {
            if (BUILT_IN_HELPERS.has(name) || !/^\w+$/.test(name)) continue;
            items.push(plain({ label: name, kind: "attribute" }));
        }
        if (!isSubexpression) items.push(plain({ label: "else", kind: "keyword", detail: "The text to show otherwise, in an {{#if}} or {{#unless}}" }));
    }
    return items;
}

// Completion of attribute names in a helper's arguments and in expressions inside {{ }}, as in
// {{#if score > 1 and has_k}} or {{= gold * 2}} (#697), or undefined if the cursor isn't at one.
// `before` is the line up to the cursor, and `after` the rest of it: only {{ on the same line
// counts, so a {{ left open earlier in the file doesn't make the text after it an expression.
// Not the helper's own name (see helperCompletions), nor in a string, a comment or a closing {{/name}}.
function argumentCompletions(before: string, after: string, position: Position, attributes: string[]): CompletionItem[] | undefined {
    // In a comment, which may have {{ in it
    const comment = before.lastIndexOf("{{!");
    if (comment >= 0 && !before.substring(comment).includes(before.startsWith("{{!--", comment) ? "--}}" : "}}")) return undefined;
    const open = before.lastIndexOf("{{");
    if (open < 0 || before.indexOf("}}", open) >= 0) return undefined;
    const inside = before.substring(open + 2);
    if (/^~?\s*[!/]/.test(inside)) return undefined;
    // An attribute name, or a path such as hero.hp, after something that isn't part of a word
    const match = /(?<=[^\w."'])((?:[A-Za-z_$][\w$]*\.)*(?:[A-Za-z_$][\w$]*)?)$/.exec(inside);
    if (!match) return undefined;
    // After the first word: the helper's name, or = for {{= }}
    if (!/^~?\s*\S/.test(inside.substring(0, match.index))) return undefined;
    // Not in a string
    let quote: string | undefined;
    for (const char of inside.substring(0, match.index)) {
        if (quote) { if (char == quote) quote = undefined; }
        else if (char == "\"" || char == "'") quote = char;
    }
    if (quote) return undefined;
    const typed = match[1];
    // The rest of the name, if the cursor's in the middle of one
    const rest = /^[\w$]*/.exec(after)![0];
    const range = lineRange(position.line, position.character - typed.length, position.character + rest.length);
    return [...attributes].sort()
        .filter(name => /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(name))
        .map(name => ({ label: name, kind: "attribute", range }));
}

export function createLanguageService(options: LanguageServiceOptions): LanguageService {
    const files = options.files;
    let mainFile = options.mainFile;
    const docsUrl = options.docsUrl ?? DEFAULT_DOCS_URL;
    const openFiles = new Map<string, string>();
    const diskTexts = new Map<string, Promise<string>>();
    const parseCache = new ParseCache();
    let version = 0;
    let cached: { version: number; index: Promise<Index> } | undefined;

    const changed = () => { version++; };

    async function readFile(path: string): Promise<string> {
        const open = openFiles.get(path);
        if (open !== undefined) return open;
        let text = diskTexts.get(path);
        if (!text) {
            text = files.readText(path);
            diskTexts.set(path, text);
            // Don't cache a failed read
            text.catch(() => diskTexts.delete(path));
        }
        return text;
    }

    // The compiler's ExternalFiles, resolving @import patterns and @ui paths against the main
    // file's folder and never importing a file twice, as the CLI does.
    function externalFiles(texts: Map<string, string>, mainFile: string, storyFiles: string[]): ExternalFiles {
        const baseDir = dirname(mainFile);
        const included = new Set([mainFile]);
        const matched = new Set<string>(storyFiles);
        return {
            async getMatchingFilenames(pattern: string) {
                const resolved = resolvePath(baseDir, pattern);
                if (resolved === null) return [];
                const regex = globToRegExp(resolved);
                const paths = await listPaths();
                const result = [...paths].filter(p => regex.test(p) && !included.has(p)).sort();
                for (const p of result) matched.add(p);
                return result;
            },
            async getContent(filename: string) {
                const path = matched.has(filename) ? filename : resolvePath(baseDir, filename);
                if (path === null) return "";
                included.add(path);
                try {
                    const text = await readFile(path);
                    texts.set(path, text);
                    return text;
                }
                catch {
                    return "";
                }
            },
            getLocalFilename: (filename: string) => relativePath(baseDir, filename),
        };
    }

    async function listPaths(): Promise<Set<string>> {
        const paths = new Set((await files.list()).map(f => f.path));
        for (const open of openFiles.keys()) paths.add(open);
        return paths;
    }

    async function getProject(): Promise<ProjectInfo> {
        const fallback: ProjectInfo = { mainFile, storyFiles: [], excludedFiles: [] };
        const paths = await listPaths();
        if (!paths.has(PROJECT_FILENAME)) return fallback;
        let text: string;
        try {
            text = await readFile(PROJECT_FILENAME);
        }
        catch {
            return fallback;
        }
        const parsed = parseProjectFile(text);
        if (!parsed.success) return { ...fallback, error: parsed.error };
        const project = parsed.project;
        const story = getStoryFiles(project, paths);
        return {
            projectFile: project, mainFile: project.main, storyFiles: storyFileList(story), excludedFiles: story.excluded,
            ...(parsed.warnings ? { warnings: parsed.warnings } : {}),
        };
    }

    async function buildIndex(): Promise<Index> {
        const texts = new Map<string, string>();
        const project = await getProject();
        const mainFile = project.mainFile;
        let script = "";
        try {
            script = await readFile(mainFile);
        }
        catch {
            // A missing main file analyses as an empty story
        }
        texts.set(mainFile, script);

        const analysis = await analyse({
            script,
            scriptBaseFilename: mainFile,
            externalFiles: externalFiles(texts, mainFile, project.storyFiles),
            parseCache,
            recover: true,
            ...(project.projectFile ? { storyFiles: project.storyFiles } : {}),
            expressions: !!project.projectFile,
            ...(project.projectFile?.ignore ? { ignore: project.projectFile.ignore } : {}),
        });
        for (const warning of [...project.warnings ?? []].reverse()) {
            analysis.diagnostics.unshift({
                file: PROJECT_FILENAME,
                range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
                severity: "warning",
                code: "squiffy/project-file",
                message: warning,
            });
        }
        if (project.error) {
            // A broken squiffy.json stops the story building, as it does in the CLI
            analysis.success = false;
            analysis.diagnostics.unshift({
                file: PROJECT_FILENAME,
                range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
                severity: "error",
                code: "squiffy/project-file",
                message: project.error,
            });
        }

        const index: Index = {
            analysis,
            project,
            files: new Map(),
            texts,
            sectionNames: analysis.sections.map(s => s.name),
            sections: new Map(),
            nodeNames: new Map(),
            usages: [],
            attributes: new Set(),
            snippets: [],
        };

        for (const file of analysis.files) {
            if (file.filename !== undefined && !index.files.has(file.filename)) {
                index.files.set(file.filename, file);
            }
        }
        for (const section of analysis.sections) {
            index.sections.set(section.name, {
                file: section.file,
                node: section.node,
                passages: new Map(section.passages.map(p => [p.name, p.node])),
            });
            if (section.node) index.nodeNames.set(section.node, section.name);
        }

        // An attribute, and for a value inside an object, the object too: hero.hp adds hero
        const addAttribute = (name: string) => {
            const parts = name.split(".");
            for (let i = 1; i <= parts.length; i++) {
                if (parts[i - 1]) index.attributes.add(parts.slice(0, i).join("."));
            }
        };

        for (const [path, file] of index.files) {
            for (const node of [file.preamble, ...file.sections]) {
                if (node.type == "snippet") {
                    index.snippets.push({ file: path, node });
                    continue;
                }
                for (const container of [node, ...node.passages]) {
                    for (const link of container.links) {
                        index.usages.push({ file: path, container, sectionNode: node, link });
                        const comma = link.target.indexOf(",");
                        const setters = comma == -1 ? [] : splitWithOffsets(link.target.substring(comma + 1)).map(part => part.text);
                        for (const setter of setters) {
                            addAttribute(attributeName(setter));
                        }
                    }
                    for (const embed of container.embeds) {
                        index.usages.push({ file: path, container, sectionNode: node, embed });
                    }
                    for (const goto of container.gotos) {
                        index.usages.push({ file: path, container, sectionNode: node, goto });
                    }
                    for (const deactivate of container.deactivates) {
                        index.usages.push({ file: path, container, sectionNode: node, deactivate });
                    }
                    for (const seen of container.seens ?? []) {
                        index.usages.push({ file: path, container, sectionNode: node, seen });
                    }
                    for (const statement of container.body) {
                        if (statement.type == "attribute") {
                            addAttribute(attributeName(statement.value));
                        }
                        else if (statement.type == "js") {
                            for (const match of statement.code.matchAll(/\bset\(\s*["']([^"']+)["']/g)) {
                                index.attributes.add(match[1]);
                            }
                        }
                    }
                }
            }
        }

        return index;
    }

    function getIndex(): Promise<Index> {
        if (!cached || cached.version != version) {
            cached = { version, index: buildIndex() };
        }
        return cached.index;
    }

    // The syntax tree of a file, whether or not it's part of the story
    async function getFile(index: Index, path: string): Promise<{ file: SquiffyFile; text: string } | undefined> {
        const file = index.files.get(path);
        if (file) return { file, text: index.texts.get(path) ?? "" };
        try {
            const text = await readFile(path);
            return { file: parseCache.parse(text, path), text };
        }
        catch {
            return undefined;
        }
    }

    function getGraph(index: Index) {
        if (!index.graph) {
            const source = {
                files: index.files,
                sections: index.sections,
                nodeNames: index.nodeNames,
                usages: index.usages,
                start: index.analysis.start,
                panels: index.project.projectFile?.panels?.map(panel => panel.passage),
                resolve: (usage: GraphUsage) => resolveUsage(index, usage as Usage),
            };
            const graph = buildStoryGraph(source);
            const diagnostics = [...storyGraphDiagnostics(graph), ...firstScreenSoundDiagnostics(source)];
            const ignored = ignoredDiagnostics(index.analysis.files, diagnostics, index.project.projectFile?.ignore);
            index.graph = { graph, diagnostics: diagnostics.filter(d => !ignored.has(d)) };
        }
        return index.graph;
    }

    // The analysis's diagnostics, and the story graph's
    function allDiagnostics(index: Index) {
        return [...index.analysis.diagnostics, ...getGraph(index).diagnostics];
    }

    // The passages a passage link or embed in this section can reach
    function passagesOf(index: Index, sectionNode: SectionNode) {
        const name = index.nodeNames.get(sectionNode);
        return name === undefined ? undefined : index.sections.get(name)?.passages;
    }

    function resolveUsage(index: Index, usage: Usage): SymbolRef | undefined {
        const sectionName = index.nodeNames.get(usage.sectionNode);
        if (usage.embed || usage.seen) {
            const name = (usage.embed ?? usage.seen)!.name;
            const passages = passagesOf(index, usage.sectionNode);
            // Like the runtime, an embed in the master section finds a section before a passage
            // beside it, so a panel can embed a section with the same name as its passage
            const sectionFirst = usage.embed && sectionName === "" && index.sections.has(name);
            if (sectionName !== undefined && passages?.has(name) && !sectionFirst) return { kind: "passage", section: sectionName, name };
            if (index.sections.has(name)) return { kind: "section", name };
            // Like the runtime, the master section's passages can be embedded from any section
            if (index.sections.get("")?.passages.has(name)) return { kind: "passage", section: "", name };
            // seen and visits go by name alone, so they can name a passage in another section,
            // if only one section has a passage of that name
            if (usage.seen) {
                const owners = [...index.sections].filter(([, section]) => section.passages.has(name));
                if (owners.length == 1) return { kind: "passage", section: owners[0][0], name };
            }
            return undefined;
        }
        if (usage.goto) {
            const name = usage.goto.name;
            return name && index.sections.has(name) ? { kind: "section", name } : undefined;
        }
        if (usage.deactivate) {
            const name = usage.deactivate.name;
            const passages = passagesOf(index, usage.sectionNode);
            return sectionName !== undefined && passages?.has(name) ? { kind: "passage", section: sectionName, name } : undefined;
        }
        const link = usage.link!;
        if (link.linkType == "section") {
            if (link.form == "next") {
                if (sectionName === undefined) return undefined;
                if (!index.sectionOrder) {
                    // The first place of each name, as indexOf would give
                    index.sectionOrder = new Map();
                    index.sectionNames.forEach((name, i) => { if (!index.sectionOrder!.has(name)) index.sectionOrder!.set(name, i); });
                }
                const next = index.sectionNames[(index.sectionOrder.get(sectionName) ?? -1) + 1];
                return next === undefined ? undefined : { kind: "section", name: next };
            }
            const name = resolveName(link.target, n => index.sections.has(n));
            return name === undefined ? undefined : { kind: "section", name };
        }
        const passages = passagesOf(index, usage.sectionNode);
        if (sectionName === undefined || !passages) return undefined;
        const name = resolveName(link.target, n => passages.has(n));
        if (name !== undefined) return { kind: "passage", section: sectionName, name };
        // Like the runtime, a passage link can go to one of the master section's passages
        const masterPassages = index.sections.get("")?.passages;
        const masterName = masterPassages && resolveName(link.target, n => masterPassages.has(n));
        return masterName === undefined ? undefined : { kind: "passage", section: "", name: masterName };
    }

    // Where a symbol is defined: the name in its header.
    function definitionOf(index: Index, symbol: SymbolRef): Location | undefined {
        if (symbol.kind == "section") {
            const section = index.sections.get(symbol.name);
            if (!section?.node) return undefined;
            const range = section.node.nameRange ?? section.node.header?.range ?? section.node.range;
            return { file: section.file, range };
        }
        const section = index.sections.get(symbol.section);
        const passage = section?.passages.get(symbol.name);
        if (!section || !passage) return undefined;
        return { file: section.file, range: passage.nameRange };
    }

    // What's at a position: a link, an embed, a goto, or the name in a section or passage header.
    async function symbolAt(index: Index, path: string, position: Position): Promise<{ symbol: SymbolRef; range: Range; usage?: Usage } | undefined> {
        for (const usage of index.usages) {
            if (usage.file != path) continue;
            const range = usageRange(usage);
            if (!contains(range, position)) continue;
            const symbol = resolveUsage(index, usage);
            return symbol ? { symbol, range, usage } : undefined;
        }
        const tree = await getFile(index, path);
        if (!tree) return undefined;
        for (const node of tree.file.sections) {
            if (node.type != "section") continue;
            if (node.nameRange && contains(node.nameRange, position)) {
                const name = index.nodeNames.get(node);
                return name === undefined ? undefined : { symbol: { kind: "section", name }, range: node.nameRange };
            }
        }
        for (const node of [tree.file.preamble, ...tree.file.sections]) {
            if (node.type != "section") continue;
            for (const passage of node.passages) {
                if (contains(passage.nameRange, position)) {
                    const section = index.nodeNames.get(node);
                    return section === undefined ? undefined : { symbol: { kind: "passage", section, name: passage.name }, range: passage.nameRange };
                }
            }
        }
        return undefined;
    }

    // The range of the name within a link's target, for rename. Undefined if it can't be found
    // exactly, e.g. a target that spans lines.
    function nameRangeInLink(index: Index, usage: Usage, name: string): Range | undefined {
        if (usage.embed) return usage.embed.nameRange;
        if (usage.goto) return usage.goto.nameRange;
        if (usage.deactivate) return usage.deactivate.nameRange;
        if (usage.seen) return usage.seen.nameRange;
        const link = usage.link!;
        if (link.form == "next") return undefined;
        const range = link.targetRange;
        if (range.start.line != range.end.line) return undefined;
        const offset = link.target.length - link.target.trimStart().length;
        const start = range.start.character + offset;
        const line = (index.texts.get(usage.file) ?? "").split("\n")[range.start.line] ?? "";
        if (line.substring(start, start + name.length) != name) return undefined;
        return lineRange(range.start.line, start, start + name.length);
    }

    function referencesTo(index: Index, symbol: SymbolRef, includeDeclaration: boolean): Location[] {
        const result: Location[] = [];
        if (includeDeclaration) {
            const definition = definitionOf(index, symbol);
            if (definition) result.push(definition);
        }
        result.push(...linksTo(index, symbol));
        return result;
    }

    // New Location objects each time, as the cached ones are shared between calls
    function linksTo(index: Index, symbol: SymbolRef): Location[] {
        return (referencesByKey(index).get(symbolKey(symbol)) ?? []).map(location => ({ ...location }));
    }

    function referencesByKey(index: Index): Map<string, Location[]> {
        if (!index.references) {
            index.references = new Map();
            for (const usage of index.usages) {
                const target = resolveUsage(index, usage);
                if (!target) continue;
                const key = symbolKey(target);
                let locations = index.references.get(key);
                if (!locations) index.references.set(key, locations = []);
                locations.push({ file: usage.file, range: usageRange(usage) });
            }
        }
        return index.references;
    }

    function addEdit(edit: WorkspaceEdit, file: string, textEdit: TextEdit) {
        (edit[file] ??= []).push(textEdit);
    }

    // The section and passage containing a position in a file
    function containerAt(file: SquiffyFile, position: Position): { section?: SectionNode; snippet?: SnippetNode; passage?: PassageNode } {
        let current: SectionNode | SnippetNode = file.preamble;
        for (const node of file.sections) {
            if (node.range.start.line <= position.line) current = node;
        }
        if (current.type == "snippet") return { snippet: current };
        let passage: PassageNode | undefined;
        for (const p of current.passages) {
            if (p.range.start.line <= position.line) passage = p;
        }
        return { section: current, passage };
    }

    // The master section, [[]]:, if the story has one
    function masterSection(index: Index): { file: string; node: SectionNode } | undefined {
        for (const [file, tree] of index.files) {
            for (const node of tree.sections) {
                if (node.type == "section" && node.header?.type == "section-header" && node.header.name == "") return { file, node };
            }
        }
        return undefined;
    }

    // Adds a squiffy-ignore comment to a section: before its text, as a line of text before
    // @set and JavaScript would stop them being read as such, or after them if it has no text
    function ignoreCommentEdit(section: SectionNode, lines: string[], comment: string): TextEdit {
        const text = section.body.find(n => n.type == "text");
        if (text) return { range: lineRange(text.range.start.line, 0, 0), newText: `${comment}\n` };
        // The text before a file's first header has no header line, so with nothing in it, the top of the file
        const last = section.body[section.body.length - 1] ?? section.header;
        if (!last) return { range: lineRange(0, 0, 0), newText: `${comment}\n` };
        const line = last.range.end.line;
        return { range: lineRange(line, lines[line].length, lines[line].length), newText: `\n${comment}` };
    }

    function firstLines(node: SectionNode | PassageNode, count: number) {
        return node.body.filter(n => n.type == "text").map(n => n.text).join("\n").trim().split("\n").slice(0, count).join("\n");
    }

    return {
        updateFile(path, text) {
            if (text === undefined) openFiles.delete(path);
            else openFiles.set(path, text);
            changed();
        },

        fileChanged(path) {
            diskTexts.delete(path);
            changed();
        },

        setMainFile(path) {
            mainFile = path;
            changed();
        },

        async getProjectInfo() {
            return (await getIndex()).project;
        },

        async getAnalysis() {
            return (await getIndex()).analysis;
        },

        async getPreviewStory() {
            const { analysis, project } = await getIndex();
            if (!analysis.success) {
                return { success: false, errors: analysis.diagnostics.filter(d => d.severity == "error").map(formatDiagnostic) };
            }
            const { projectFile } = project;
            const result = emit(analysis, { panels: projectFile?.panels, settings: projectFile?.settings, persistent: projectFile?.persistent, headerTitle: projectFile?.headerTitle });
            const info = result.getUiInfo();
            // The story's own stylesheets and scripts are named relative to the main file. One that
            // can't be read is left out, as the compiler does.
            const readAll = async (names: string[], stylesheets: boolean) => {
                const texts = await Promise.all(names.map(async name => {
                    const path = resolvePath(dirname(project.mainFile), name);
                    if (path === null) return undefined;
                    try {
                        const text = await readFile(path);
                        return stylesheets ? rewriteCssUrls(text, url => resolveCssUrl(name, url) ?? undefined) : text;
                    }
                    catch {
                        return undefined;
                    }
                }));
                return texts.filter((t): t is string => t !== undefined);
            };
            const [css, scripts] = await Promise.all([readAll(info.externalStylesheets, true), readAll(info.externalScripts, false)]);
            return { success: true, js: await result.getJs(true), css, scripts };
        },

        async getPublishedFiles() {
            const { analysis, project } = await getIndex();
            const paths = (await files.list()).map(f => f.path);
            // Each file by its path, and by its path in lower case, as a story's names for its
            // files match whatever case they have on Windows and macOS (as the CLI finds them)
            const there = new Map<string, string>();
            for (const path of paths) there.set(path.toLowerCase(), path);
            for (const path of paths) there.set(path, path);
            const actual = (path: string) => there.get(path) ?? there.get(path.toLowerCase());
            const mainFolder = dirname(project.mainFile);
            const fromMain = (name: string) => resolvePath(mainFolder, name);
            const story = new Set<string>([project.mainFile, PROJECT_FILENAME]);
            for (const file of analysis.files) if (file.filename) story.add(file.filename);
            // These are paths in the project already
            for (const path of [...analysis.stylesheets, ...analysis.scripts]) story.add(path);
            const assets = new Set<string>();
            if (analysis.success) {
                const { projectFile } = project;
                // With the @test sections, which a link's player keeps, so their pictures are there
                const result = emit(analysis, { panels: projectFile?.panels, settings: projectFile?.settings, persistent: projectFile?.persistent, headerTitle: projectFile?.headerTitle });
                // The stylesheets and scripts it @imports, named from the main file's folder
                const { externalStylesheets, externalScripts } = result.getUiInfo();
                for (const name of [...externalStylesheets, ...externalScripts]) {
                    const path = fromMain(name);
                    if (path !== null) story.add(path);
                }
                const read = async (name: string) => {
                    const path = fromMain(name);
                    const found = path === null ? undefined : actual(path);
                    return found === undefined ? undefined : readFile(found).catch(() => undefined);
                };
                // The files below the main file's folder, by their paths from it
                const prefix = mainFolder ? mainFolder + "/" : "";
                const candidates = paths.filter(path => path.startsWith(prefix)).map(path => path.slice(prefix.length));
                for (const name of await storyAssetPaths(result, read, projectFile?.cover, candidates)) {
                    const path = fromMain(name);
                    if (path !== null) assets.add(path);
                }
            }
            const existing = (names: Iterable<string>) => [...new Set([...names].map(actual).filter(path => path !== undefined))];
            const storyFiles = existing(story);
            return { story: storyFiles.sort(), assets: existing(assets).filter(path => !storyFiles.includes(path)).sort() };
        },

        async getDiagnostics(path) {
            const index = await getIndex();
            return allDiagnostics(index).filter(d => d.file == path);
        },

        async getAllDiagnostics() {
            return allDiagnostics(await getIndex());
        },

        async getDocumentSymbols(path) {
            const index = await getIndex();
            const tree = await getFile(index, path);
            if (!tree) return [];
            const { file } = tree;
            const symbols: DocumentSymbol[] = [];

            const passageSymbols = (node: SectionNode) => node.passages.map((p): DocumentSymbol => ({
                name: p.name, kind: "passage", range: p.range, selectionRange: p.nameRange, children: [],
            }));

            for (const node of [file.preamble, ...file.sections]) {
                if (node.type == "snippet") {
                    symbols.push({ name: node.name, kind: "snippet", range: node.range, selectionRange: node.nameRange, children: [] });
                    continue;
                }
                for (const statement of node.body) {
                    if (statement.type == "title") {
                        symbols.push({ name: statement.value, kind: "title", range: statement.range, selectionRange: statement.valueRange, children: [] });
                    }
                }
                for (const passage of node.passages) {
                    for (const statement of passage.body) {
                        if (statement.type == "title") {
                            symbols.push({ name: statement.value, kind: "title", range: statement.range, selectionRange: statement.valueRange, children: [] });
                        }
                    }
                }
                const storyName = index.nodeNames.get(node);
                if (node.kind == "preamble") {
                    // Only a section if the story made it one (the main file's _default section)
                    if (storyName === undefined) continue;
                    symbols.push({ name: storyName, kind: "section", detail: "(Start)", range: node.range, selectionRange: node.range, children: passageSymbols(node) });
                    continue;
                }
                const header = node.header!;
                // A [[]]: header is the master section, as the VS Code extension's Sections view calls it (#696)
                const detail = header.type == "continue" ? `+++${header.text}` : header.type == "separator" ? "---"
                    : node.name === "" ? "Master section" : undefined;
                symbols.push({
                    name: node.name ?? storyName ?? detail ?? "",
                    kind: "section",
                    ...((node.kind != "named" || node.name === "") && detail ? { detail } : {}),
                    range: node.range,
                    selectionRange: node.nameRange ?? header.range,
                    children: passageSymbols(node),
                });
            }
            return symbols;
        },

        async getDefinition(path, position) {
            const index = await getIndex();
            const found = await symbolAt(index, path, position);
            return found && definitionOf(index, found.symbol);
        },

        async getReferences(path, position, includeDeclaration = true) {
            const index = await getIndex();
            const found = await symbolAt(index, path, position);
            return found ? referencesTo(index, found.symbol, includeDeclaration) : [];
        },

        async getReferencesTo({ section, passage }) {
            const index = await getIndex();
            const symbol: SymbolRef = passage === undefined ? { kind: "section", name: section } : { kind: "passage", section, name: passage };
            return linksTo(index, symbol);
        },

        async getRenameTarget(path, position) {
            const index = await getIndex();
            const found = await symbolAt(index, path, position);
            if (!found) return undefined;
            const name = found.symbol.name;
            const range = found.usage ? nameRangeInLink(index, found.usage, name) ?? found.range : found.range;
            return { name, range };
        },

        async getRenameEdits(path, position, newName) {
            const index = await getIndex();
            const found = await symbolAt(index, path, position);
            if (!found) return undefined;
            const { symbol } = found;

            if (newName != newName.trim() || !newName) return { error: "A name can't be empty or start or end with a space." };
            if (/[[\]\n,"]/.test(newName)) return { error: "A name can't contain [, ], a comma or a double quote." };
            if (symbol.kind == "passage" && (symbol.name.startsWith("@") || newName.startsWith("@"))) {
                return { error: "Passages whose names start with @ are special, and can't be renamed." };
            }
            const definition = definitionOf(index, symbol);
            const definitionNode = symbol.kind == "section" ? index.sections.get(symbol.name)?.node : undefined;
            if (!definition || (symbol.kind == "section" && !definitionNode?.nameRange)) {
                return { error: `'${symbol.name}' doesn't have a name of its own to rename.` };
            }
            const exists = symbol.kind == "section"
                ? index.sections.has(newName)
                : index.sections.get(symbol.section)?.passages.has(newName);
            if (exists && newName != symbol.name) {
                return { error: `There's already a ${symbol.kind} called '${newName}'.` };
            }

            const edit: WorkspaceEdit = {};
            addEdit(edit, definition.file, { range: definition.range, newText: newName });
            for (const usage of index.usages) {
                const target = resolveUsage(index, usage);
                if (!target || !sameSymbol(target, symbol)) continue;
                const range = nameRangeInLink(index, usage, symbol.name);
                if (range) addEdit(edit, usage.file, { range, newText: newName });
            }
            return { edit };
        },

        async getCompletions(path, position) {
            const index = await getIndex();
            const tree = await getFile(index, path);
            if (!tree) return [];
            // A section, passage or snippet header names something new, so nothing on its line
            // is completed: "[my pass" there looks like the start of a passage link, but isn't one
            const headers = [tree.file.preamble, ...tree.file.sections].flatMap((node): ({ range: Range } | undefined)[] =>
                node.type == "snippet" ? [node.header] : [node.header, ...node.passages.map(p => p.header)]);
            if (headers.some(header => header?.range.start.line == position.line)) return [];
            const lines = tree.text.replace(/\r/g, "").split("\n");
            const lineText = lines[position.line] ?? "";
            const prefix = lineText.substring(0, position.character);
            const { section } = containerAt(tree.file, position);
            const sectionName = section && index.nodeNames.get(section);
            const replace = (typed: string): Range => lineRange(position.line, position.character - typed.length, position.character);

            // Not the names the story gives the text before the first section and the sections
            // without names of their own (#696), which the author never wrote, nor the master section
            const sectionItems = (typed: string): CompletionItem[] => index.sectionNames
                .filter(name => name != "" && name != "_default" && !name.startsWith("_continue"))
                .map(name => ({ label: name, kind: "section", range: replace(typed) }));
            const passageItems = (typed: string): CompletionItem[] => {
                const passages = sectionName === undefined ? undefined : index.sections.get(sectionName)?.passages;
                return [...(passages?.keys() ?? [])]
                    .filter(name => !name.startsWith("@"))
                    .map(name => ({ label: name, kind: "passage", range: replace(typed) }));
            };

            let match;
            if ((match = /\{\{~?\s*#?embed\s+["']([^"']*)$/.exec(prefix))) {
                return [...passageItems(match[1]), ...sectionItems(match[1])];
            }
            // {{seen "name"}}, (visits "name") etc., which take a section or passage (#377)
            if ((match = /(?:\{\{~?|\()\s*(?:seen|visits)\s+["']([^"']*)$/.exec(prefix))) {
                return [...passageItems(match[1]), ...sectionItems(match[1])];
            }
            // (passages "section") and (tags "name") (#527)
            if ((match = /(?:\{\{~?|\()\s*passages\s+["']([^"']*)$/.exec(prefix))) {
                return sectionItems(match[1]);
            }
            if ((match = /(?:\{\{~?|\()\s*tags\s+["']([^"']*)$/.exec(prefix))) {
                return [...passageItems(match[1]), ...sectionItems(match[1])];
            }
            if ((match = /\{\{~?\s*goto\s+["']([^"']*)$/.exec(prefix))) {
                return sectionItems(match[1]);
            }
            if ((match = /\{\{~?\s*deactivate\s+["']([^"']*)$/.exec(prefix))) {
                return passageItems(match[1]);
            }
            // A text box that goes somewhere when Enter is pressed (#454)
            if ((match = /<input\b[^>]*\sdata-(section|passage)\s*=\s*["']([^"']*)$/i.exec(prefix))) {
                return match[1].toLowerCase() == "section" ? sectionItems(match[2]) : passageItems(match[2]);
            }
            if ((match = /\[\[[^\]]*\]\]\(([^),]*)$/.exec(prefix))) {
                return sectionItems(match[1]);
            }
            if ((match = /(?<![![])\[[^\]]*\]\(([^),]*)$/.exec(prefix))) {
                return passageItems(match[1]);
            }
            if ((match = /\[\[([^\]>]*)$/.exec(prefix))) {
                return sectionItems(match[1]);
            }
            if ((match = /(?<![![])\[([^[\]]*)$/.exec(prefix))) {
                return passageItems(match[1]);
            }
            const textBefore = [...lines.slice(0, position.line), prefix].join("\n");
            const helpers = helperCompletions(textBefore, lineText.substring(position.character), position, [...index.attributes], docsUrl);
            if (helpers) return helpers;
            const args = argumentCompletions(prefix, lineText.substring(position.character), position, [...index.attributes]);
            if (args) return args;
            if ((match = /^\s*(@\w*)$/.exec(prefix))) {
                return DIRECTIVES.map(([name, detail]) => ({
                    label: `@${name}`, kind: "directive", detail, range: replace(match![1]),
                }));
            }
            if ((match = /^\s*@(?:set|unset|inc|dec)\s+(?:not\s+)?([^\s=]*)$/.exec(prefix))) {
                return [...index.attributes].sort().map(name => ({ label: name, kind: "attribute", range: replace(match![1]) }));
            }
            if ((match = /^(\w*)$/.exec(prefix))) {
                return [
                    ...index.snippets.map(({ node }): CompletionItem => ({
                        label: node.name,
                        kind: "snippet",
                        insertText: node.content.replace(/\s+$/, ""),
                        range: replace(match![1]),
                    })),
                    ...BUILT_IN_SNIPPETS.map((snippet): CompletionItem => ({
                        label: snippet.prefix,
                        kind: "snippet",
                        detail: snippet.name,
                        insertText: snippet.body,
                        isSnippet: true,
                        range: replace(match![1]),
                    })),
                ];
            }
            return [];
        },

        async getHover(path, position) {
            const index = await getIndex();
            // A helper's name, which comes before the section it may name, as in (seen "name")
            const tree = await getFile(index, path);
            const line = tree?.text.replace(/\r/g, "").split("\n")[position.line];
            const helper = line === undefined ? undefined : helperAt(line, position.character);
            if (helper) return { contents: helperDocs(helper.name, docsUrl, true), range: lineRange(position.line, helper.start, helper.end) };
            const found = await symbolAt(index, path, position);
            if (!found?.usage) return undefined;
            const { symbol } = found;
            let node: SectionNode | PassageNode | undefined;
            let heading: string;
            if (symbol.kind == "section") {
                node = index.sections.get(symbol.name)?.node;
                heading = `[[${symbol.name}]]`;
            }
            else {
                node = index.sections.get(symbol.section)?.passages.get(symbol.name);
                heading = `[${symbol.name}] in [[${symbol.section}]]`;
            }
            if (!node) return undefined;
            const preview = firstLines(node, 5);
            return { contents: preview ? `**${heading}**\n\n${preview}` : `**${heading}**`, range: found.range };
        },

        async getFoldingRanges(path) {
            const index = await getIndex();
            const tree = await getFile(index, path);
            if (!tree) return [];
            const lines = tree.text.replace(/\r/g, "").split("\n");
            const ranges: FoldingRange[] = [];
            const add = (range: Range) => {
                let end = range.end.line;
                while (end > range.start.line && !lines[end]?.trim()) end--;
                if (end > range.start.line) ranges.push({ startLine: range.start.line, endLine: end });
            };
            for (const node of tree.file.sections) {
                add(node.range);
                if (node.type == "section") node.passages.forEach(p => add(p.range));
            }
            tree.file.preamble.passages.forEach(p => add(p.range));
            return ranges;
        },

        async getCodeActions(path, range) {
            const index = await getIndex();
            const tree = await getFile(index, path);
            if (!tree) return [];
            const actions: CodeAction[] = [];
            const diagnostics = allDiagnostics(index).filter(d => d.file == path && overlaps(d.range, range));
            const v5 = findV5Syntax(tree.text);
            const lines = tree.text.replace(/\r/g, "").split("\n");

            for (const diagnostic of diagnostics) {
                // Twine's [[text->target]]: rewritten as Squiffy's [[text]](target) (#711)
                if (diagnostic.code == "squiffy/twine-syntax") {
                    const usage = index.usages.find(u => u.file == path && u.link
                        && comparePositions(u.link.range.start, diagnostic.range.start) == 0);
                    const parts = usage?.link ? twineLinkParts(usage.link.target) : null;
                    if (!usage?.link || !parts) continue;
                    const newText = squiffyLinkFor(parts);
                    const edit: WorkspaceEdit = {};
                    addEdit(edit, path, { range: usage.link.range, newText });
                    actions.push({ title: `Change to ${newText}`, kind: "quickfix", diagnostic, edit, isPreferred: true });
                    continue;
                }
                if (diagnostic.code == "squiffy/unknown-section-link" || diagnostic.code == "squiffy/unknown-passage-link") {
                    const usage = index.usages.find(u => u.file == path && u.link
                        && comparePositions(u.link.range.start, diagnostic.range.start) == 0);
                    if (!usage?.link) continue;
                    const name = intendedName(usage.link.target);
                    if (!name) continue;
                    const edit: WorkspaceEdit = {};
                    if (diagnostic.code == "squiffy/unknown-section-link") {
                        // Where the story map would put it: after the link's section, or the
                        // sections it already leads to
                        const graph = getGraph(index).graph;
                        const sectionName = index.nodeNames.get(usage.sectionNode);
                        const from = sectionName === undefined ? undefined : graph.nodes.find(n => n.kind == "section" && n.name == sectionName);
                        const place = placeNewSection(graph, { from, file: path });
                        addEdit(edit, path, insertHeaderEdit(tree.text, place.afterLine, `[[${name}]]:`));
                        actions.push({ title: `Create section '${name}'`, kind: "quickfix", diagnostic, edit, isPreferred: true, create: { kind: "section", name } });
                    }
                    else {
                        // At the end of the section the link is in
                        const end = usage.sectionNode.range.end;
                        const blank = !lines[end.line]?.trim();
                        addEdit(edit, path, { range: { start: end, end }, newText: `${blank ? "" : "\n\n"}[${name}]:\n` });
                        actions.push({ title: `Create passage '${name}'`, kind: "quickfix", diagnostic, edit, isPreferred: true, create: { kind: "passage", name } });
                    }
                }
                else if (diagnostic.code == "squiffy/at-attribute") {
                    const start = diagnostic.range.start;
                    const name = lines[start.line].substring(start.character + 1, diagnostic.range.end.character);
                    const edit: WorkspaceEdit = {};
                    addEdit(edit, path, { range: { start, end: { line: start.line, character: start.character + 1 } }, newText: "" });
                    actions.push({ title: `Change to ${name}`, kind: "quickfix", diagnostic, edit, isPreferred: true });
                }
                else if (diagnostic.code == "squiffy/unquoted-text") {
                    const start = diagnostic.range.start;
                    const found = findUnquotedText(tree.file, () => false)
                        .find(u => comparePositions(u.range.start, start) == 0);
                    if (!found?.quoted) continue;
                    const edit: WorkspaceEdit = {};
                    addEdit(edit, path, { range: found.range, newText: found.quoted });
                    actions.push({ title: `Change to ${found.quoted}`, kind: "quickfix", diagnostic, edit, isPreferred: true });
                }
                else if (diagnostic.code == "squiffy/v5-syntax") {
                    const line = diagnostic.range.start.line;
                    const match = v5.find(m => m.line == line + 1
                        && lines[line].substring(diagnostic.range.start.character).startsWith(m.text));
                    if (!match?.suggestion || match.text.includes("\n")) continue;
                    const start = diagnostic.range.start;
                    const edit: WorkspaceEdit = {};
                    addEdit(edit, path, {
                        range: { start, end: { line, character: start.character + match.text.length } },
                        newText: match.suggestion,
                    });
                    actions.push({ title: `Convert to ${match.suggestion}`, kind: "quickfix", diagnostic, edit, isPreferred: true });
                }
            }

            for (const diagnostic of diagnostics) {
                if (diagnostic.code != "squiffy/dead-end") continue;
                const { section } = containerAt(tree.file, diagnostic.range.start);
                if (!section) continue;
                // A line after the header, or at the top of the file for the text before the first section
                const line = section.header ? section.header.range.start.line + 1 : 0;
                const edit: WorkspaceEdit = {};
                addEdit(edit, path, line < lines.length
                    ? { range: lineRange(line, 0, 0), newText: "@end\n" }
                    : { range: lineRange(line - 1, lines[line - 1].length, lines[line - 1].length), newText: "\n@end" });
                actions.push({ title: "Mark this section as an ending", kind: "quickfix", diagnostic, edit, isPreferred: true });
            }

            for (const diagnostic of diagnostics) {
                if (diagnostic.code != "squiffy/end-with-way-out") continue;
                // The whole line, including its line break
                const line = diagnostic.range.start.line;
                const end = line + 1 < lines.length ? { line: line + 1, character: 0 } : { line, character: lines[line].length };
                const start = line + 1 < lines.length || line == 0 ? { line, character: 0 } : { line: line - 1, character: lines[line - 1].length };
                const edit: WorkspaceEdit = {};
                addEdit(edit, path, { range: { start, end }, newText: "" });
                actions.push({ title: "Take out the @end", kind: "quickfix", diagnostic, edit, isPreferred: true });
            }

            for (const diagnostic of diagnostics) {
                if (diagnostic.code != "squiffy/redundant-import") continue;
                // Remove the whole line, including its line break
                const line = diagnostic.range.start.line;
                const end = line + 1 < lines.length ? { line: line + 1, character: 0 } : { line, character: lines[line].length };
                const start = line + 1 < lines.length || line == 0 ? { line, character: 0 } : { line: line - 1, character: lines[line - 1].length };
                const edit: WorkspaceEdit = {};
                addEdit(edit, path, { range: { start, end }, newText: "" });
                actions.push({ title: "Remove this @import", kind: "quickfix", diagnostic, edit, isPreferred: true });
            }

            // A warning that may be what the author meant can be turned off with a squiffy-ignore
            // comment, in the section it's in, and an unknown name everywhere: with a comment in
            // the master section, or, in a story without one, in squiffy.json's "ignore" (#697).
            // (Any warning can, but for the others there's a fix.)
            const projectText = index.project.projectFile && diagnostics.some(d => d.code == "squiffy/unknown-name")
                ? await readFile(PROJECT_FILENAME).catch(() => undefined) : undefined;
            for (const diagnostic of diagnostics) {
                if (!IGNORE_ACTION_CODES.has(diagnostic.code)) continue;
                const { section } = containerAt(tree.file, diagnostic.range.start);
                const code = diagnostic.code.replace(/^squiffy\//, "");
                const comment = `{{!-- squiffy-ignore ${code}${diagnostic.subject ? ` ${diagnostic.subject}` : ""} --}}`;
                const what = diagnostic.code == "squiffy/unknown-name" ? `{{${diagnostic.subject}}}` : "this warning";
                // Not the master section, where "everywhere" below is the fix. Text before a file's
                // first header counts as a section of its own, which a comment there turns it off for (#697)
                if (section && !(section.header?.type == "section-header" && section.header.name == "")) {
                    const edit: WorkspaceEdit = {};
                    addEdit(edit, path, ignoreCommentEdit(section, lines, comment));
                    actions.push({ title: `Ignore ${what} in this section`, kind: "quickfix", diagnostic, edit });
                }
                if (diagnostic.code == "squiffy/unknown-name") {
                    const master = masterSection(index);
                    const masterText = master && index.texts.get(master.file);
                    const edit: WorkspaceEdit = {};
                    if (master && masterText !== undefined) {
                        addEdit(edit, master.file, ignoreCommentEdit(master.node, masterText.replace(/\r/g, "").split("\n"), comment));
                    }
                    else if (projectText !== undefined) {
                        const updated = updateProjectFile(projectText, { ignore: `${code}${diagnostic.subject ? ` ${diagnostic.subject}` : ""}` });
                        if (updated === undefined) continue;
                        addEdit(edit, PROJECT_FILENAME, changedPart(projectText, updated));
                    }
                    else continue;
                    actions.push({ title: `Ignore ${what} everywhere`, kind: "quickfix", diagnostic, edit });
                }
            }

            if (diagnostics.some(d => d.code == "squiffy/v5-syntax")) {
                const converted = convertV5Syntax(tree.text);
                if (converted.converted > 0) {
                    const edit: WorkspaceEdit = {};
                    addEdit(edit, path, { range: { start: { line: 0, character: 0 }, end: endOfText(tree.text) }, newText: converted.script });
                    actions.push({ title: "Convert all Squiffy 5 syntax in this file", kind: "quickfix", edit });
                }
            }
            return actions;
        },

        async getStoryGraph() {
            return getGraph(await getIndex()).graph;
        },

        async getSectionAt(path, position) {
            const index = await getIndex();
            const tree = await getFile(index, path);
            if (!tree) return undefined;
            const { section, passage } = containerAt(tree.file, position);
            if (!section) return undefined;
            const name = index.nodeNames.get(section);
            if (name === undefined) return undefined;
            return passage && index.sections.get(name)?.passages.get(passage.name) === passage
                ? { section: name, passage: passage.name }
                : { section: name };
        },
    };
}

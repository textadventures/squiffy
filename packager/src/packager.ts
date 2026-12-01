import { strToU8, zipSync } from "fflate";
import { CompileSuccess, PAGE_STRINGS, resolveCssUrl, rewriteCssUrls, type PageStrings } from "squiffy-compiler";

import squiffyRuntime from "squiffy-runtime/dist/squiffy.runtime.global.js?raw";
import runtimeCss from "squiffy-runtime/dist/squiffy.runtime.css?raw";
import htmlTemplateFile from "./index.template.html?raw";
import pageCss from "squiffy-runtime/dist/squiffy.page.css?raw";

import pkg from "../package.json" with {type: "json"};

const version = pkg.version;

export interface Package {
    files: Record<string, string>;
    zip?: Uint8Array;
}

export interface PackageOptions {
    createZip?: boolean;
    inlineHtml?: boolean;
    /**
     * Asset files used by the story (images, audio etc.), keyed by their path relative to the story,
     * e.g. "cat.png" or "images/cat.png". They're added to the zip at those paths. With inlineHtml,
     * they're embedded in index.html as data: URIs, which the runtime uses via its resolveAssetUrl option.
     * They're not added to Package.files, as those are text files, and the caller already has the assets.
     * With inlineHtml, the story's own stylesheets and scripts (@import of .css and .js files) are looked
     * for here too, and included in index.html as <style> and <script> elements.
     */
    assets?: Record<string, Uint8Array>;
    /**
     * Whether the page has a Back button, which takes the player back a section or passage at a time.
     * On unless this is false: the story's squiffy.json can turn it off with "backButton": false.
     */
    backButton?: boolean;
    /**
     * Whether the page has a Save button, which opens the Saved games dialog, where the player can
     * keep saved games and save them to files. On unless this is false: the story's squiffy.json
     * can turn it off with "saveButton": false.
     */
    saveButton?: boolean;
    /**
     * Whether the page lets anyone start at any section, for testing the story: "?start=section" on
     * its address, and the Start at menu. Off unless this is true: the story's squiffy.json turns it
     * on with "startAnywhere": true, and the CLI's --serve builds the page it shows with it.
     */
    startAnywhere?: boolean;
    /**
     * Whether a bare {{name}} that isn't set shows as a faint {{name}}, in place of nothing, for
     * the author testing the story (#712). The CLI's --serve builds the page it shows with it.
     */
    showUnsetNames?: boolean;
    /**
     * The page's own text, such as the Restart button's tooltip, from the story's squiffy.json's
     * "strings". Anything left out is in English.
     */
    strings?: PageStrings;
    /**
     * The story's IFID, from its squiffy.json's "id", which the page's <head> gives in uppercase as
     * the Treaty of Babel says an HTML story file should, so sites and tools can tell which story
     * it is whatever it's called.
     */
    id?: string;
    /** What the story is about, from squiffy.json's "description", for the page's description. */
    description?: string;
    /** Who wrote the story, from squiffy.json's "author". */
    author?: string;
    /**
     * The story's cover image, from squiffy.json's "cover": its path from the main file's folder,
     * which should be one of the assets, so it's published with the story. A single-file export
     * leaves it out, as it has no files beside it.
     */
    cover?: string;
    /**
     * Where the published story is, from squiffy.json's "url", such as
     * "https://example.com/my-story/": the page's og:url, and the address the cover's path is
     * resolved against, as link previews need a full address for the image.
     */
    url?: string;
    /**
     * The language the story is written in, from squiffy.json's "language", as a BCP 47 tag such as
     * "en" or "pt-BR": the page's <html lang>.
     */
    language?: string;
}

const mimeTypes: Record<string, string> = {
    apng: "image/apng",
    avif: "image/avif",
    bmp: "image/bmp",
    gif: "image/gif",
    ico: "image/x-icon",
    jpeg: "image/jpeg",
    jpg: "image/jpeg",
    png: "image/png",
    svg: "image/svg+xml",
    webp: "image/webp",
    aac: "audio/aac",
    flac: "audio/flac",
    m4a: "audio/mp4",
    mp3: "audio/mpeg",
    oga: "audio/ogg",
    ogg: "audio/ogg",
    opus: "audio/ogg",
    wav: "audio/wav",
    weba: "audio/webm",
    m4v: "video/mp4",
    mp4: "video/mp4",
    ogv: "video/ogg",
    webm: "video/webm",
    vtt: "text/vtt",
    otf: "font/otf",
    ttf: "font/ttf",
    woff: "font/woff",
    woff2: "font/woff2",
    pdf: "application/pdf",
    json: "application/json",
    txt: "text/plain",
};

export const getMimeType = (path: string) =>
    mimeTypes[path.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream";

// Normalises an asset path to the form the runtime will see it in story output, e.g. "./images\\cat.png" -> "images/cat.png".
// Throws for paths that would end up outside the package.
export const normaliseAssetPath = (path: string) => {
    const normalised = path.replace(/\\/g, "/").replace(/^(\.\/)+/, "");
    if (!normalised || normalised.startsWith("/") || /^[a-z]:/i.test(normalised) || normalised.split("/").includes("..")) {
        throw new Error(`Invalid asset path: ${path}`);
    }
    return normalised;
};

const toBase64 = (bytes: Uint8Array) => {
    let binary = "";
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
};

// Escapes text so that it's safe inside a quoted HTML attribute.
const escapeAttribute = (text: string) => text.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

// A path's full address, from the address of the page it's relative to. The path is a file's, so
// its folder names and file name are encoded as a URL's are (a space is %20).
const absoluteUrl = (path: string, base: string) => {
    try {
        return new URL(path, base).href;
    } catch {
        return path;
    }
};

// The <meta> tags that say what the story is, as Quest Viva's HTML exports have: its IFID, for sites
// and tools that list stories (the Treaty of Babel's way for an HTML file to carry one), and a
// description, author, cover and address for search results and link previews. Each is left out if it has
// no value. Returns the tags, and whether <head> needs the prefix the IFID tag's property uses.
const metaTags = (title: string, options: PackageOptions): { tags: string[]; ifid: boolean } => {
    const tags: string[] = [];
    const property = (name: string, value: string | undefined) => {
        if (value?.trim()) tags.push(`<meta property="${name}" content="${escapeAttribute(value.trim())}">`);
    };
    const named = (name: string, value: string | undefined) => {
        if (value?.trim()) tags.push(`<meta name="${name}" content="${escapeAttribute(value.trim())}">`);
    };
    const ifid = options.id?.trim().toUpperCase();
    property("ifiction:ifid", ifid);
    named("description", options.description);
    named("author", options.author);
    property("og:type", "website");
    property("og:title", title);
    property("og:description", options.description);
    const url = options.url?.trim();
    property("og:url", url);
    const cover = options.inlineHtml ? undefined : options.cover?.trim();
    // Most sites that make link previews ignore an image that's relative to the page, so the
    // cover's full address is given if the story's address is known
    property("og:image", cover && url ? absoluteUrl(cover, url) : cover);
    if (cover) named("twitter:card", url ? "summary_large_image" : "summary");
    return { tags, ifid: !!ifid };
};

// Escapes JSON so that it's safe inside a <script> element.
const scriptSafeJson = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c");

export const createPackage = async (input: CompileSuccess, createZipOrOptions: boolean | PackageOptions = false): Promise<Package> => {
    // Handle both old boolean signature and new options object
    const options: PackageOptions = typeof createZipOrOptions === "boolean"
        ? { createZip: createZipOrOptions }
        : createZipOrOptions;

    const output: Record<string, string> = {};
    const uiInfo = input.getUiInfo();

    const infoComment = `<!--\n\nCreated with Squiffy ${version}\n\nhttps://squiffystory.com\nhttps://github.com/textadventures/squiffy\n\n-->`;
    // Both are minified when the packager is built (vite.config.ts)
    const combinedCss = runtimeCss.toString() + "\n" + pageCss.toString();

    const storyJs = await input.getJs();

    const assets: Record<string, Uint8Array> = {};
    for (const [path, bytes] of Object.entries(options.assets ?? {})) {
        assets[normaliseAssetPath(path)] = bytes;
    }

    // The story's own stylesheets and scripts. A single-file export includes the ones it has the
    // contents of, as it can't refer to separate files, and links to any others as before.
    const inlined = new Set<string>();
    const inlineText = (path: string) => {
        if (!options.inlineHtml) return undefined;
        let normalised: string;
        try {
            normalised = normaliseAssetPath(path);
        } catch {
            return undefined;
        }
        const bytes = assets[normalised];
        if (!bytes) return undefined;
        inlined.add(normalised);
        return new TextDecoder().decode(bytes);
    };
    const scriptData = uiInfo.externalScripts.map(script => {
        const text = inlineText(script);
        return text === undefined
            ? `<script src="${script}"></script>`
            : "<script>\n" + text.replace(/<\/(script)/gi, "<\\/$1") + "\n    </script>";
    }).join("\n");
    // An included stylesheet's url()s, such as its fonts, become data: URIs, as there are no
    // files beside the page for them to refer to
    const fontsInCss = new Set<string>();
    const stylesheetData = uiInfo.externalStylesheets.map(sheet => {
        let text = inlineText(sheet);
        if (text === undefined) return `<link rel="stylesheet" href="${sheet}"/>`;
        text = rewriteCssUrls(text, url => {
            const path = resolveCssUrl(normaliseAssetPath(sheet), url);
            const bytes = path === null ? undefined : assets[path];
            if (path === null || !bytes) return undefined;
            if (getMimeType(path).startsWith("font/")) fontsInCss.add(path);
            return `data:${getMimeType(path)};base64,${toBase64(bytes)}`;
        });
        return "<style>\n" + text.replace(/<\/(style)/gi, "<\\/$1") + "\n    </style>";
    }).join("\n");
    let assetOptions = "";

    // Generate content for placeholders based on inline vs external mode
    // Note: We use arrow functions as replacements to prevent $-pattern interpretation
    // (e.g., $& or ${...} in the replacement string would otherwise be treated specially)
    let styleContent: string;
    let runtimeContent: string;
    let storyContent: string;

    if (options.inlineHtml) {
        // Inline everything into the HTML
        styleContent = "<style>\n" + combinedCss + "\n    </style>";
        runtimeContent = "<script>\n" + squiffyRuntime + "\n    </script>";
        storyContent = "<script>\n" + storyJs + "\n    </script>";

        // Fonts a stylesheet has embedded are only for it: the story itself doesn't show them
        const forStory = (path: string) => !inlined.has(path) && !fontsInCss.has(path);
        if (Object.keys(assets).some(forStory)) {
            // A single-file export can't refer to separate asset files, so embed them as data: URIs.
            const dataUris = Object.fromEntries(Object.entries(assets).filter(([path]) => forStory(path)).map(([path, bytes]) =>
                [path, `data:${getMimeType(path)};base64,${toBase64(bytes)}`]));
            storyContent += "\n    <script>\nvar squiffyAssetUrls = " + scriptSafeJson(dataUris) + ";\n    </script>";
            assetOptions = "resolveAssetUrl: function (path) { return squiffyAssetUrls[path.replace(/^(\\.\\/)+/, \"\")] || path; },";
        }
    } else {
        // Reference external files
        styleContent = "<link rel=\"stylesheet\" href=\"squiffy.css\"/>";
        runtimeContent = "<script src=\"squiffy.runtime.global.js\"></script>";
        storyContent = "<script src=\"story.js\"></script>";

        output["story.js"] = storyJs;
        output["squiffy.runtime.global.js"] = squiffyRuntime;
        output["squiffy.css"] = combinedCss;
    }

    let htmlData = htmlTemplateFile.toString();
    // The Back button and the page's own text go in first, before anything from the story, which
    // could contain {{...}} of its own
    htmlData = htmlData.replace(/[ \t]*<!-- BACK_BUTTON -->\n([^]*?)[ \t]*<!-- \/BACK_BUTTON -->\n/,
        (_, button: string) => options.backButton === false ? "" : button);
    htmlData = htmlData.replace(/[ \t]*<!-- SAVE_BUTTON -->\n([^]*?)[ \t]*<!-- \/SAVE_BUTTON -->\n/,
        (_, button: string) => options.saveButton === false ? "" : button);
    const strings: Record<string, string> = { ...PAGE_STRINGS, ...options.strings };
    htmlData = htmlData.replace(/\{\{(\w+)\}\}/g, (match, name: string) =>
        Object.prototype.hasOwnProperty.call(strings, name) ? escapeAttribute(strings[name]) : match);
    // The page's text, which its script gives to the Saved games dialog and the panels
    htmlData = htmlData.replace("/* PAGE_STRINGS */", () => scriptSafeJson(strings));
    const projectId = input.output.story.projectId;
    htmlData = htmlData.replace("/* STORAGE_KEY */", () => projectId ? scriptSafeJson(projectId) : "window.location.pathname");
    htmlData = htmlData.replace(/\n([ \t]*)\/\* SHOW_UNSET_NAMES \*\//, (_, indent: string) => options.showUnsetNames === true ? "\n" + indent + "showUnsetNames: true," : "");
    htmlData = htmlData.replace("/* START_ANYWHERE */", () => options.startAnywhere === true ? "true" : "false");
    htmlData = htmlData.replace("<!-- INFO -->", () => infoComment);
    htmlData = htmlData.replace("<!-- TITLE -->", () => uiInfo.title);
    const meta = metaTags(uiInfo.title, options);
    htmlData = htmlData.replace(/\n([ \t]*)<!-- META -->/, (_, indent: string) => meta.tags.map(tag => "\n" + indent + tag).join(""));
    const language = options.language?.trim();
    if (language) htmlData = htmlData.replace("<html>", () => `<html lang="${escapeAttribute(language)}">`);
    if (meta.ifid) htmlData = htmlData.replace("<head>", () => "<head prefix=\"ifiction: http://babel.ifarchive.org/protocol/iFiction/\">");
    htmlData = htmlData.replace("<!-- SCRIPTS -->", () => scriptData);
    htmlData = htmlData.replace("<!-- STYLESHEETS -->", () => stylesheetData);
    htmlData = htmlData.replace("<!-- STYLE_CONTENT -->", () => styleContent);
    htmlData = htmlData.replace("<!-- RUNTIME_CONTENT -->", () => runtimeContent);
    htmlData = htmlData.replace("<!-- STORY_CONTENT -->", () => storyContent);
    htmlData = htmlData.replace(/\n([ \t]*)\/\* ASSET_OPTIONS \*\//, (_, indent: string) => assetOptions ? "\n" + indent + assetOptions : "");

    output["index.html"] = htmlData;

    return {
        files: output,
        zip: !options.createZip ? undefined : zipSync({
            // Assets are already embedded in index.html when inlining
            ...(options.inlineHtml ? {} : assets),
            // Generated files take precedence over any asset with the same name
            ...Object.fromEntries(
                Object.entries(output).map(([name, text]) => [name, strToU8(text)])
            )
        })
    };
};
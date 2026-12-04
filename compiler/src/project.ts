// The squiffy.json project file, which makes a folder of .squiffy files one story:
//
//   { "version": 1, "main": "story.squiffy", "exclude": ["drafts/**"] }
//
// Without it, a story is its main file plus whatever that @imports. With it, the story is every
// .squiffy, .css and .js file in the folder and its subfolders, except those `exclude` matches:
// the main file first, then the rest in path order. These are the rules the CLI, the Vite plugin,
// the language service and the editor all share. They're pure functions, so each can supply its own file list.

import { parseTree, type Node as JsonNode } from "jsonc-parser";

export const PROJECT_FILENAME = "squiffy.json";

// The newest project file format this version of Squiffy understands. It counts the file
// format, not the Squiffy release, and only goes up when the meaning of a project changes.
export const PROJECT_FILE_VERSION = 1;

// Where the project file's JSON schema is published
export const PROJECT_SCHEMA_URL = "https://squiffystory.com/schema/squiffy.json";

export interface ProjectFile {
    version: number;
    // Identifies the story, whatever its title or files are called, so a player's saved game can
    // be loaded only into the story it came from. A new project file is given a random UUID.
    id?: string;
    // The story's main file, relative to the project file's folder, with "/" separators.
    main: string;
    // Glob patterns for .squiffy, .css and .js files that aren't part of the story, relative to
    // the project file's folder. "*" and "?" match within a folder name, "**" across folders, and
    // a pattern that matches a folder excludes everything in it.
    exclude: string[];
    // Where the author has put sections and passages on the editor's story map, if anywhere
    map?: MapPositions;
    // Whether the published story has a Back button for players. Undefined means it does.
    backButton?: boolean;
    // Whether the published story has a Save button, which opens the Saved games dialog.
    // Undefined means it does.
    saveButton?: boolean;
    // Whether the published story lets anyone start at any section, with "?start=section" on its
    // address and the Start at menu, for a build that's for testing. Undefined means it doesn't.
    startAnywhere?: boolean;
    // The published page's own text, such as the Restart button's tooltip, for a story in another
    // language. Anything left out is in English.
    strings?: PageStrings;
    // Passages in the master section that are always to hand: beside the story, or in a dialog
    // from a button in the header (#14, #443)
    panels?: Panel[];
    // Options the player can change at any time, in the Settings dialog, which the story reads as
    // settings.name (#452)
    settings?: PlayerSetting[];
    // Attributes that belong to the player rather than the playthrough (#539), such as the endings
    // they've found: restarting, going back and loading a saved game leave them as they are
    persistent?: string[];
    // Whether the published page shows the story's @title at the left of its header. Undefined
    // means it doesn't, as many stories show their title in the text. {{headertitle}} can set one
    // at any point either way.
    headerTitle?: boolean;
    // What the story is about, in a sentence or two, for the published page's description (which
    // search results and link previews show) and for sites that list stories
    description?: string;
    // Who wrote the story, for the published page's author
    author?: string;
    // The story's cover image, by its path from the main file's folder, as the story would refer to
    // it: the image a link to the published story shows
    cover?: string;
    // Where the published story is, such as "https://example.com/my-story/": the page's og:url,
    // and what makes the cover a full address, which link previews need, as most sites that make
    // them ignore one that's relative to the page
    url?: string;
    // The language the story is written in, as a BCP 47 tag such as "en", "fr" or "pt-BR": the
    // published page's <html lang>, which screen readers, browsers' translation and spelling, and
    // sites that list stories go by
    language?: string;
    // Warnings that are turned off for the whole story, each as a squiffy-ignore comment has it:
    // a code, such as "dead-end", and the names it's about, if only some ("unknown-name board")
    ignore?: string[];
}

// A player setting, from squiffy.json's "settings". The runtime's PlayerSetting is the same.
// "toggle" is on or off, "list" is one of its options, and "range" a number from min to max.
export type PlayerSetting =
    | PlayerSettingBase & { type: "toggle"; default?: boolean }
    | PlayerSettingBase & { type: "list"; options: PlayerSettingOption[]; default?: string }
    | PlayerSettingBase & { type: "range"; min: number; max: number; step?: number; default?: number };

interface PlayerSettingBase {
    // How the story refers to it: settings.name
    name: string;
    // What the Settings dialog calls it
    label: string;
    // More about it, shown under the label
    description?: string;
}

// One of a list setting's options: its value, which the story reads, and its text in the dialog
export interface PlayerSettingOption {
    value: string;
    label: string;
}

export const PLAYER_SETTING_TYPES = ["toggle", "list", "range"] as const;

// The icons a panel's button can have. The runtime has the same list (PANEL_ICONS).
export const PANEL_ICONS = ["bag", "person", "map", "help", "info", "list", "book", "star", "heart"] as const;
export type PanelIcon = typeof PANEL_ICONS[number];

// A panel, from squiffy.json's "panels". The runtime's Panel is the same.
export interface Panel {
    // A passage in the master section [[]], rendered again as the story goes on
    passage: string;
    // The button's text, or its tooltip if it has an icon
    label: string;
    // "side" shows it beside the story (or as a button, on a narrow screen). "button", or
    // leaving it out, shows it in a dialog from a button in the header.
    position?: "side" | "button";
    icon?: PanelIcon;
}

// The text on the published page around the story, by name. See PAGE_STRINGS for the English.
export type PageStringName = keyof typeof PAGE_STRINGS;
export type PageStrings = Partial<Record<PageStringName, string>>;

// The published page's text in English, which squiffy.json's "strings" can replace
export const PAGE_STRINGS = {
    back: "Back",
    restart: "Restart",
    restartConfirm: "Are you sure you want to restart?",
    switchToDark: "Switch to dark mode",
    switchToLight: "Switch to light mode",
    // The mute button, for a story with music or sounds
    mute: "Mute",
    unmute: "Unmute",
    // The Saved games dialog, opened by the Save button. [name] and [time] are filled in.
    saves: "Saved games",
    saveName: "Name (optional)",
    save: "Save",
    noSaves: "No saved games yet.",
    savedGame: "Saved game",
    savedToday: "Today, [time]",
    savedYesterday: "Yesterday, [time]",
    load: "Load",
    loadConfirm: "Load \"[name]\"? You'll lose anything you've done since you last saved.",
    saveOptions: "Options for [name]",
    overwrite: "Overwrite",
    overwriteConfirm: "Overwrite \"[name]\"?",
    rename: "Rename",
    newName: "New name",
    saveToFile: "Save to file",
    loadFromFile: "Load from file",
    delete: "Delete",
    deleteConfirm: "Delete \"[name]\"? This can't be undone.",
    cancel: "Cancel",
    close: "Close",
    wrongStory: "This saved game is for a different story.",
    notASave: "This file isn't a saved game.",
    newerSave: "This saved game is from a newer version of this story, so it can't be loaded here.",
    cantSave: "The game couldn't be saved. Try Save to file instead.",
    // The Settings dialog, for a story with "settings"
    settings: "Settings",
    resetSettings: "Reset to defaults",
    // A {{youtube}} video where it can't be played in the page, such as the editor's preview: a
    // link that opens it on YouTube. (The runtime's WATCH_ON_YOUTUBE.)
    watchOnYouTube: "Watch on YouTube",
    // The Start at menu, for testing a story: see "startAnywhere". [name] is filled in.
    startAt: "Start at a section",
    findSection: "Find a section",
    fromStart: "From the beginning",
    testSections: "Test sections",
    allSections: "All sections",
    noSection: "There's no section called \"[name]\".",
} satisfies Record<string, string>;

// Positions on the story map, by section name, and passages by section and passage name. Only
// sections and passages the author has moved by hand are saved: the map lays out the rest.
export interface MapPositions {
    sections: Record<string, [number, number]>;
    passages: Record<string, Record<string, [number, number]>>;
    // Boxes the author has made bigger, by the same names (#681). The rest are the usual size.
    sizes?: MapSizes;
}

// The sizes a box on the story map can be made, besides the usual one
export const MAP_BOX_SIZES = ["wide", "tall", "large"] as const;
export type MapBoxSize = typeof MAP_BOX_SIZES[number];

export interface MapSizes {
    sections: Record<string, MapBoxSize>;
    passages: Record<string, Record<string, MapBoxSize>>;
}

export type ParsedProjectFile =
    // Warnings are about what the story can be built without: a property this version of Squiffy
    // doesn't know, or a value it doesn't, such as a panel icon from a later version (#642)
    | { success: true; project: ProjectFile; warnings?: string[] }
    | { success: false; error: string };

// The properties a project file can have
export const PROJECT_PROPERTIES = new Set([
    "$schema", "version", "id", "main", "exclude", "map", "backButton", "saveButton", "startAnywhere", "strings",
    "panels", "settings", "persistent", "headerTitle", "description", "author", "cover", "url", "language", "ignore",
]);

// Parses and checks a squiffy.json. An error or warning is a sentence to show the author as is.
// Anything that stops the story being what the author meant is an error. What a later version of
// Squiffy may add (a property, a page string, a panel icon or position, a kind of setting) is a
// warning, and left out, so a story written for a later 7.x still builds, as well as it can.
export function parseProjectFile(text: string): ParsedProjectFile {
    const fail = (error: string): ParsedProjectFile => ({ success: false, error });
    const warnings: string[] = [];
    const newer = "It may be misspelt, or need a newer version of Squiffy.";
    let json: unknown;
    try {
        json = JSON.parse(text);
    }
    catch (e) {
        return fail(`${PROJECT_FILENAME} isn't valid JSON: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!json || typeof json != "object" || Array.isArray(json)) {
        return fail(`${PROJECT_FILENAME} should contain an object, such as { "version": 1, "main": "story.squiffy" }.`);
    }
    const data = json as Record<string, unknown>;
    for (const name of Object.keys(data)) {
        if (!PROJECT_PROPERTIES.has(name)) warnings.push(`${PROJECT_FILENAME} has "${name}", which this version of Squiffy doesn't know, so it's left out. ${newer}`);
    }

    const version = data.version;
    if (version === undefined) {
        return fail(`${PROJECT_FILENAME} needs a "version", which should be ${PROJECT_FILE_VERSION}.`);
    }
    if (typeof version != "number" || !Number.isInteger(version) || version < 1) {
        return fail(`${PROJECT_FILENAME}'s "version" should be a whole number, such as ${PROJECT_FILE_VERSION}.`);
    }
    if (version > PROJECT_FILE_VERSION) {
        return fail(`This story's ${PROJECT_FILENAME} is version ${version}, which needs a newer version of Squiffy.`);
    }

    const main = data.main;
    if (main === undefined) {
        return fail(`${PROJECT_FILENAME} needs a "main" file, such as "main": "story.squiffy".`);
    }
    if (typeof main != "string" || !main.trim()) {
        return fail(`${PROJECT_FILENAME}'s "main" should be the name of a .squiffy file, such as "story.squiffy".`);
    }
    const mainPath = normalisePath(main);
    if (mainPath === null) {
        return fail(`${PROJECT_FILENAME}'s "main" should be a path inside the project's folder, not "${main}".`);
    }
    if (!mainPath.endsWith(".squiffy")) {
        return fail(`${PROJECT_FILENAME}'s "main" should be a .squiffy file, not "${main}".`);
    }

    const exclude = data.exclude ?? [];
    if (!Array.isArray(exclude) || exclude.some(pattern => typeof pattern != "string")) {
        return fail(`${PROJECT_FILENAME}'s "exclude" should be a list of file patterns, such as ["drafts/**"].`);
    }

    const id = data.id;
    if (id !== undefined && (typeof id != "string" || !id.trim())) {
        return fail(`${PROJECT_FILENAME}'s "id" should be text that identifies the story, such as "${EXAMPLE_ID}".`);
    }

    const backButton = data.backButton;
    if (backButton !== undefined && typeof backButton != "boolean") {
        return fail(`${PROJECT_FILENAME}'s "backButton" should be true or false.`);
    }

    const saveButton = data.saveButton;
    if (saveButton !== undefined && typeof saveButton != "boolean") {
        return fail(`${PROJECT_FILENAME}'s "saveButton" should be true or false.`);
    }

    const startAnywhere = data.startAnywhere;
    if (startAnywhere !== undefined && typeof startAnywhere != "boolean") {
        return fail(`${PROJECT_FILENAME}'s "startAnywhere" should be true or false.`);
    }

    const headerTitle = data.headerTitle;
    if (headerTitle !== undefined && typeof headerTitle != "boolean") {
        return fail(`${PROJECT_FILENAME}'s "headerTitle" should be true or false.`);
    }

    const strings = data.strings;
    if (strings !== undefined && (!isObject(strings) || Object.values(strings).some(value => typeof value != "string"))) {
        return fail(`${PROJECT_FILENAME}'s "strings" should be an object of text, such as { "restart": "Recommencer" }.`);
    }

    if (strings !== undefined) {
        for (const name of Object.keys(strings as object)) {
            if (!Object.prototype.hasOwnProperty.call(PAGE_STRINGS, name)) {
                warnings.push(`${PROJECT_FILENAME}'s "strings" has "${name}", which isn't one of the page's strings, so it's left out. ${newer}`);
            }
        }
    }

    const warn = (warning: string) => warnings.push(`${warning} ${newer}`);
    const panels = parsePanels(data.panels, warn);
    if (typeof panels == "string") return fail(panels);

    const settings = parseSettings(data.settings, warn);
    if (typeof settings == "string") return fail(settings);

    const persistent = parsePersistent(data.persistent);
    if (typeof persistent == "string") return fail(persistent);

    const ignore = data.ignore;
    if (ignore !== undefined && (!Array.isArray(ignore) || ignore.some(item => typeof item != "string" || !item.trim()))) {
        return fail(`${PROJECT_FILENAME}'s "ignore" should be a list of the warnings to turn off, such as ["dead-end"].`);
    }

    const details: Partial<Record<StoryDetail, string>> = {};
    for (const name of STORY_DETAILS) {
        const value = data[name];
        if (value === undefined) continue;
        if (typeof value != "string") return fail(`${PROJECT_FILENAME}'s "${name}" should be text.`);
        if (value.trim()) details[name] = value.trim();
    }
    if (details.cover !== undefined) {
        const cover = normalisePath(details.cover);
        if (cover === null) {
            return fail(`${PROJECT_FILENAME}'s "cover" should be the path of an image in the story's folder, such as "cover.png", not "${details.cover}".`);
        }
        details.cover = cover;
    }
    if (details.url !== undefined) {
        const url = storyUrl(details.url);
        if (url === null) {
            return fail(`${PROJECT_FILENAME}'s "url" should be the published story's address, such as "https://example.com/my-story/", not "${details.url}".`);
        }
        details.url = url;
    }
    if (details.language !== undefined) {
        const language = languageTag(details.language);
        if (language === null) {
            return fail(`${PROJECT_FILENAME}'s "language" should be a language tag, such as "en", "fr" or "pt-BR", not "${details.language}".`);
        }
        details.language = language;
    }

    const map = parseMapPositions(data.map);
    return {
        success: true,
        project: {
            version, main: mainPath, exclude: exclude as string[],
            ...(id !== undefined ? { id: (id as string).trim() } : {}),
            ...(map ? { map } : {}),
            ...(backButton !== undefined ? { backButton } : {}),
            ...(saveButton !== undefined ? { saveButton } : {}),
            ...(startAnywhere !== undefined ? { startAnywhere } : {}),
            ...(strings !== undefined ? { strings: pickPageStrings(strings as Record<string, string>) } : {}),
            ...(panels !== undefined ? { panels } : {}),
            ...(settings !== undefined ? { settings } : {}),
            ...(persistent !== undefined ? { persistent } : {}),
            ...(headerTitle !== undefined ? { headerTitle } : {}),
            ...(ignore !== undefined ? { ignore: (ignore as string[]).map(item => item.trim()) } : {}),
            ...details,
        },
        ...(warnings.length ? { warnings } : {}),
    };
}

// The squiffy.json properties that say what the story is, which the published page's <head> has
// for search engines, link previews and sites that list stories. The editor's Story details
// dialog sets them.
export const STORY_DETAILS = ["description", "author", "cover", "url", "language"] as const;
export type StoryDetail = typeof STORY_DETAILS[number];

// A published story's address in its usual form, or null if it isn't an http or https address.
// The story's folder ends in a slash, so the cover's path can be resolved against it:
// "https://example.com/story" is "https://example.com/story/", while an address that ends in a
// file name, such as ".../story/index.html", is kept as it is.
export function storyUrl(text: string): string | null {
    let url: URL;
    try {
        url = new URL(text.trim());
    } catch {
        return null;
    }
    if ((url.protocol != "http:" && url.protocol != "https:") || !url.hostname) return null;
    const last = url.pathname.split("/").pop()!;
    if (last && !last.includes(".")) url.pathname += "/";
    return url.href;
}

// A BCP 47 language tag in its usual form ("pt-br" is "pt-BR"), or null if it isn't one. Every
// language has a two or three letter code, so a name such as "English", which the standard's
// syntax allows, isn't taken for one.
export function languageTag(text: string): string | null {
    try {
        const [tag] = Intl.getCanonicalLocales(text.trim());
        return tag && /^[a-z]{2,3}(-|$)/.test(tag) ? tag : null;
    } catch {
        return null;
    }
}

// The page strings Squiffy knows about. Others are left out, with a warning, so a story written for
// a newer Squiffy, with strings this one doesn't have, still builds.
function pickPageStrings(strings: Record<string, string>): PageStrings {
    return Object.fromEntries(Object.entries(strings).filter(([name]) => Object.prototype.hasOwnProperty.call(PAGE_STRINGS, name)));
}

// squiffy.json's "panels", or an error to show the author
function parsePanels(value: unknown, warn: (warning: string) => void): Panel[] | string | undefined {
    if (value === undefined) return undefined;
    const example = "{ \"passage\": \"inventory\", \"label\": \"Inventory\" }";
    if (!Array.isArray(value)) return `${PROJECT_FILENAME}'s "panels" should be a list, such as [${example}].`;
    const panels: Panel[] = [];
    for (const [i, item] of value.entries()) {
        const which = `${PROJECT_FILENAME}'s panel ${i + 1}`;
        if (!isObject(item)) return `${which} should be an object, such as ${example}.`;
        if (typeof item.passage != "string" || !item.passage.trim()) {
            return `${which} needs a "passage": the name of a passage in the master section [[]].`;
        }
        if (typeof item.label != "string" || !item.label.trim()) {
            return `${which} needs a "label", for its button, such as "Inventory".`;
        }
        let position = item.position;
        if (position !== undefined && position !== "side" && position !== "button") {
            if (typeof position != "string") return `${which}'s "position" should be "side" or "button".`;
            warn(`${which}'s "position" should be "side" or "button", not "${position}", so it's a button.`);
            position = undefined;
        }
        let icon = item.icon;
        if (icon !== undefined && !(PANEL_ICONS as readonly unknown[]).includes(icon)) {
            if (typeof icon != "string") return `${which}'s "icon" should be one of ${PANEL_ICONS.map(icon => `"${icon}"`).join(", ")}.`;
            warn(`${which}'s "icon" should be one of ${PANEL_ICONS.map(icon => `"${icon}"`).join(", ")}, not "${icon}", so it has its label instead.`);
            icon = undefined;
        }
        panels.push({
            passage: item.passage.trim(),
            label: item.label.trim(),
            ...(position !== undefined ? { position: position as Panel["position"] } : {}),
            ...(icon !== undefined ? { icon: icon as PanelIcon } : {}),
        });
    }
    return panels;
}

// squiffy.json's "persistent", or an error to show the author
function parsePersistent(value: unknown): string[] | string | undefined {
    if (value === undefined) return undefined;
    const example = "[\"endings\", \"found_pebbles\"]";
    if (!Array.isArray(value)) return `${PROJECT_FILENAME}'s "persistent" should be a list of attribute names, such as ${example}.`;
    const names: string[] = [];
    for (const item of value) {
        const name = typeof item == "string" ? item.trim() : "";
        if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(name)) {
            return `${PROJECT_FILENAME}'s "persistent" should be a list of attribute names, of letters, digits and underscores, such as ${example}.`;
        }
        if (name == "settings") return `${PROJECT_FILENAME}'s "persistent" can't have "settings", which is the player's settings.`;
        if (!names.includes(name)) names.push(name);
    }
    return names;
}

// squiffy.json's "settings", or an error to show the author
function parseSettings(value: unknown, warn: (warning: string) => void): PlayerSetting[] | string | undefined {
    if (value === undefined) return undefined;
    const example = "{ \"name\": \"warnings\", \"type\": \"toggle\", \"label\": \"Content warnings\" }";
    if (!Array.isArray(value)) return `${PROJECT_FILENAME}'s "settings" should be a list, such as [${example}].`;
    const settings: PlayerSetting[] = [];
    const names = new Set<string>();
    for (const [i, item] of value.entries()) {
        const which = `${PROJECT_FILENAME}'s setting ${i + 1}`;
        if (!isObject(item)) return `${which} should be an object, such as ${example}.`;
        const name = typeof item.name == "string" ? item.name.trim() : "";
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
            return `${which} needs a "name" of letters, digits and underscores, such as "warnings", which the story reads as settings.warnings.`;
        }
        if (names.has(name)) return `${PROJECT_FILENAME} has more than one setting called "${name}".`;
        names.add(name);
        const label = typeof item.label == "string" && item.label.trim() ? item.label.trim() : name;
        if (item.description !== undefined && typeof item.description != "string") {
            return `${which}'s "description" should be text.`;
        }
        const base = {
            name, label,
            ...(typeof item.description == "string" && item.description.trim() ? { description: item.description.trim() } : {}),
        };
        const type = item.type ?? "toggle";
        if (type == "toggle") {
            if (item.default !== undefined && typeof item.default != "boolean") {
                return `${which}'s "default" should be true or false.`;
            }
            settings.push({ ...base, type: "toggle", ...(item.default !== undefined ? { default: item.default } : {}) });
        }
        else if (type == "list") {
            const options = Array.isArray(item.options) ? item.options.map(parseSettingOption) : null;
            if (!options || !options.length || options.some(option => !option)) {
                return `${which} needs "options" for the player to choose from, such as ["Small", "Medium", "Large"], or objects with a "value" and a "label".`;
            }
            const values = (options as PlayerSettingOption[]).map(option => option.value);
            if (new Set(values).size != values.length) return `${which} has the same option more than once.`;
            if (item.default !== undefined && !values.includes(item.default as string)) {
                return `${which}'s "default" should be one of its options' values.`;
            }
            settings.push({
                ...base, type: "list", options: options as PlayerSettingOption[],
                ...(item.default !== undefined ? { default: item.default as string } : {}),
            });
        }
        else if (type == "range") {
            const isNumber = (n: unknown): n is number => typeof n == "number" && Number.isFinite(n);
            if (!isNumber(item.min) || !isNumber(item.max) || item.min > item.max) {
                return `${which} needs a "min" and a "max", such as "min": 1, "max": 5.`;
            }
            if (item.step !== undefined && (!isNumber(item.step) || item.step <= 0)) {
                return `${which}'s "step" should be a number above 0.`;
            }
            if (item.default !== undefined && (!isNumber(item.default) || item.default < item.min || item.default > item.max)) {
                return `${which}'s "default" should be a number from its "min" to its "max".`;
            }
            settings.push({
                ...base, type: "range", min: item.min, max: item.max,
                ...(item.step !== undefined ? { step: item.step as number } : {}),
                ...(item.default !== undefined ? { default: item.default as number } : {}),
            });
        }
        else if (typeof type == "string") {
            warn(`${which}'s "type" should be ${PLAYER_SETTING_TYPES.map(t => `"${t}"`).join(", ")}, not "${type}", so it's left out.`);
        }
        else {
            return `${which}'s "type" should be ${PLAYER_SETTING_TYPES.map(t => `"${t}"`).join(", ")}.`;
        }
    }
    return settings;
}

// A list setting's option: text, which is both its value and its label, or { value, label }
function parseSettingOption(option: unknown): PlayerSettingOption | null {
    if (typeof option == "string" && option.trim()) return { value: option.trim(), label: option.trim() };
    if (typeof option == "number" || typeof option == "boolean") return { value: String(option), label: String(option) };
    if (!isObject(option) || typeof option.value != "string" || !option.value.trim()) return null;
    const label = typeof option.label == "string" && option.label.trim() ? option.label.trim() : option.value.trim();
    return { value: option.value.trim(), label };
}

const EXAMPLE_ID = "0b7c6d9e-3f1a-4e2b-9c5d-8a7f6e5d4c3b";

const isPosition = (value: unknown): value is [number, number] =>
    Array.isArray(value) && value.length == 2 && value.every(n => typeof n == "number" && Number.isFinite(n));

const isObject = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value == "object" && !Array.isArray(value);

// The story map's positions. Only the editor uses them, so anything that isn't a position is
// left out rather than stopping the story from building.
function parseMapPositions(value: unknown): MapPositions | undefined {
    if (!isObject(value)) return undefined;
    const { sections, passages } = parseByName(value, isPosition);
    const sizes = isObject(value.sizes) ? parseByName(value.sizes, isBoxSize) : undefined;
    const anySizes = sizes && (Object.keys(sizes.sections).length || Object.keys(sizes.passages).length);
    return { sections, passages, ...(anySizes ? { sizes } : {}) };
}

const isBoxSize = (value: unknown): value is MapBoxSize => (MAP_BOX_SIZES as readonly unknown[]).includes(value);

// Sections' values by name, and passages' by section and passage name, leaving out any that
// aren't `valid`
function parseByName<T>(value: Record<string, unknown>, valid: (v: unknown) => v is T) {
    const sections: Record<string, T> = {};
    const passages: Record<string, Record<string, T>> = {};
    if (isObject(value.sections)) {
        for (const [name, v] of Object.entries(value.sections)) {
            if (valid(v)) sections[name] = v;
        }
    }
    if (isObject(value.passages)) {
        for (const [section, byName] of Object.entries(value.passages)) {
            if (!isObject(byName)) continue;
            for (const [name, v] of Object.entries(byName)) {
                if (valid(v)) (passages[section] ??= {})[name] = v;
            }
        }
    }
    return { sections, passages };
}

// A project path with "/" separators and no "." segments, or null if it goes outside the folder
// or is absolute.
function normalisePath(path: string): string | null {
    const slashes = path.replace(/\\/g, "/");
    if (slashes.startsWith("/") || /^[a-zA-Z]:/.test(slashes)) return null;
    const parts: string[] = [];
    for (const part of slashes.split("/")) {
        if (part == "" || part == ".") continue;
        if (part == "..") return null;
        parts.push(part);
    }
    return parts.length ? parts.join("/") : null;
}

// "*" and "?" match within one path segment; "**" matches across segments.
export function globToRegExp(pattern: string): RegExp {
    let out = "";
    for (let i = 0; i < pattern.length; i++) {
        const c = pattern[i];
        if (c == "*") {
            if (pattern[i + 1] == "*") {
                i++;
                if (pattern[i + 1] == "/") {
                    i++;
                    out += "(?:.*/)?";
                }
                else {
                    out += ".*";
                }
            }
            else {
                out += "[^/]*";
            }
        }
        else if (c == "?") {
            out += "[^/]";
        }
        else {
            out += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
        }
    }
    return new RegExp(`^${out}$`);
}

// Whether `exclude` leaves a file out of the story: a pattern matches it or one of its folders.
export function isExcluded(path: string, exclude: string[]): boolean {
    const parts = path.split("/");
    return exclude.some(pattern => {
        const normalised = normalisePath(pattern.trim());
        if (normalised === null) return false;
        const regex = globToRegExp(normalised);
        for (let i = 1; i <= parts.length; i++) {
            if (regex.test(parts.slice(0, i).join("/"))) return true;
        }
        return false;
    });
}

// Folders whose files are never part of a story, whatever `exclude` says: node_modules, and
// folders whose names start with "." (.git, .vscode and the like).
export function isAlwaysSkipped(path: string): boolean {
    const folders = path.split("/").slice(0, -1);
    return folders.some(folder => folder == "node_modules" || folder.startsWith("."));
}

// The folder, next to squiffy.json, that the CLI builds a project's published files into. Its
// files are never part of the story.
export const BUILD_FOLDER = "build";

// The files that Squiffy 6, and Squiffy 7 without a squiffy.json, write next to the main file
// when publishing a story, with its index.html (Squiffy's own styles were style.css until 7.0,
// and are squiffy.css now). With an index.html beside them, they're taken to be an old build,
// and aren't part of the story unless it @imports them.
const OLD_BUILD_FILES = ["story.js", "style.css", "squiffy.css", "squiffy.runtime.js", "squiffy.runtime.global.js"];

// The kinds of file that are part of a story
export const isSquiffyPath = (path: string) => path.endsWith(".squiffy");
export const isStylesheetPath = (path: string) => path.endsWith(".css");
export const isScriptPath = (path: string) => path.endsWith(".js");
export const isStoryFilePath = (path: string) => isSquiffyPath(path) || isStylesheetPath(path) || isScriptPath(path);

export interface StoryFiles {
    // The main file, as in the project file
    main: string;
    // The story's other .squiffy files, sorted by path
    included: string[];
    // The story's .css files, sorted by path
    stylesheets: string[];
    // The story's .js files, sorted by path
    scripts: string[];
    // .squiffy, .css and .js files that `exclude` leaves out, sorted by path. Files in
    // always-skipped folders, the build folder and an old build aren't listed.
    excluded: string[];
}

// Sorts paths by code point, so the order is the same everywhere, whatever the locale.
export const comparePaths = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

// Which of a project's files make up the story: its .squiffy files, stylesheets and scripts.
// `paths` are relative to the project file's folder, with "/" separators, as from a recursive
// listing of the folder; files of other kinds are ignored. Pass `skip` to leave out more files
// or folders, such as a build's output folder. A folder with a project file of its own is a
// story of its own, so its files aren't part of this one (unless the main file is in it).
export function getStoryFiles(project: ProjectFile, paths: Iterable<string>, skip: string[] = []): StoryFiles {
    const included: string[] = [];
    const stylesheets: string[] = [];
    const scripts: string[] = [];
    const excluded: string[] = [];
    const all = new Set(paths);
    const otherStories = [...all]
        .filter(path => path.endsWith("/" + PROJECT_FILENAME))
        .map(path => path.substring(0, path.length - PROJECT_FILENAME.length - 1))
        .filter(folder => !project.main.startsWith(folder + "/"));
    const skipped = [BUILD_FOLDER, ...skip, ...otherStories].map(folder => normalisePath(folder)).filter(folder => folder !== null);
    const mainSlash = project.main.lastIndexOf("/");
    const mainFolder = mainSlash < 0 ? "" : project.main.substring(0, mainSlash + 1);
    const oldBuild = all.has(mainFolder + "index.html") ? new Set(OLD_BUILD_FILES.map(file => mainFolder + file)) : new Set();
    for (const path of all) {
        if (!isStoryFilePath(path) || path == project.main || isAlwaysSkipped(path) || oldBuild.has(path)) continue;
        if (skipped.some(folder => path == folder || path.startsWith(folder + "/"))) continue;
        if (isExcluded(path, project.exclude)) excluded.push(path);
        else if (isSquiffyPath(path)) included.push(path);
        else if (isStylesheetPath(path)) stylesheets.push(path);
        else scripts.push(path);
    }
    return {
        main: project.main,
        included: included.sort(comparePaths),
        stylesheets: stylesheets.sort(comparePaths),
        scripts: scripts.sort(comparePaths),
        excluded: excluded.sort(comparePaths),
    };
}

// The story's files after the main file, in the order the compiler takes them (see
// AnalyseSettings.storyFiles): its .squiffy files, then its stylesheets, then its scripts.
export const storyFileList = (story: StoryFiles) => [...story.included, ...story.stylesheets, ...story.scripts];

// The text of a new project file. It's given a new random id, unless one is passed in.
export function formatProjectFile(project: { main: string; exclude?: string[]; map?: MapPositions; id?: string; panels?: Panel[]; settings?: PlayerSetting[]; persistent?: string[]; language?: string }): string {
    const json: Record<string, unknown> = {
        $schema: PROJECT_SCHEMA_URL,
        version: PROJECT_FILE_VERSION,
        id: project.id ?? crypto.randomUUID(),
        main: project.main,
    };
    const language = project.language ? languageTag(project.language) : null;
    if (language) json.language = language;
    if (project.exclude?.length) json.exclude = project.exclude;
    if (project.panels?.length) json.panels = project.panels;
    if (project.settings?.length) json.settings = project.settings;
    if (project.persistent?.length) json.persistent = project.persistent;
    const text = JSON.stringify(json, null, 2) + "\n";
    return project.map ? updateProjectFile(text, { map: project.map })! : text;
}

// Changes a project file's text, keeping any other properties it has. Returns undefined if the
// text isn't a JSON object. A `map` with no positions removes it, as does an empty story detail.
// Only the properties that change are rewritten, so the rest of the file stays as the author
// wrote it (#695). `ignore` is added to the warnings it turns off, if it isn't there already.
export function updateProjectFile(text: string, changes: { main?: string; exclude?: string[]; map?: MapPositions; id?: string; ignore?: string } & Partial<Record<StoryDetail, string>>): string | undefined {
    let json: unknown;
    try {
        json = JSON.parse(text);
    }
    catch {
        return undefined;
    }
    if (!json || typeof json != "object" || Array.isArray(json)) return undefined;
    const original = json as Record<string, unknown>;
    const data = { ...original };
    if (changes.id !== undefined) data.id = changes.id;
    if (changes.main !== undefined) data.main = changes.main;
    if (changes.exclude !== undefined) {
        if (changes.exclude.length) data.exclude = changes.exclude;
        else delete data.exclude;
    }
    if (changes.ignore !== undefined) {
        const ignore = Array.isArray(data.ignore) ? data.ignore : [];
        if (!ignore.includes(changes.ignore)) data.ignore = [...ignore, changes.ignore];
    }
    for (const name of STORY_DETAILS) {
        const value = changes[name];
        if (value === undefined) continue;
        if (value.trim()) data[name] = value.trim();
        else delete data[name];
    }
    if (changes.map !== undefined) {
        const { sections, passages, sizes } = changes.map;
        const used = <T>(byName: Record<string, Record<string, T>>) => Object.fromEntries(Object.entries(byName).filter(([, values]) => Object.keys(values).length));
        // Anything else that's in "map" stays, but empty lists of positions and sizes don't
        const map: Record<string, unknown> = { ...(isObject(data.map) ? data.map : {}) };
        delete map.sections;
        delete map.passages;
        delete map.sizes;
        if (Object.keys(sections).length) map.sections = sections;
        if (Object.keys(used(passages)).length) map.passages = used(passages);
        if (sizes) {
            const sized: Record<string, unknown> = {};
            if (Object.keys(sizes.sections).length) sized.sections = sizes.sections;
            if (Object.keys(used(sizes.passages)).length) sized.passages = used(sizes.passages);
            if (Object.keys(sized).length) map.sizes = sized;
        }
        if (Object.keys(map).length) data.map = map;
        else delete data.map;
    }
    return editProperties(text, original, data);
}

// Rewrites the top-level properties of a JSON object's text that differ between `before` and
// `after`, adding and removing them as needed, and leaves the rest of the text as it is. A new
// value is indented as the file is, with each map position on one line. A new "id" goes after
// the "version" (or the "$schema"), where formatProjectFile puts it; other new properties go at
// the end.
function editProperties(text: string, before: Record<string, unknown>, after: Record<string, unknown>): string {
    const eol = text.includes("\r\n") ? "\r\n" : "\n";
    const indent = /^\{[ \t]*\r?\n([ \t]+)/.exec(text)?.[1] ?? "  ";
    // The whitespace at the start of the line that `offset` is on
    const indentAt = (offset: number) => {
        const line = text.substring(text.lastIndexOf("\n", offset - 1) + 1);
        const start = /^[ \t]*/.exec(line)![0];
        // A property on the same line as the object's "{" is a level further in
        return line.startsWith(start + "{") ? start + indent : start;
    };
    const format = (value: unknown, lineIndent: string) => JSON.stringify(value, null, indent)
        // Each position on one line, rather than an x and a y on lines of their own
        .replace(/\[\s+(-?[\d.e+-]+),\s+(-?[\d.e+-]+)\s+\]/g, "[$1, $2]")
        .replace(/\n/g, eol + lineIndent);
    const splice = (start: number, end: number, insert: string) => {
        text = text.substring(0, start) + insert + text.substring(end);
    };
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
        if (sameValue(before[key], after[key])) continue;
        let root = parseTree(text)!;
        const keys = () => (root.children ?? []).map(property => property.children?.[0].value);
        if (!(key in after)) {
            // Every copy, if it's there more than once, so JSON.parse doesn't read an earlier one
            for (let at = keys().lastIndexOf(key); at >= 0; root = parseTree(text)!, at = keys().lastIndexOf(key)) {
                const properties = root.children!;
                // With the comma and whitespace before it, or if it's first, after it
                if (at > 0) splice(offsetAfter(properties[at - 1]), offsetAfter(properties[at]), "");
                else if (properties.length > 1) splice(properties[at].offset, properties[1].offset, "");
                else splice(root.offset + 1, offsetAfter(root) - 1, "");
            }
            continue;
        }
        const properties = root.children ?? [];
        // The last, if it's there more than once, as that's the one JSON.parse reads
        const property = properties[keys().lastIndexOf(key)];
        if (property) {
            const value = property.children![1];
            splice(value.offset, offsetAfter(value), format(after[key], indentAt(property.offset)));
            continue;
        }
        const names = keys() as string[];
        const index = key == "id" ? Math.max(names.indexOf("$schema"), names.indexOf("version")) + 1 : names.length;
        const entry = (lineIndent: string | null) =>
            `${JSON.stringify(key)}: ${lineIndent === null ? JSON.stringify(after[key]) : format(after[key], lineIndent)}`;
        // An object written on one line stays on one line
        const oneLine = properties.length > 0 && !text.substring(root.offset, offsetAfter(root)).includes("\n");
        if (index > 0) {
            const previous = properties[index - 1];
            const lineIndent = indentAt(previous.offset);
            splice(offsetAfter(previous), offsetAfter(previous), oneLine ? `, ${entry(null)}` : `,${eol}${lineIndent}${entry(lineIndent)}`);
        }
        else if (properties.length) {
            const first = properties[0].offset;
            // Before a first property that's on the "{" line, on that line too
            const inline = oneLine || /\{\s*$/.test(text.substring(text.lastIndexOf("\n", first - 1) + 1, first));
            const lineIndent = indentAt(first);
            splice(first, first, inline ? `${entry(oneLine ? null : lineIndent)}, ` : `${entry(lineIndent)},${eol}${lineIndent}`);
        }
        else {
            splice(root.offset + 1, offsetAfter(root) - 1, `${eol}${indent}${entry(indent)}${eol}`);
        }
    }
    return text;
}

const offsetAfter = (node: JsonNode) => node.offset + node.length;

// Whether two JSON values are the same, whatever order their objects' keys are in
const sameValue = (a: unknown, b: unknown) => JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
const sortKeys = (value: unknown): unknown => Array.isArray(value) ? value.map(sortKeys)
    : isObject(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sortKeys(value[key])]))
    : value;

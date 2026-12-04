import { beforeAll, describe, expect, test, vi } from "vitest";

import { compile } from "./compiler.js";
import {
    formatProjectFile, getStoryFiles, isExcluded, parseProjectFile, ProjectFile, storyFileList, updateProjectFile,
} from "./project.js";

beforeAll(() => {
    vi.stubGlobal("crypto", {
        randomUUID: () => "00000000-0000-0000-0000-000000000000"
    });
});

const project = (main: string, exclude: string[] = []): ProjectFile => ({ version: 1, main, exclude });

describe("parseProjectFile", () => {
    test("a valid file", () => {
        expect(parseProjectFile("{ \"version\": 1, \"main\": \"story.squiffy\", \"exclude\": [\"drafts/**\"] }")).toEqual({
            success: true, project: { version: 1, main: "story.squiffy", exclude: ["drafts/**"] },
        });
    });

    test("backButton is kept when it's given", () => {
        expect(parseProjectFile("{ \"version\": 1, \"main\": \"a.squiffy\", \"backButton\": false }")).toEqual({
            success: true, project: { version: 1, main: "a.squiffy", exclude: [], backButton: false },
        });
    });

    test("headerTitle is kept when it's given", () => {
        expect(parseProjectFile("{ \"version\": 1, \"main\": \"a.squiffy\", \"headerTitle\": true }")).toEqual({
            success: true, project: { version: 1, main: "a.squiffy", exclude: [], headerTitle: true },
        });
    });

    test("startAnywhere is kept when it's given", () => {
        expect(parseProjectFile("{ \"version\": 1, \"main\": \"a.squiffy\", \"startAnywhere\": true }")).toEqual({
            success: true, project: { version: 1, main: "a.squiffy", exclude: [], startAnywhere: true },
        });
    });

    test("id and saveButton are kept when they're given", () => {
        expect(parseProjectFile("{ \"version\": 1, \"id\": \" abc \", \"main\": \"a.squiffy\", \"saveButton\": false }")).toEqual({
            success: true, project: { version: 1, id: "abc", main: "a.squiffy", exclude: [], saveButton: false },
        });
    });

    test("strings are kept, leaving out any Squiffy doesn't know, with a warning", () => {
        const text = JSON.stringify({ version: 1, main: "a.squiffy", strings: { restart: "Recommencer", future: "x", toString: "y" } });
        expect(parseProjectFile(text)).toEqual({
            success: true, project: { version: 1, main: "a.squiffy", exclude: [], strings: { restart: "Recommencer" } },
            warnings: [
                "squiffy.json's \"strings\" has \"future\", which isn't one of the page's strings, so it's left out. It may be misspelt, or need a newer version of Squiffy.",
                "squiffy.json's \"strings\" has \"toString\", which isn't one of the page's strings, so it's left out. It may be misspelt, or need a newer version of Squiffy.",
            ],
        });
    });

    // So that a story written for a later 7.x, which may have more of these, still builds (#642)
    test("properties, panel icons and positions, and kinds of setting it doesn't know are left out, with a warning", () => {
        const text = JSON.stringify({
            version: 1, main: "a.squiffy", fonts: ["x"],
            panels: [{ passage: "x", label: "X", icon: "cat", position: "top" }],
            settings: [{ name: "a", type: "colour" }, { name: "b" }],
        });
        expect(parseProjectFile(text)).toEqual({
            success: true,
            project: { version: 1, main: "a.squiffy", exclude: [], panels: [{ passage: "x", label: "X" }], settings: [{ name: "b", label: "b", type: "toggle" }] },
            warnings: [
                "squiffy.json has \"fonts\", which this version of Squiffy doesn't know, so it's left out. It may be misspelt, or need a newer version of Squiffy.",
                "squiffy.json's panel 1's \"position\" should be \"side\" or \"button\", not \"top\", so it's a button. It may be misspelt, or need a newer version of Squiffy.",
                "squiffy.json's panel 1's \"icon\" should be one of \"bag\", \"person\", \"map\", \"help\", \"info\", \"list\", \"book\", \"star\", \"heart\", not \"cat\", so it has its label instead. It may be misspelt, or need a newer version of Squiffy.",
                "squiffy.json's setting 1's \"type\" should be \"toggle\", \"list\", \"range\", not \"colour\", so it's left out. It may be misspelt, or need a newer version of Squiffy.",
            ],
        });
    });

    test("panels are kept, trimmed", () => {
        const text = JSON.stringify({ version: 1, main: "a.squiffy", panels: [
            { passage: " status ", label: "Status", position: "side" },
            { passage: "inventory", label: "Inventory", icon: "bag" },
        ] });
        expect(parseProjectFile(text)).toEqual({
            success: true, project: { version: 1, main: "a.squiffy", exclude: [], panels: [
                { passage: "status", label: "Status", position: "side" },
                { passage: "inventory", label: "Inventory", icon: "bag" },
            ] },
        });
    });

    test("player settings are kept, with list options as values and labels", () => {
        const text = JSON.stringify({ version: 1, main: "a.squiffy", settings: [
            { name: " warnings ", label: "Content warnings", default: true, description: "Before upsetting scenes" },
            { name: "textSize", type: "list", label: "Text size", options: ["Small", { value: "large", label: "Large" }, { value: "huge" }], default: "large" },
            { name: "speed", type: "range", min: 1, max: 5, step: 1, default: 3 },
        ] });
        expect(parseProjectFile(text)).toEqual({
            success: true, project: { version: 1, main: "a.squiffy", exclude: [], settings: [
                { name: "warnings", label: "Content warnings", description: "Before upsetting scenes", type: "toggle", default: true },
                { name: "textSize", label: "Text size", type: "list", options: [
                    { value: "Small", label: "Small" }, { value: "large", label: "Large" }, { value: "huge", label: "huge" },
                ], default: "large" },
                { name: "speed", label: "speed", type: "range", min: 1, max: 5, step: 1, default: 3 },
            ] },
        });
    });

    test("persistent attributes are kept, once each (#539)", () => {
        expect(parseProjectFile("{ \"version\": 1, \"main\": \"a.squiffy\", \"persistent\": [\" endings \", \"finished\", \"endings\"] }")).toEqual({
            success: true, project: { version: 1, main: "a.squiffy", exclude: [], persistent: ["endings", "finished"] },
        });
    });

    test("warnings to ignore are kept, trimmed", () => {
        expect(parseProjectFile("{ \"version\": 1, \"main\": \"a.squiffy\", \"ignore\": [\" dead-end \", \"unknown-name board\"] }")).toEqual({
            success: true, project: { version: 1, main: "a.squiffy", exclude: [], ignore: ["dead-end", "unknown-name board"] },
        });
    });

    test("the story's details are trimmed, the cover's path is normalised, and empty ones are left out", () => {
        expect(parseProjectFile("{ \"version\": 1, \"main\": \"a.squiffy\", \"description\": \" A cave. \", \"author\": \"Ann\", \"cover\": \"./images\\\\cover.png\", \"language\": \" pt-br \" }")).toEqual({
            success: true, project: { version: 1, main: "a.squiffy", exclude: [], description: "A cave.", author: "Ann", cover: "images/cover.png", language: "pt-BR" },
        });
        expect(parseProjectFile("{ \"version\": 1, \"main\": \"a.squiffy\", \"description\": \"\", \"author\": \" \" }")).toEqual({
            success: true, project: { version: 1, main: "a.squiffy", exclude: [] },
        });
    });

    test.each([
        ["https://example.com/my-story/", "https://example.com/my-story/"],
        [" https://example.com/my-story ", "https://example.com/my-story/"],
        ["https://example.com", "https://example.com/"],
        ["https://example.com/my-story/index.html", "https://example.com/my-story/index.html"],
        ["http://Example.com/My Story/", "http://example.com/My%20Story/"],
    ])("the story's url %j is %j", (url, expected) => {
        const parsed = parseProjectFile(JSON.stringify({ version: 1, main: "a.squiffy", url }));
        expect(parsed).toEqual({ success: true, project: { version: 1, main: "a.squiffy", exclude: [], url: expected } });
    });

    test("exclude is optional, other properties are ignored, and main is normalised", () => {
        expect(parseProjectFile("{ \"$schema\": \"x\", \"version\": 1, \"main\": \"./src\\\\story.squiffy\" }")).toEqual({
            success: true, project: { version: 1, main: "src/story.squiffy", exclude: [] },
        });
    });

    test.each([
        ["not json", "{", "squiffy.json isn't valid JSON"],
        ["not an object", "[]", "should contain an object"],
        ["no version", "{ \"main\": \"a.squiffy\" }", "needs a \"version\""],
        ["a bad version", "{ \"version\": \"1\", \"main\": \"a.squiffy\" }", "should be a whole number"],
        ["no main", "{ \"version\": 1 }", "needs a \"main\" file"],
        ["main outside the folder", "{ \"version\": 1, \"main\": \"../a.squiffy\" }", "a path inside the project's folder"],
        ["main not a .squiffy file", "{ \"version\": 1, \"main\": \"a.txt\" }", "should be a .squiffy file"],
        ["exclude not a list", "{ \"version\": 1, \"main\": \"a.squiffy\", \"exclude\": \"x\" }", "should be a list"],
        ["backButton not true or false", "{ \"version\": 1, \"main\": \"a.squiffy\", \"backButton\": \"no\" }", "should be true or false"],
        ["headerTitle not true or false", "{ \"version\": 1, \"main\": \"a.squiffy\", \"headerTitle\": \"story\" }", "\"headerTitle\" should be true or false"],
        ["startAnywhere not true or false", "{ \"version\": 1, \"main\": \"a.squiffy\", \"startAnywhere\": \"yes\" }", "should be true or false"],
        ["saveButton not true or false", "{ \"version\": 1, \"main\": \"a.squiffy\", \"saveButton\": 0 }", "should be true or false"],
        ["an id that isn't text", "{ \"version\": 1, \"main\": \"a.squiffy\", \"id\": 5 }", "\"id\" should be text"],
        ["an empty id", "{ \"version\": 1, \"main\": \"a.squiffy\", \"id\": \" \" }", "\"id\" should be text"],
        ["strings not an object", "{ \"version\": 1, \"main\": \"a.squiffy\", \"strings\": [] }", "should be an object of text"],
        ["a string that isn't text", "{ \"version\": 1, \"main\": \"a.squiffy\", \"strings\": { \"back\": 1 } }", "should be an object of text"],
        ["panels not a list", "{ \"version\": 1, \"main\": \"a.squiffy\", \"panels\": {} }", "\"panels\" should be a list"],
        ["a panel that isn't an object", "{ \"version\": 1, \"main\": \"a.squiffy\", \"panels\": [\"x\"] }", "panel 1 should be an object"],
        ["a panel with no passage", "{ \"version\": 1, \"main\": \"a.squiffy\", \"panels\": [{ \"label\": \"x\" }] }", "panel 1 needs a \"passage\""],
        ["a panel with no label", "{ \"version\": 1, \"main\": \"a.squiffy\", \"panels\": [{ \"passage\": \"x\" }] }", "panel 1 needs a \"label\""],
        ["a panel position that isn't text", "{ \"version\": 1, \"main\": \"a.squiffy\", \"panels\": [{ \"passage\": \"x\", \"label\": \"x\", \"position\": 1 }] }", "should be \"side\" or \"button\""],
        ["a panel icon that isn't text", "{ \"version\": 1, \"main\": \"a.squiffy\", \"panels\": [{ \"passage\": \"x\", \"label\": \"x\", \"icon\": true }] }", "\"icon\" should be one of \"bag\""],
        ["a description that isn't text", "{ \"version\": 1, \"main\": \"a.squiffy\", \"description\": [\"x\"] }", "\"description\" should be text"],
        ["an author that isn't text", "{ \"version\": 1, \"main\": \"a.squiffy\", \"author\": 1 }", "\"author\" should be text"],
        ["a cover outside the folder", "{ \"version\": 1, \"main\": \"a.squiffy\", \"cover\": \"../cover.png\" }", "\"cover\" should be the path of an image"],
        ["a url that isn't text", "{ \"version\": 1, \"main\": \"a.squiffy\", \"url\": 1 }", "\"url\" should be text"],
        ["a url that isn't a full address", "{ \"version\": 1, \"main\": \"a.squiffy\", \"url\": \"example.com/story\" }", "\"url\" should be the published story's address"],
        ["a url that isn't a web address", "{ \"version\": 1, \"main\": \"a.squiffy\", \"url\": \"file:///story/\" }", "\"url\" should be the published story's address"],
        ["a language that isn't text", "{ \"version\": 1, \"main\": \"a.squiffy\", \"language\": 1 }", "\"language\" should be text"],
        ["a language that isn't a language tag", "{ \"version\": 1, \"main\": \"a.squiffy\", \"language\": \"English\" }", "\"language\" should be a language tag"],
        ["persistent not a list", "{ \"version\": 1, \"main\": \"a.squiffy\", \"persistent\": \"endings\" }", "\"persistent\" should be a list"],
        ["a persistent attribute that isn't a name", "{ \"version\": 1, \"main\": \"a.squiffy\", \"persistent\": [\"my endings\"] }", "\"persistent\" should be a list of attribute names"],
        ["ignore not a list", "{ \"version\": 1, \"main\": \"a.squiffy\", \"ignore\": \"dead-end\" }", "\"ignore\" should be a list"],
        ["an empty warning to ignore", "{ \"version\": 1, \"main\": \"a.squiffy\", \"ignore\": [\" \"] }", "\"ignore\" should be a list"],
        ["an internal persistent attribute", "{ \"version\": 1, \"main\": \"a.squiffy\", \"persistent\": [\"_section\"] }", "\"persistent\" should be a list of attribute names"],
        ["settings as a persistent attribute", "{ \"version\": 1, \"main\": \"a.squiffy\", \"persistent\": [\"settings\"] }", "can't have \"settings\""],
        ...([
            ["settings not a list", "{}", "\"settings\" should be a list"],
            ["a setting that isn't an object", "[1]", "setting 1 should be an object"],
            ["a setting with no name", "[{ \"label\": \"x\" }]", "setting 1 needs a \"name\""],
            ["a setting with a name that isn't an attribute name", "[{ \"name\": \"text size\" }]", "setting 1 needs a \"name\" of letters"],
            ["two settings with the same name", "[{ \"name\": \"a\" }, { \"name\": \"a\" }]", "more than one setting called \"a\""],
            ["a setting type that isn't text", "[{ \"name\": \"a\", \"type\": 1 }]", "\"type\" should be \"toggle\", \"list\", \"range\""],
            ["a toggle whose default isn't true or false", "[{ \"name\": \"a\", \"default\": \"yes\" }]", "should be true or false"],
            ["a list with no options", "[{ \"name\": \"a\", \"type\": \"list\" }]", "needs \"options\""],
            ["a list with an empty option", "[{ \"name\": \"a\", \"type\": \"list\", \"options\": [\"\"] }]", "needs \"options\""],
            ["a list with an option twice", "[{ \"name\": \"a\", \"type\": \"list\", \"options\": [\"x\", \"x\"] }]", "the same option more than once"],
            ["a list whose default isn't an option", "[{ \"name\": \"a\", \"type\": \"list\", \"options\": [\"x\"], \"default\": \"y\" }]", "should be one of its options"],
            ["a range with no max", "[{ \"name\": \"a\", \"type\": \"range\", \"min\": 1 }]", "needs a \"min\" and a \"max\""],
            ["a range with min above max", "[{ \"name\": \"a\", \"type\": \"range\", \"min\": 5, \"max\": 1 }]", "needs a \"min\" and a \"max\""],
            ["a range with a step of 0", "[{ \"name\": \"a\", \"type\": \"range\", \"min\": 1, \"max\": 5, \"step\": 0 }]", "\"step\" should be a number above 0"],
            ["a range whose default is outside it", "[{ \"name\": \"a\", \"type\": \"range\", \"min\": 1, \"max\": 5, \"default\": 9 }]", "from its \"min\" to its \"max\""],
        ].map(([name, settings, error]) => [name, `{ "version": 1, "main": "a.squiffy", "settings": ${settings} }`, error])),
    ])("refuses %s", (_, text, error) => {
        const result = parseProjectFile(text);
        expect(result.success).toBe(false);
        expect(!result.success && result.error).toContain(error);
    });

    test("refuses a newer version, saying a newer Squiffy is needed", () => {
        expect(parseProjectFile("{ \"version\": 2, \"main\": \"a.squiffy\" }")).toEqual({
            success: false, error: "This story's squiffy.json is version 2, which needs a newer version of Squiffy.",
        });
    });
});

describe("story map positions", () => {
    test("anything that isn't a position is left out, rather than being an error", () => {
        const parsed = parseProjectFile(JSON.stringify({
            version: 1, main: "a.squiffy",
            map: { sections: { a: [1, 2], b: "here", c: [1], d: [1, "2"] }, passages: { a: { p: [3, 4], q: null }, b: [1, 2] } },
        }));
        expect(parsed.success && parsed.project.map).toEqual({ sections: { a: [1, 2] }, passages: { a: { p: [3, 4] } } });
        const sized = parseProjectFile(JSON.stringify({
            version: 1, main: "a.squiffy",
            map: { sizes: { sections: { a: "wide", b: "huge", c: 2 }, passages: { a: { p: "tall", q: "small" }, b: "large" } } },
        }));
        expect(sized.success && sized.project.map).toEqual({ sections: {}, passages: {}, sizes: { sections: { a: "wide" }, passages: { a: { p: "tall" } } } });
        const notAMap = parseProjectFile(JSON.stringify({ version: 1, main: "a.squiffy", map: "no" }));
        expect(notAMap.success && notAMap.project.map).toBeUndefined();
    });
});

describe("getStoryFiles", () => {
    test("every other .squiffy, .css and .js file, sorted by path, skipping node_modules and dot-folders", () => {
        const paths = [
            "story.squiffy", "b.squiffy", "a/z.squiffy", "B.squiffy", "notes.txt", "script.js", "lib/a.js", "style.css",
            "node_modules/x/y.squiffy", "node_modules/x/y.js", ".git/a.squiffy", "sub/.hidden/c.squiffy", ".dot.squiffy",
        ];
        expect(getStoryFiles(project("story.squiffy"), paths)).toEqual({
            main: "story.squiffy",
            included: [".dot.squiffy", "B.squiffy", "a/z.squiffy", "b.squiffy"],
            stylesheets: ["style.css"],
            scripts: ["lib/a.js", "script.js"],
            excluded: [],
        });
    });

    test("exclude leaves out stylesheets and scripts too", () => {
        const result = getStoryFiles(project("story.squiffy", ["lib", "x.css"]), ["story.squiffy", "lib/a.js", "lib/b.css", "x.css", "y.css"]);
        expect(result.stylesheets).toEqual(["y.css"]);
        expect(result.scripts).toEqual([]);
        expect(result.excluded).toEqual(["lib/a.js", "lib/b.css", "x.css"]);
    });

    test("the build folder is never part of the story", () => {
        const result = getStoryFiles(project("story.squiffy"), ["story.squiffy", "build/story.js", "build/style.css", "build/a.squiffy", "src/build/b.js"]);
        expect(storyFileList(result)).toEqual(["src/build/b.js"]);
        expect(result.excluded).toEqual([]);
    });

    test("a subfolder with a squiffy.json of its own is a story of its own, so it's left out", () => {
        const result = getStoryFiles(project("story.squiffy"), [
            "story.squiffy", "squiffy.json", "a.squiffy",
            "other/squiffy.json", "other/story.squiffy", "other/style.css", "other/deeper/b.squiffy",
            "others/c.squiffy",
        ]);
        expect(storyFileList(result)).toEqual(["a.squiffy", "others/c.squiffy"]);
        expect(result.excluded).toEqual([]);
    });

    test("a subfolder's squiffy.json doesn't leave out the folder the main file is in", () => {
        const result = getStoryFiles(project("src/story.squiffy"), ["src/story.squiffy", "src/squiffy.json", "src/b.squiffy", "squiffy.json"]);
        expect(storyFileList(result)).toEqual(["src/b.squiffy"]);
    });

    test("an old build next to the main file is left out, if there's an index.html with it", () => {
        const old = ["story.js", "style.css", "squiffy.css", "squiffy.runtime.js", "squiffy.runtime.global.js"];
        expect(storyFileList(getStoryFiles(project("story.squiffy"), ["story.squiffy", "index.html", ...old, "mine.css"])))
            .toEqual(["mine.css"]);
        // Next to the main file, wherever that is
        expect(storyFileList(getStoryFiles(project("src/story.squiffy"), ["src/story.squiffy", "src/index.html", ...old.map(f => "src/" + f), "story.js"])))
            .toEqual(["story.js"]);
        expect(storyFileList(getStoryFiles(project("story.squiffy"), ["story.squiffy", "style.css", "squiffy.css"]))).toEqual(["squiffy.css", "style.css"]);
    });

    test("exclude patterns, matching a file or a folder it's in", () => {
        const paths = ["story.squiffy", "drafts/a.squiffy", "drafts/old/b.squiffy", "_scratch.squiffy", "ch/_x.squiffy", "old/c.squiffy", "keep.squiffy"];
        const result = getStoryFiles(project("story.squiffy", ["drafts/**", "_*.squiffy", "old"]), paths);
        expect(result.included).toEqual(["ch/_x.squiffy", "keep.squiffy"]);
        expect(result.excluded).toEqual(["_scratch.squiffy", "drafts/a.squiffy", "drafts/old/b.squiffy", "old/c.squiffy"]);
    });

    test("extra folders and files to skip", () => {
        expect(getStoryFiles(project("s.squiffy"), ["s.squiffy", "out/a.squiffy", "b.squiffy"], ["out"]).included).toEqual(["b.squiffy"]);
        expect(getStoryFiles(project("s.squiffy"), ["s.squiffy", "vite.config.js", "a.js"], ["vite.config.js"]).scripts).toEqual(["a.js"]);
    });

    test("isExcluded with ** in the middle", () => {
        expect(isExcluded("a/b/c/test.squiffy", ["a/**/test.squiffy"])).toBe(true);
        expect(isExcluded("a/test.squiffy", ["a/**/test.squiffy"])).toBe(true);
        expect(isExcluded("b/test.squiffy", ["a/**/test.squiffy"])).toBe(false);
    });
});

describe("writing project files", () => {
    test("a new file", () => {
        expect(JSON.parse(formatProjectFile({ main: "story.squiffy", exclude: ["x.squiffy"], id: "abc" }))).toEqual({
            $schema: "https://squiffystory.com/schema/squiffy.json", version: 1, id: "abc", main: "story.squiffy", exclude: ["x.squiffy"],
        });
        expect(JSON.parse(formatProjectFile({ main: "story.squiffy" })).exclude).toBeUndefined();
    });

    test("a new file has its language, if it's a language tag", () => {
        expect(JSON.parse(formatProjectFile({ main: "story.squiffy", language: "pt-br" })).language).toBe("pt-BR");
        expect(JSON.parse(formatProjectFile({ main: "story.squiffy", language: "English" })).language).toBeUndefined();
        expect(JSON.parse(formatProjectFile({ main: "story.squiffy" })).language).toBeUndefined();
    });

    test("a new file gets a new random id", () => {
        const randomUUID = vi.spyOn(crypto, "randomUUID")
            .mockReturnValueOnce("1-1-1-1-1")
            .mockReturnValueOnce("2-2-2-2-2");
        expect(JSON.parse(formatProjectFile({ main: "story.squiffy" })).id).toBe("1-1-1-1-1");
        expect(JSON.parse(formatProjectFile({ main: "story.squiffy" })).id).toBe("2-2-2-2-2");
        randomUUID.mockRestore();
    });

    test("updates keep other properties and the indentation", () => {
        const text = "{\n    \"version\": 1,\n    \"main\": \"a.squiffy\",\n    \"custom\": true\n}\n";
        expect(updateProjectFile(text, { main: "b.squiffy", exclude: ["c.squiffy"] }))
            .toBe("{\n    \"version\": 1,\n    \"main\": \"b.squiffy\",\n    \"custom\": true,\n    \"exclude\": [\n        \"c.squiffy\"\n    ]\n}\n");
        expect(JSON.parse(updateProjectFile("{ \"version\": 1, \"main\": \"a.squiffy\", \"exclude\": [\"x\"] }", { exclude: [] })!))
            .toEqual({ version: 1, main: "a.squiffy" });
        expect(updateProjectFile("{", { main: "x" })).toBeUndefined();
    });

    test("an ID is added after the version, or changed where it is", () => {
        const text = "{\n  \"$schema\": \"https://squiffystory.com/schema/squiffy.json\",\n  \"version\": 1,\n  \"main\": \"a.squiffy\"\n}\n";
        expect(Object.keys(JSON.parse(updateProjectFile(text, { id: "abc" })!))).toEqual(["$schema", "version", "id", "main"]);
        expect(Object.keys(JSON.parse(updateProjectFile("{\"main\": \"a.squiffy\"}", { id: "abc" })!))).toEqual(["id", "main"]);
        const changed = JSON.parse(updateProjectFile("{\"main\": \"a.squiffy\", \"id\": \"old\"}", { id: "new" })!);
        expect(changed).toEqual({ main: "a.squiffy", id: "new" });
    });

    test("the story's details are set, trimmed, and removed when empty", () => {
        const text = "{\n  \"version\": 1,\n  \"main\": \"a.squiffy\"\n}\n";
        const updated = updateProjectFile(text, { description: " A cave. ", author: "Ann", cover: "cover.png", url: "https://example.com/" })!;
        expect(JSON.parse(updated)).toEqual({ version: 1, main: "a.squiffy", description: "A cave.", author: "Ann", cover: "cover.png", url: "https://example.com/" });
        expect(updateProjectFile(updated, { description: "", author: " ", cover: "", url: "" })).toBe(text);
        expect(JSON.parse(updateProjectFile(updated, { author: "Bo" })!).description).toBe("A cave.");
    });

    test("story map box sizes, and removed when there are none", () => {
        const text = "{\n  \"version\": 1,\n  \"main\": \"a.squiffy\"\n}\n";
        const map = { sections: { Cave: [1, 2] as [number, number] }, passages: {}, sizes: { sections: { Cave: "wide" as const }, passages: { Cave: { look: "large" as const }, Empty: {} } } };
        const updated = updateProjectFile(text, { map })!;
        expect(JSON.parse(updated).map).toEqual({ sections: { Cave: [1, 2] }, sizes: { sections: { Cave: "wide" }, passages: { Cave: { look: "large" } } } });
        const parsed = parseProjectFile(updated);
        expect(parsed.success && parsed.project.map).toEqual({ sections: { Cave: [1, 2] }, passages: {}, sizes: { sections: { Cave: "wide" }, passages: { Cave: { look: "large" } } } });
        expect(updateProjectFile(updated, { map: { sections: {}, passages: {}, sizes: { sections: {}, passages: {} } } })).toBe(text);
        expect(updateProjectFile(updated, { map: { sections: {}, passages: {} } })).toBe(text);
    });

    test("story map positions, one to a line, and removed when there are none", () => {
        const text = "{\n  \"version\": 1,\n  \"main\": \"a.squiffy\"\n}\n";
        const updated = updateProjectFile(text, { map: { sections: { Cave: [120, -40] }, passages: { Cave: { look: [130, 0] }, Empty: {} } } })!;
        expect(updated).toBe("{\n  \"version\": 1,\n  \"main\": \"a.squiffy\",\n  \"map\": {\n    \"sections\": {\n      \"Cave\": [120, -40]\n    },\n    \"passages\": {\n      \"Cave\": {\n        \"look\": [130, 0]\n      }\n    }\n  }\n}\n");
        expect(parseProjectFile(updated)).toEqual({
            success: true,
            project: { version: 1, main: "a.squiffy", exclude: [], map: { sections: { Cave: [120, -40] }, passages: { Cave: { look: [130, 0] } } } },
        });
        expect(updateProjectFile(updated, { map: { sections: {}, passages: {} } })).toBe(text);
        expect(updateProjectFile(text, { map: { sections: { a: [1, 2] }, passages: {} } }))
            .toBe("{\n  \"version\": 1,\n  \"main\": \"a.squiffy\",\n  \"map\": {\n    \"sections\": {\n      \"a\": [1, 2]\n    }\n  }\n}\n");
    });

    // #695
    test("moving a box changes only the map, leaving the rest of the file as it was written", () => {
        const before = (map: string) => [
            "{",
            "  \"version\": 1,",
            "  \"main\": \"a.squiffy\",",
            "  \"panels\": [",
            "    { \"passage\": \"scoreboard\", \"position\": \"right\" }",
            "  ],",
            "  \"map\": {",
            "    \"sections\": {",
            `      "Cave": [${map}]`,
            "    }",
            "  },",
            "  \"settings\": [{ \"attribute\": \"speed\", \"type\": \"choice\", \"options\": [\"slow\", \"fast\"] }]",
            "}",
            "",
        ].join("\n");
        expect(updateProjectFile(before("1, 2"), { map: { sections: { Cave: [30, -4] }, passages: {} } })).toBe(before("30, -4"));
        // Nothing changed, nothing rewritten
        expect(updateProjectFile(before("1, 2"), { map: { sections: { Cave: [1, 2] }, passages: {} } })).toBe(before("1, 2"));
    });

    test("a new property is indented as the file is, with its line endings", () => {
        const text = "{\r\n\t\"version\": 1,\r\n\t\"main\": \"a.squiffy\", \"custom\": { \"a\": 1 }\r\n}";
        expect(updateProjectFile(text, { map: { sections: { a: [1, 2] }, passages: {} }, id: "abc" })).toBe(
            "{\r\n\t\"version\": 1,\r\n\t\"id\": \"abc\",\r\n\t\"main\": \"a.squiffy\", \"custom\": { \"a\": 1 },\r\n\t\"map\": {\r\n\t\t\"sections\": {\r\n\t\t\t\"a\": [1, 2]\r\n\t\t}\r\n\t}\r\n}");
    });

    test("a property is removed without touching the others", () => {
        const text = "{\n  \"version\": 1,\n  \"exclude\": [\"x\"],\n  \"main\": \"a.squiffy\", \"custom\": [1,2]\n}\n";
        expect(updateProjectFile(text, { exclude: [] })).toBe("{\n  \"version\": 1,\n  \"main\": \"a.squiffy\", \"custom\": [1,2]\n}\n");
    });

    test("edits go to the properties JSON.parse reads", () => {
        expect(updateProjectFile("{}", { main: "a.squiffy" })).toBe("{\n  \"main\": \"a.squiffy\"\n}");
        expect(updateProjectFile("{ \"main\": \"a\", \"main\": \"b\" }", { main: "c" })).toBe("{ \"main\": \"a\", \"main\": \"c\" }");
        // Every copy is removed, or JSON.parse would read the one before
        expect(updateProjectFile("{\"exclude\": [\"a\"], \"main\": \"m\", \"exclude\": [\"b\"]}", { exclude: [] })).toBe("{\"main\": \"m\"}");
    });

    test("a map that's the same, with its keys in another order, isn't rewritten", () => {
        const text = "{\n  \"main\": \"a.squiffy\",\n  \"map\": { \"passages\": { \"Cave\": { \"look\": [3, 4] } }, \"sections\": { \"Cave\": [1, 2] }, \"zoom\": 2 }\n}\n";
        expect(updateProjectFile(text, { map: { sections: { Cave: [1, 2] }, passages: { Cave: { look: [3, 4] } } } })).toBe(text);
    });

    test("an object written on one line stays on one line", () => {
        expect(updateProjectFile("{ \"version\": 1, \"main\": \"a\" }", { id: "abc", map: { sections: { a: [1, 2] }, passages: {} } }))
            .toBe("{ \"version\": 1, \"id\": \"abc\", \"main\": \"a\", \"map\": {\"sections\":{\"a\":[1,2]}} }");
        expect(updateProjectFile("{ \"main\": \"a\" }", { id: "abc" })).toBe("{ \"id\": \"abc\", \"main\": \"a\" }");
        // A first property on the "{" line has a new one before it on that line
        expect(updateProjectFile("{ \"main\": \"a\",\n  \"x\": 1 }", { id: "abc" })).toBe("{ \"id\": \"abc\", \"main\": \"a\",\n  \"x\": 1 }");
    });
});

// Like the CLI: getMatchingFilenames leaves out files already included, and getContent records them
const folder = (files: Record<string, string>, main: string) => {
    const included = new Set([main]);
    return {
        getMatchingFilenames: async (pattern: string) => {
            const regex = new RegExp("^" + pattern.replace(/\./g, "\\.").replace(/\*/g, "[^/]*") + "$");
            return Object.keys(files).filter(name => regex.test(name) && !included.has(name)).sort();
        },
        getContent: async (filename: string) => {
            included.add(filename);
            return files[filename];
        },
        getLocalFilename: (filename: string) => filename,
    };
};

const compileFolder = async (files: Record<string, string>, main = "story.squiffy", warnings: string[] = []) => {
    const story = getStoryFiles(project(main), Object.keys(files));
    return compile({
        scriptBaseFilename: main,
        script: files[main],
        externalFiles: folder(files, main),
        storyFiles: storyFileList(story),
        onWarning: warning => warnings.push(warning),
    });
};

describe("folder mode", () => {
    test("the main file first, then the rest by path, without @imports", async () => {
        const result = await compileFolder({
            "story.squiffy": "@title Folder\n[[start]]:\nGo to [[b]] or [[a]].\n+++More\nmore",
            "b.squiffy": "[[b]]:\nB\n+++Next\nnext",
            "a.squiffy": "[[a]]:\nA",
        });
        if (!result.success) throw new Error(result.errors.join("\n"));
        expect(result.output.story.start).toBe("start");
        expect(result.getUiInfo().title).toBe("Folder");
        expect(Object.keys(result.output.story.sections)).toEqual(["start", "_continue1", "a", "b", "_continue2"]);
        expect(result.diagnostics).toEqual([]);
    });

    test("an @import in the main file still runs where it's written, and nothing is processed twice", async () => {
        const result = await compileFolder({
            "story.squiffy": "[[start]]:\nhi\n@import c.squiffy\n\n[[end]]:\nbye",
            "a.squiffy": "[[a]]:\nA",
            "c.squiffy": "[[c]]:\nC",
        });
        if (!result.success) throw new Error(result.errors.join("\n"));
        expect(Object.keys(result.output.story.sections)).toEqual(["start", "c", "end", "a"]);
        expect(result.diagnostics.map(d => [d.code, d.severity, d.file, d.range.start.line])).toEqual([
            ["squiffy/redundant-import", "hint", "story.squiffy", 2],
        ]);
    });

    test("hints aren't passed to onWarning", async () => {
        const warnings: string[] = [];
        await compileFolder({ "story.squiffy": "@import a.squiffy\n[[s]]:\n", "a.squiffy": "[[a]]:\n" }, "story.squiffy", warnings);
        expect(warnings).toEqual([]);
    });

    test("no hint for an @import of an excluded file, or one that also brings in an excluded script", async () => {
        const files = {
            "story.squiffy": "@import drafts/x.squiffy\n@import *.*\n[[s]]:\n",
            "drafts/x.squiffy": "[[x]]:\n",
            "a.squiffy": "[[a]]:\n",
            "a.js": "",
        };
        const story = getStoryFiles(project("story.squiffy", ["drafts/**", "a.js"]), Object.keys(files));
        const result = await compile({
            scriptBaseFilename: "story.squiffy", script: files["story.squiffy"],
            externalFiles: folder(files, "story.squiffy"), storyFiles: storyFileList(story),
        });
        if (!result.success) throw new Error(result.errors.join("\n"));
        expect(result.diagnostics).toEqual([]);
        expect(Object.keys(result.output.story.sections)).toEqual(["x", "a", "s"]);
    });

    test("stylesheets and scripts are added without @imports, after any that are @imported", async () => {
        const result = await compileFolder({
            "story.squiffy": "@import lib/z.js\n[[s]]:\n",
            "a.css": "", "b.css": "", "lib/z.js": "", "a.js": "", "notes.txt": "",
        });
        if (!result.success) throw new Error(result.errors.join("\n"));
        expect(result.getUiInfo().externalStylesheets).toEqual(["a.css", "b.css"]);
        expect(result.getUiInfo().externalScripts).toEqual(["lib/z.js", "a.js"]);
        expect(result.diagnostics.map(d => [d.code, d.range.start.line])).toEqual([["squiffy/redundant-import", 0]]);
    });

    test("a script read by @ui isn't added to the page as well", async () => {
        const result = await compileFolder({
            "story.squiffy": "@ui lib/helpers.js\n[[s]]:\n",
            "lib/helpers.js": "window.helped = true;",
            "other.js": "",
        });
        if (!result.success) throw new Error(result.errors.join("\n"));
        expect(result.getUiInfo().externalScripts).toEqual(["other.js"]);
        expect(await result.getJs()).toContain("window.helped = true;");
    });

    test("an excluded stylesheet is only added if it's @imported", async () => {
        const files = { "story.squiffy": "[[s]]:\n", "a.css": "", "b.css": "" };
        const story = getStoryFiles(project("story.squiffy", ["*.css"]), Object.keys(files));
        const compileWith = (script: string) => compile({
            scriptBaseFilename: "story.squiffy", script,
            externalFiles: folder(files, "story.squiffy"), storyFiles: storyFileList(story),
        });
        const without = await compileWith(files["story.squiffy"]);
        const withImport = await compileWith("@import b.css\n[[s]]:\n");
        if (!without.success || !withImport.success) throw new Error("failed");
        expect(without.getUiInfo().externalStylesheets).toEqual([]);
        expect(withImport.getUiInfo().externalStylesheets).toEqual(["b.css"]);
        expect(withImport.diagnostics).toEqual([]);
    });

    test("@title and @start outside the main file are ignored, with a warning", async () => {
        const warnings: string[] = [];
        const result = await compileFolder({
            "story.squiffy": "@title Main\n[[start]]:\n[[other]]",
            "other.squiffy": "@title Other\n@start other\n[[other]]:\n",
        }, "story.squiffy", warnings);
        if (!result.success) throw new Error(result.errors.join("\n"));
        expect(result.getUiInfo().title).toBe("Main");
        expect(result.output.story.start).toBe("start");
        expect(warnings).toEqual([
            "WARNING: other.squiffy line 1: @title only works in the story's main file, so this was ignored.",
            "WARNING: other.squiffy line 2: @start only works in the story's main file, so this was ignored.",
        ]);
    });

    test("@title in an @imported file still works outside folder mode", async () => {
        const files = { "story.squiffy": "@import other.squiffy\n[[s]]:\n", "other.squiffy": "@title Other\n" };
        const result = await compile({ scriptBaseFilename: "story.squiffy", script: files["story.squiffy"], externalFiles: folder(files, "story.squiffy") });
        if (!result.success) throw new Error(result.errors.join("\n"));
        expect(result.getUiInfo().title).toBe("Other");
    });

    test("an error in another file stops the build", async () => {
        const result = await compileFolder({ "story.squiffy": "[[s]]:\n", "b.squiffy": "[p]:\norphan" });
        expect(result.success).toBe(false);
        expect(!result.success && result.errors).toEqual([
            "ERROR: b.squiffy line 1: Can't add passage \"p\" as no section has been created.",
        ]);
    });
});

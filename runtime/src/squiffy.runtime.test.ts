import { expect, test, describe, beforeEach, afterEach, beforeAll, vi } from "vitest";
import fs from "fs/promises";
import globalJsdom from "global-jsdom";
import { init } from "./squiffy.runtime.js";
import { compile as squiffyCompile, convertSetters } from "squiffy-compiler";

// Mock crypto.randomUUID() to return a stable value for tests
beforeAll(() => {
    const mockUUID = "00000000-0000-0000-0000-000000000000";
    vi.stubGlobal("crypto", {
        randomUUID: () => mockUUID
    });
});

const html = `
<!DOCTYPE html>
<html>
<head>
</head>
<body>
    <div id="squiffy">
    </div>
    <div id="test">
    </div>
</body>
</html>
`;

// expressions: compile as a story with a squiffy.json, whose setters take expressions (#373)
const compile = async (script: string, scriptBaseFilename?: string, expressions = false) => {
    const compileResult = await squiffyCompile({
        script: script,
        scriptBaseFilename: scriptBaseFilename,
        expressions,
    });

    if (!compileResult.success) {
        throw new Error("Compile failed");
    }

    const story = compileResult.output.story;
    const js = compileResult.output.js.map(jsLines => new Function("squiffy", "get", "set", jsLines.join("\n")));

    return {
        story: {
            js: js as any,
            ...story,
        },
    };
};

const initScript = async (script: string, expressions = false) => {
    const element = document.getElementById("squiffy");

    if (!element) {
        throw new Error("Element not found");
    }

    const compileResult = await compile(script, undefined, expressions);

    const squiffyApi = await init({
        element: element,
        story: compileResult.story,
    });

    await squiffyApi.begin();

    return {
        squiffyApi,
        element
    };
};

// Starts a story whose start section has this text, which the compiler would refuse, as it
// reports template errors itself, to test how the runtime shows them (in a story built by an
// older compiler, say)
const initBrokenText = async (text: string) => {
    const element = document.getElementById("squiffy")!;
    const { story } = await compile("[[start]]:\nPlaceholder.");
    (story.sections as any).start.text = text;
    const squiffyApi = await init({ element, story });
    await squiffyApi.begin();
    return { squiffyApi, element };
};

const findLink = (element: HTMLElement, linkType: string, linkText: string, onlyEnabled: boolean = false) => {
    const links = onlyEnabled
        ? element.querySelectorAll(`.squiffy-output-section:last-child a.squiffy-link.link-${linkType}`)
        : element.querySelectorAll(`a.squiffy-link.link-${linkType}`);
    return Array.from(links).find(link => link.textContent === linkText && (onlyEnabled ? !link.classList.contains("disabled") : true)) as HTMLElement;
};

const getTestOutput = () => {
    const testElement = document.getElementById("test");
    if (!testElement) {
        throw new Error("Test element not found");
    }
    return testElement.innerText;
};

let cleanup: { (): void };

beforeEach(() => {
    cleanup = globalJsdom(html);
});

afterEach(() => {
    localStorage.clear();
    cleanup();
});

test('"Hello world" script should run', async () => {
    const { element } = await initScript("Hello world");
    expect(element.innerHTML).toMatchSnapshot();
});

test("squiffy.story.go() in section JS navigates without showing original section content", async () => {
    // Regression test for https://github.com/textadventures/squiffy/issues/179
    // Note: the 4-space indent on the next line is the squiffy JS syntax - don't trim it!
    const script = `    squiffy.story.go('destination');
Default section text that should not appear.

[[destination]]:
Destination section text.`;

    const { element } = await initScript(script);

    // Only the destination section content should be visible
    const html = element.innerHTML;
    expect(html).toContain("Destination section text.");
    expect(html).not.toContain("Default section text that should not appear.");

    // The destination section should be the only section element (no empty default section)
    expect(element.querySelectorAll(".squiffy-output-section").length).toBe(1);
    expect(element.querySelector(".squiffy-output-section")?.getAttribute("data-section")).toBe("destination");
});

test("squiffy.story.seen() in JS reports which sections and passages have been seen", async () => {
    // Note: the 4-space indent on the JS lines is the squiffy JS syntax - don't trim it!
    const script = `Click [a] then [check].

[a]:
Passage a.

[check]:
    squiffy.set("seen_a", squiffy.story.seen("a"));
    squiffy.set("seen_b", squiffy.story.seen("b"));
    squiffy.set("seen_start", squiffy.story.seen("_default"));
Checked.`;

    const { squiffyApi, element } = await initScript(script);

    await squiffyApi.clickLink(findLink(element, "passage", "a"));
    await squiffyApi.clickLink(findLink(element, "passage", "check"));

    expect(squiffyApi.get("seen_a")).toBe(true);
    expect(squiffyApi.get("seen_b")).toBe(false);
    expect(squiffyApi.get("seen_start")).toBe(true);
});

test("Click a section link", async () => {
    const script = await fs.readFile("../compiler/test/fixtures/test/example.squiffy", "utf-8");
    const { squiffyApi, element } = await initScript(script);
    expect(element.innerHTML).toMatchSnapshot();

    expect(element.querySelectorAll("a.squiffy-link").length).toBe(10);
    const linkToPassage = findLink(element, "passage", "a link to a passage");
    const section3Link = findLink(element, "section", "section 3");

    expect(linkToPassage).not.toBeNull();
    expect(section3Link).not.toBeNull();
    expect(linkToPassage.classList).not.toContain("disabled");

    const handler = vi.fn();
    const off = squiffyApi.on("linkClick", handler);

    const handled = await squiffyApi.clickLink(section3Link);
    expect(handled).toBe(true);

    expect(element.innerHTML).toMatchSnapshot();

    // passage link is from the previous section, so should be unclickable
    expect(await squiffyApi.clickLink(linkToPassage)).toBe(false);

    // await for the event to be processed
    await Promise.resolve();

    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(
        expect.objectContaining({ linkType: "section" })
    );
    off();
});

test("Click a section link and go back", async () => {
    const script = await fs.readFile("../compiler/test/fixtures/test/example.squiffy", "utf-8");
    const { squiffyApi, element } = await initScript(script);

    const linkToPassage = findLink(element, "passage", "a link to a passage");
    const section3Link = findLink(element, "section", "section 3");
    expect(section3Link).not.toBeNull();

    await squiffyApi.clickLink(section3Link);

    // passage link is from the previous section, so should be unclickable
    expect(await squiffyApi.clickLink(linkToPassage)).toBe(false);

    // now go back
    squiffyApi.goBack();

    expect(element.innerHTML).toMatchSnapshot();

    // passage link should be clickable now
    expect(await squiffyApi.clickLink(linkToPassage)).toBe(true);
});

test("canGoBack says whether there's anything to go back to", async () => {
    const { squiffyApi, element } = await initScript("[[a]]:\nGo to [[b]].\n\n[[b]]:\nThe end.");
    expect(squiffyApi.canGoBack()).toBe(false);

    await squiffyApi.clickLink(findLink(element, "section", "b"));
    expect(squiffyApi.canGoBack()).toBe(true);

    squiffyApi.goBack();
    expect(squiffyApi.canGoBack()).toBe(false);
});

test("canGoBack is true for a saved game that has somewhere to go back to", async () => {
    const element = document.getElementById("squiffy")!;
    const compileResult = await compile("[[a]]:\nGo to [[b]].\n\n[[b]]:\nThe end.");
    const first = await init({ element, story: compileResult.story, persist: true });
    await first.begin();
    await first.clickLink(findLink(element, "section", "b"));

    // A new page loads the saved game, which doesn't fire canGoBackChanged
    element.innerHTML = "";
    const second = await init({ element, story: compileResult.story, persist: true });
    await second.begin();
    expect(second.canGoBack()).toBe(true);
});

test("Going back is saved, so a saved game doesn't bring back what was undone", async () => {
    const element = document.getElementById("squiffy")!;
    const compileResult = await compile("[[a]]:\nGo to [[b]].\n\n[[b]]:\nLook at the [view].\n\n[view]:\nIt's lovely.");
    const first = await init({ element, story: compileResult.story, persist: true });
    await first.begin();
    await first.clickLink(findLink(element, "section", "b"));
    await first.clickLink(findLink(element, "passage", "view"));
    first.goBack();
    expect(element.innerHTML).not.toContain("lovely");

    element.innerHTML = "";
    const second = await init({ element, story: compileResult.story, persist: true });
    await second.begin();
    expect(element.innerHTML).toContain("Look at the");
    expect(element.innerHTML).not.toContain("lovely");
});

test("Click a passage link", async () => {
    const script = await fs.readFile("../compiler/test/fixtures/test/example.squiffy", "utf-8");
    const { squiffyApi, element } = await initScript(script);
    expect(element.innerHTML).toMatchSnapshot();

    expect(element.querySelectorAll("a.squiffy-link").length).toBe(10);
    const linkToPassage = findLink(element, "passage", "a link to a passage");
    const section3Link = findLink(element, "section", "section 3");

    expect(linkToPassage).not.toBeNull();
    expect(section3Link).not.toBeNull();
    expect(linkToPassage.classList).not.toContain("disabled");

    const handler = vi.fn();
    const off = squiffyApi.on("linkClick", handler);

    const handled = await squiffyApi.clickLink(linkToPassage);
    expect(handled).toBe(true);

    expect(linkToPassage.classList).toContain("disabled");
    expect(element.innerHTML).toMatchSnapshot();

    // shouldn't be able to click it again
    expect(await squiffyApi.clickLink(linkToPassage)).toBe(false);

    // await for the event to be processed
    await Promise.resolve();

    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(
        expect.objectContaining({ linkType: "passage" })
    );
    off();
});

test("Click a passage link and go back", async () => {
    const script = await fs.readFile("../compiler/test/fixtures/test/example.squiffy", "utf-8");
    const { squiffyApi, element } = await initScript(script);

    const linkToPassage = findLink(element, "passage", "a link to a passage");

    await squiffyApi.clickLink(linkToPassage);

    // the passage link was clicked, so should be disabled
    expect(linkToPassage.classList).toContain("disabled");

    // now go back
    squiffyApi.goBack();

    expect(element.innerHTML).toMatchSnapshot();

    // passage link should be clickable now
    expect(await squiffyApi.clickLink(linkToPassage)).toBe(true);
});

test("Turn-count passages share an output block with the passage they follow", async () => {
    // https://github.com/textadventures/squiffy/issues/123
    const script = `
[[start]]:
Choose [a], [b] or [c]

[a]:
You chose a.

[b]:
You chose b.

[c]:
You chose c.

[@1]:
Turn one.

[@last]:
Last turn.
`;
    const { squiffyApi, element } = await initScript(script);

    const expectSingleBlock = (passageName: string, expectedText: string[]) => {
        const passageElement = element.querySelector(`.squiffy-output-passage[data-passage="${passageName}"]`);
        const blocks = passageElement!.querySelectorAll(".squiffy-output-block");
        expect(blocks.length).toBe(1);
        expect(Array.from(blocks[0].children).map(c => c.textContent)).toEqual(expectedText);
    };

    await squiffyApi.clickLink(findLink(element, "passage", "a"));
    expectSingleBlock("a", ["You chose a.", "Turn one."]);

    await squiffyApi.clickLink(findLink(element, "passage", "b"));
    await squiffyApi.clickLink(findLink(element, "passage", "c"));
    expectSingleBlock("c", ["You chose c.", "Last turn."]);
});

test("[@after] runs after every passage, before @1 and @last, and with @repeat passages", async () => {
    // https://github.com/textadventures/squiffy/issues/523
    const script = `
[[start]]:
Talk to the [guard], or look at the [a] or the [b].

[guard]:
@repeat
Talk.

[a]:
A.

[b]:
B.

[@after]:
@inc ticks
Tick {{ticks}}.

[@1]:
One.

[@last]:
Last.
`;
    const { squiffyApi, element } = await initScript(script);
    const passageTexts = () => Array.from(element.querySelectorAll(".squiffy-output-passage"))
        .map(p => Array.from(p.querySelectorAll(".squiffy-output-block > *")).map(c => c.textContent!.trim()));

    await squiffyApi.clickLink(findLink(element, "passage", "guard"));
    expect(passageTexts().at(-1)).toEqual(["Talk.", "Tick 1."]);
    await squiffyApi.clickLink(findLink(element, "passage", "a"));
    expect(passageTexts().at(-1)).toEqual(["A.", "Tick 2.", "One."]);
    await squiffyApi.clickLink(findLink(element, "passage", "b"));
    expect(passageTexts().at(-1)).toEqual(["B.", "Tick 3.", "Last."]);
    expect(squiffyApi.get("ticks")).toBe(3);
});

test("[@after] in the master section runs after every passage in the story, after the section's own", async () => {
    // https://github.com/textadventures/squiffy/issues/523
    const script = `
[[]]:

[@after]:
Time passes.

[[start]]:
Look at the [a], or go [[on]].

[a]:
A.

[@after]:
In start.

[[on]]:
Look at the [b].

[b]:
B.
`;
    const { squiffyApi, element } = await initScript(script);
    const lastPassage = () => Array.from(element.querySelectorAll(".squiffy-output-passage")).at(-1)!
        .querySelectorAll(".squiffy-output-block > *");
    const texts = () => Array.from(lastPassage()).map(c => c.textContent!.trim());

    await squiffyApi.clickLink(findLink(element, "passage", "a"));
    expect(texts()).toEqual(["A.", "In start.", "Time passes."]);
    // Going to a section isn't a passage, so it doesn't run
    await squiffyApi.clickLink(findLink(element, "section", "on"));
    expect(element.textContent!.match(/Time passes\./g)).toHaveLength(1);
    await squiffyApi.clickLink(findLink(element, "passage", "b"));
    expect(texts()).toEqual(["B.", "Time passes."]);
});

test("A passage with @repeat can be clicked again, and doesn't count towards @1 or @last", async () => {
    // https://github.com/textadventures/squiffy/issues/104
    const script = `
[[start]]:
Talk to the [guard], or look at the [a] or the [b].

[guard]:
@repeat
@inc talks
Talk {{talks}}.

[a]:
You look at a.

[b]:
You look at b.

[@1]:
Turn one.

[@last]:
Last turn.
`;
    const { squiffyApi, element } = await initScript(script);
    const passageTexts = () => Array.from(element.querySelectorAll(".squiffy-output-passage"))
        .map(p => p.textContent!.trim());

    const guard = findLink(element, "passage", "guard");
    expect(await squiffyApi.clickLink(guard)).toBe(true);
    expect(await squiffyApi.clickLink(guard)).toBe(true);
    expect(guard.classList).not.toContain("disabled");
    expect(squiffyApi.get("talks")).toBe(2);
    // Neither click was a turn in the section, so @1 hasn't run
    expect(passageTexts()).toEqual(["Talk 1.", "Talk 2."]);

    await squiffyApi.clickLink(findLink(element, "passage", "a"));
    expect(passageTexts().at(-1)).toBe("You look at a.Turn one.");

    // @1 doesn't run again after another click on the guard
    await squiffyApi.clickLink(guard);
    expect(passageTexts().at(-1)).toBe("Talk 3.");

    // @last doesn't wait for the guard, and doesn't run again for it
    await squiffyApi.clickLink(findLink(element, "passage", "b"));
    expect(passageTexts().at(-1)).toBe("You look at b.Last turn.");
    await squiffyApi.clickLink(guard);
    expect(passageTexts().at(-1)).toBe("Talk 4.");
    expect(squiffyApi.get("turns")).toBe(6);
});

test("{{deactivate}} with no name stops a passage with @repeat, and going back undoes it", async () => {
    // https://github.com/textadventures/squiffy/issues/13
    const script = `
[[start]]:
Talk to the [guard]. Or [[leave]].

[guard]:
@repeat
@inc talks
{{#if talks < 2}}Move along.{{else}}The password is swordfish.{{deactivate}}{{/if}}

[[leave]]:
Bye.
`;
    const { squiffyApi, element } = await initScript(script);
    const guard = findLink(element, "passage", "guard");

    await squiffyApi.clickLink(guard);
    expect(guard.classList).not.toContain("disabled");
    await squiffyApi.clickLink(guard);
    expect(element.textContent).toContain("The password is swordfish.");
    expect(guard.classList).toContain("disabled");
    expect(await squiffyApi.clickLink(guard)).toBe(false);

    squiffyApi.goBack();
    expect(guard.classList).not.toContain("disabled");
    expect(guard.hasAttribute("data-deactivated-by")).toBe(false);
    expect(await squiffyApi.clickLink(guard)).toBe(true);
    expect(guard.classList).toContain("disabled");
});

describe("passage links in an {{#each}} (#448)", () => {
    const script = `
[[start]]:
@set inventory = ["lamp", "key", "rope"]
{{#each inventory}}
- [Examine the {{this}}](examine, item = "{{this}}")
{{/each}}

[examine]:
It's a {{item}}.
`;
    const disabled = (element: HTMLElement) =>
        [...element.querySelectorAll("a.link-passage")].map(l => l.classList.contains("disabled"));

    test("each item's link works on its own", async () => {
        const { squiffyApi, element } = await initScript(script, true);
        await squiffyApi.clickLink(findLink(element, "passage", "Examine the lamp"));
        expect(disabled(element)).toEqual([true, false, false]);
        expect(await squiffyApi.clickLink(findLink(element, "passage", "Examine the key"))).toBe(true);
        expect(element.textContent).toContain("It's a lamp.");
        expect(element.textContent).toContain("It's a key.");
        expect(disabled(element)).toEqual([true, true, false]);
    });

    test("going back enables only the link that was clicked", async () => {
        const { squiffyApi, element } = await initScript(script, true);
        await squiffyApi.clickLink(findLink(element, "passage", "Examine the lamp"));
        await squiffyApi.clickLink(findLink(element, "passage", "Examine the key"));
        squiffyApi.goBack();
        expect(disabled(element)).toEqual([true, false, false]);
        squiffyApi.goBack();
        expect(disabled(element)).toEqual([false, false, false]);
        expect(element.querySelector("[data-clicked]")).toBeNull();
    });

    test("updating the story keeps the clicked link disabled, and going back still works", async () => {
        const { squiffyApi, element } = await initScript(script, true);
        await squiffyApi.clickLink(findLink(element, "passage", "Examine the key"));
        const updated = await compile(script.replace("It's a", "It is a"), undefined, true);
        squiffyApi.update(updated.story);
        expect(disabled(element)).toEqual([false, true, false]);
        const changed = await compile(script.replace("- [Examine", "- [Look at"), undefined, true);
        squiffyApi.update(changed.story);
        expect(disabled(element)).toEqual([false, true, false]);
        squiffyApi.goBack();
        expect(disabled(element)).toEqual([false, false, false]);
    });

    test("a saved game remembers which link was clicked", async () => {
        const first = await initScript(script, true);
        await first.squiffyApi.clickLink(findLink(first.element, "passage", "Examine the rope"));
        first.element.innerHTML = "";
        const { squiffyApi, element } = await initScript(script, true);
        expect(disabled(element)).toEqual([false, false, true]);
        squiffyApi.goBack();
        expect(disabled(element)).toEqual([false, false, false]);
    });
});

test("{{deactivate}} disables links to other passages, and going back only enables the ones it disabled", async () => {
    // https://github.com/textadventures/squiffy/issues/13
    const script = `
[[start]]:
You can see [a], [b], [c] and [d].

[a]:
{{deactivate "b" "c"}}A rules out B and C.

[b]:
B.

[c]:
C.

[d]:
D.
`;
    const { squiffyApi, element } = await initScript(script);
    const link = (name: string) => findLink(element, "passage", name);

    // C is clicked first, so it's disabled already
    await squiffyApi.clickLink(link("c"));
    await squiffyApi.clickLink(link("a"));
    expect(["a", "b", "c", "d"].map(n => link(n).classList.contains("disabled"))).toEqual([true, true, true, false]);

    squiffyApi.goBack();
    // A was undone, so B is back, but C stays clicked
    expect(["a", "b", "c", "d"].map(n => link(n).classList.contains("disabled"))).toEqual([false, false, true, false]);
});

test("{{deactivate}} shows an error for a passage that isn't in the section, or with no name in a section", async () => {
    const script = `
[[start]]:
{{deactivate}}See [a].

[a]:
{{deactivate "nowhere"}}A.
`;
    const { squiffyApi, element } = await initScript(script);
    expect(element.textContent).toContain("{{deactivate}} with no passage name only works in a passage");
    await squiffyApi.clickLink(findLink(element, "passage", "a"));
    expect(element.textContent).toContain('there is no passage called "nowhere" in this section');
});

test("Going back to a section re-enables its inputs", async () => {
    // https://github.com/textadventures/squiffy/issues/123
    const script = `
[[start]]:
<input type="text" data-attribute="name">
<textarea data-attribute="bio"></textarea>
<select data-attribute="colour"><option>red</option><option>blue</option></select>
<div contenteditable="true" data-attribute="notes"></div>
<input type="text" data-attribute="fixed" disabled>
[[next]]

[[next]]:
Hello {{name}}.
`;
    const { squiffyApi, element } = await initScript(script);

    const input = element.querySelector("input[data-attribute='name']") as HTMLInputElement;
    const textarea = element.querySelector("textarea") as HTMLTextAreaElement;
    const select = element.querySelector("select") as HTMLSelectElement;
    const editable = element.querySelector("[contenteditable]") as HTMLElement;
    const authorDisabled = element.querySelector("input[data-attribute='fixed']") as HTMLInputElement;

    input.value = "Bob";
    await squiffyApi.clickLink(findLink(element, "section", "next"));

    expect(squiffyApi.get("name")).toBe("Bob");
    expect(input.disabled).toBe(true);
    expect(textarea.disabled).toBe(true);
    expect(select.disabled).toBe(true);
    expect(editable.getAttribute("contenteditable")).toBe("false");

    squiffyApi.goBack();

    expect(squiffyApi.get("name")).toBe(null);
    expect(input.disabled).toBe(false);
    expect(textarea.disabled).toBe(false);
    expect(select.disabled).toBe(false);
    expect(editable.getAttribute("contenteditable")).toBe("true");
    expect(element.querySelectorAll("[data-squiffy-disabled]").length).toBe(0);

    // An input the author disabled stays disabled
    expect(authorDisabled.disabled).toBe(true);

    // The edited value is picked up when moving on again
    input.value = "Alice";
    await squiffyApi.clickLink(findLink(element, "section", "next"));
    expect(squiffyApi.get("name")).toBe("Alice");
});

test("Going back is ignored while transitions are running", async () => {
    // https://github.com/textadventures/squiffy/issues/123
    let release: () => void = () => {};
    (window as any).transitionGate = new Promise<void>(resolve => { release = resolve; });

    // Note: the 4-space indent on the transition line is the squiffy JS syntax - don't trim it!
    const script = `
[[start]]:
@set x = 1
Start. [[slow]]

[[slow]]:
@set x = 2
    squiffy.ui.transition(() => window.transitionGate);
Slow section. [[after]]

[[after]]:
After.
`;
    const { squiffyApi, element } = await initScript(script);

    const clickPromise = squiffyApi.clickLink(findLink(element, "section", "slow"));
    await new Promise(resolve => setTimeout(resolve, 0));

    // Mid-transition: going back does nothing
    squiffyApi.goBack();
    expect(element.querySelector(".squiffy-output-section[data-section='slow']")).not.toBeNull();

    release();
    await clickPromise;
    expect(squiffyApi.get("_section")).toBe("slow");
    expect(squiffyApi.get("x")).toBe(2);

    // Once the transition is done, going back fully restores the previous section
    squiffyApi.goBack();
    expect(element.querySelector(".squiffy-output-section[data-section='slow']")).toBeNull();
    expect(squiffyApi.get("_section")).toBe("start");
    expect(squiffyApi.get("x")).toBe(1);
    expect(squiffyApi.get("_seen_sections")).toEqual(["start"]);
});

const visibleText = (element: HTMLElement) =>
    Array.from(element.querySelector("div")!.children)
        .filter(child => !child.classList.contains("squiffy-clear-stack"))
        .map(child => child.textContent)
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();

test("Going back through a cleared section reached via squiffy.story.go()", async () => {
    // https://github.com/textadventures/squiffy/issues/123
    // Note: the 4-space indent on the squiffy.story.go line is the squiffy JS syntax - don't trim it!
    const script = `
[[start]]:
@set x = 1
Start. [[jump]]

[[jump]]:
@set x = 2
    squiffy.story.go("cleared");
Never shown.

[[cleared]]:
@clear
@set x = 3
Cleared. [[next]]

[[next]]:
@clear
Next.
`;
    const { squiffyApi, element } = await initScript(script);

    await squiffyApi.clickLink(findLink(element, "section", "jump"));
    expect(visibleText(element)).toBe("Cleared. next");
    await squiffyApi.clickLink(findLink(element, "section", "next"));
    expect(visibleText(element)).toBe("Next.");

    squiffyApi.goBack();
    expect(visibleText(element)).toBe("Cleared. next");
    expect(squiffyApi.get("_section")).toBe("cleared");

    squiffyApi.goBack();
    expect(visibleText(element)).toBe("Start. jump");
    expect(squiffyApi.get("_section")).toBe("start");
    expect(squiffyApi.get("x")).toBe(1);
    expect(squiffyApi.get("_seen_sections")).toEqual(["start"]);
    expect(findLink(element, "section", "jump", true)).toBeDefined();
});

test("Going back through screens cleared by the master section and a passage", async () => {
    // https://github.com/textadventures/squiffy/issues/123
    const script = `
[[start]]:
Start. [[two]]

[[]]:
@clear

[[two]]:
Two. [a] [[three]]

[a]:
@clear
Passage a.

[[three]]:
Three.
`;
    const { squiffyApi, element } = await initScript(script);

    await squiffyApi.clickLink(findLink(element, "section", "two"));
    expect(visibleText(element)).toBe("Two. a three");
    await squiffyApi.clickLink(findLink(element, "passage", "a"));
    expect(visibleText(element)).toBe("Passage a.");

    squiffyApi.goBack();
    expect(visibleText(element)).toBe("Two. a three");
    expect(findLink(element, "passage", "a", true)).toBeDefined();

    squiffyApi.goBack();
    expect(visibleText(element)).toBe("Start. two");
    expect(squiffyApi.get("_seen_sections")).toEqual(["start"]);

    await squiffyApi.clickLink(findLink(element, "section", "two"));
    expect(visibleText(element)).toBe("Two. a three");
});

test("Clearing the screen scrolls up to the top of the output", async () => {
    // https://github.com/textadventures/squiffy/issues/54
    const script = `
[[start]]:
Start. [[two]]

[[two]]:
Two. [[three]]

[[three]]:
@clear
Three.
`;
    const { squiffyApi, element } = await initScript(script);

    // The reader has scrolled down to 500px, and the output starts 20px from the top of the page
    Object.defineProperty(document.documentElement, "scrollTop", { configurable: true, get: () => 500 });
    (element.firstElementChild as HTMLElement).getBoundingClientRect = () => ({ top: -480 }) as DOMRect;
    const scrollTo = vi.fn();
    window.scrollTo = scrollTo;

    // No clear, so no scrolling up
    await squiffyApi.clickLink(findLink(element, "section", "two"));
    expect(scrollTo).not.toHaveBeenCalled();

    await squiffyApi.clickLink(findLink(element, "section", "three"));
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(scrollTo).toHaveBeenCalledWith({ top: 20, behavior: "smooth" });
});

describe("{{clear}}", () => {
    // https://github.com/textadventures/squiffy/issues/524
    test("clears the screen only when its {{#if}} says so", async () => {
        const script = `
[[start]]:
On the train. [[get off]](platform), [[change]]

[[change]]:
At the other platform. [[back]](platform)

[[platform]]:
{{#if previous_section != "change"}}{{clear}}{{/if}}
On the platform.
`;
        const { squiffyApi, element } = await initScript(script);
        await squiffyApi.clickLink(findLink(element, "section", "get off"));
        expect(visibleText(element)).toBe("On the platform.");

        squiffyApi.goBack();
        expect(visibleText(element)).toBe("On the train. get off, change");
        expect(squiffyApi.get("_section")).toBe("start");

        await squiffyApi.clickLink(findLink(element, "section", "change", true));
        await squiffyApi.clickLink(findLink(element, "section", "back", true));
        expect(visibleText(element)).toBe("On the train. get off, change At the other platform. back On the platform.");
    });

    test("takes away the text before it, in the section and in the master section", async () => {
        const script = `
[[]]:
Master text.

[[start]]:
Start. [[next]]

[[next]]:
Gone. {{clear}}Kept, *still* in a paragraph.

And more. [[last]]

[[last]]:
Last.
`;
        const { squiffyApi, element } = await initScript(script);
        await squiffyApi.clickLink(findLink(element, "section", "next"));
        expect(visibleText(element)).toBe("Kept, still in a paragraph. And more. last");
        const sections = element.querySelectorAll(".squiffy-output-section");
        expect(sections[sections.length - 1].querySelector("p")!.innerHTML).toBe("Kept, <em>still</em> in a paragraph.");

        // It's a section like any other
        await squiffyApi.clickLink(findLink(element, "section", "last"));
        expect(visibleText(element)).toBe("Kept, still in a paragraph. And more. last Master text.Last.");

        squiffyApi.goBack();
        expect(visibleText(element)).toBe("Kept, still in a paragraph. And more. last");
        squiffyApi.goBack();
        expect(visibleText(element)).toBe("Master text.Start. next");
        expect(findLink(element, "section", "next", true)).toBeDefined();
        expect(squiffyApi.get("_section")).toBe("start");
    });

    test("in a passage, clears the screen, and going back brings it back", async () => {
        const script = `
[[start]]:
@set count = 0
Start. [look], [[on]]

[look]:
@inc count
{{#if count > 0}}{{clear}}{{/if}}You look.

[[on]]:
On.
`;
        const { squiffyApi, element } = await initScript(script);
        await squiffyApi.clickLink(findLink(element, "passage", "look"));
        expect(visibleText(element)).toBe("You look.");
        expect(squiffyApi.get("count")).toBe(1);

        squiffyApi.goBack();
        expect(visibleText(element)).toBe("Start. look, on");
        expect(squiffyApi.get("count")).toBe(0);
        expect(findLink(element, "passage", "look", true)).toBeDefined();
    });

    test("shows only what comes after it when the text is edited in the editor", async () => {
        const script = `
[[start]]:
Start. [[next]]

[[next]]:
Before. {{clear}}After.
`;
        const { squiffyApi, element } = await initScript(script);
        await squiffyApi.clickLink(findLink(element, "section", "next"));
        expect(visibleText(element)).toBe("After.");
        squiffyApi.update((await compile(script.replace("After.", "Edited."))).story);
        expect(visibleText(element)).toBe("Edited.");
    });

    test("with no {{#if}} is the same as @clear", async () => {
        const { squiffyApi, element } = await initScript(`
[[start]]:
Start. [[next]]

[[next]]:
{{clear}}
Next.
`);
        await squiffyApi.clickLink(findLink(element, "section", "next"));
        expect(visibleText(element)).toBe("Next.");
        expect(element.querySelector(".squiffy-clear-stack")!.textContent).toContain("Start.");
    });
});

test("Run JavaScript functions", async () => {
    const script = `
    document.getElementById('test').innerText = 'Initial JavaScript';
@set some_string = some_value
@set some_number = 5

+++Continue...
    document.getElementById('test').innerText = "Value: " + get("some_number");
+++Continue...
    document.getElementById('test').innerText = "Value: " + get("some_string");
    set("some_number", 10);
+++Continue...
    document.getElementById('test').innerText = "Value: " + get("some_number");
+++Continue...
@inc some_number
+++Continue...
    document.getElementById('test').innerText = "Value: " + get("some_number");
+++Continue...
    squiffy.story.go("other section");
[[other section]]:
    document.getElementById('test').innerText = "In other section";
`;

    const clickContinue = async () => {
        const continueLink = findLink(element, "section", "Continue...", true);
        expect(continueLink).not.toBeNull();
        expect(continueLink).not.toBeUndefined();
        const handled = await squiffyApi.clickLink(continueLink);
        expect(handled).toBe(true);
    };

    const { squiffyApi, element } = await initScript(script);

    expect(getTestOutput()).toBe("Initial JavaScript");
    await clickContinue();
    
    expect(getTestOutput()).toBe("Value: 5");
    await clickContinue();

    expect(getTestOutput()).toBe("Value: some_value");
    await clickContinue();

    expect(getTestOutput()).toBe("Value: 10");

    await clickContinue();
    await clickContinue();
    expect(getTestOutput()).toBe("Value: 11");

    await clickContinue();
    expect(getTestOutput()).toBe("In other section");
});

function safeQuerySelector(name: string) {
    return name.replace(/'/g, "\\'");
}

function getSectionContent(element: HTMLElement, section: string) {
    return element.querySelector(`[data-source='[[${safeQuerySelector(section)}]]']`)?.textContent || null;
}

function getPassageContent(element: HTMLElement, section: string, passage: string) {
    return element.querySelector(`[data-source='[[${safeQuerySelector(section)}]][${safeQuerySelector(passage)}]']`)?.textContent || null;
}

test("Update default section output", async () => {
    const { squiffyApi, element } = await initScript("Hello world");
    let defaultOutput = getSectionContent(element, "_default");
    expect(defaultOutput).toBe("Hello world");
    expect(element.innerHTML).toMatchSnapshot();

    const updated = await compile("Updated content");
    squiffyApi.update(updated.story);
    defaultOutput = getSectionContent(element, "_default");
    expect(defaultOutput).toBe("Updated content");
    expect(element.innerHTML).toMatchSnapshot();
});

test.each(["a", "a'1"])('Update passage output - passage name "%s"', async (name) => {
    const { squiffyApi, element } = await initScript(`Click this: [${name}]

[${name}]:
Passage a content`);
    
    const link = findLink(element, "passage", name);
    const handled = await squiffyApi.clickLink(link);
    expect(handled).toBe(true);

    let defaultOutput = getSectionContent(element, "_default");
    expect(defaultOutput).toBe(`Click this: ${name}`);
    let passageOutput = getPassageContent(element, "_default", name);
    expect(passageOutput).toBe("Passage a content");
    expect(element.innerHTML).toMatchSnapshot();

    const updated = await compile(`Click this: [${name}]

[${name}]:
Updated passage content`);

    squiffyApi.update(updated.story);

    defaultOutput = getSectionContent(element, "_default");
    expect(defaultOutput).toBe(`Click this: ${name}`);

    passageOutput = getPassageContent(element, "_default", name);
    expect(passageOutput).toBe("Updated passage content");
    expect(element.innerHTML).toMatchSnapshot();
});

test("Delete section", async () => {
    const { squiffyApi, element } = await initScript(`Click this: [[a]]

[[a]]:
New section`);
    
    const link = findLink(element, "section", "a");
    const handled = await squiffyApi.clickLink(link);
    expect(handled).toBe(true);

    let defaultOutput = getSectionContent(element, "_default");
    expect(defaultOutput).toBe("Click this: a");
    let sectionOutput = getSectionContent(element, "a");
    expect(sectionOutput).toBe("New section");
    expect(element.innerHTML).toMatchSnapshot();

    const updated = await compile("Click this: [[a]]");

    squiffyApi.update(updated.story);

    defaultOutput = getSectionContent(element, "_default");
    expect(defaultOutput).toBe("Click this: a");
    sectionOutput = getSectionContent(element, "a");
    expect(sectionOutput).toBeNull();

    expect(element.innerHTML).toMatchSnapshot();
});

test("An update says when a section the player has left has new links (#720)", async () => {
    const script = `Go to the [[hall]] or [look].
{{#if looked}}[[the attic]]{{/if}}

[look]:
@set looked
A room.

[[hall]]:
A hall. [[back]]

[[back]]:
Back.

[[the attic]]:
Dusty.`;
    const { squiffyApi, element } = await initScript(script);
    await squiffyApi.clickLink(findLink(element, "passage", "look"));
    await squiffyApi.clickLink(findLink(element, "section", "hall"));
    const update = async (text: string) => squiffyApi.update((await compile(text)).story).linksNeedRestart;

    // Text in a section the player has left is shown as it is now, so needs no restart, even
    // though its {{#if}} now shows a link it didn't when it was shown
    expect(await update(script.replace("Go to the", "Head to the"))).toBe(false);
    // Nor does a link in the section being shown, which can be clicked
    expect(await update(script.replace("A hall. [[back]]", "A hall. [[back]] [[cellar]]\n\n[[cellar]]:\nDark."))).toBe(false);
    // A link added in a section the player has left can't be followed without starting again
    expect(await update(script.replace("or [look].", "or [look] or [[garden]].\n\n[[garden]]:\nGreen."))).toBe(true);
    // Or one changed, such as where it goes
    expect(await update(script.replace("Go to the [[hall]]", "Go to the [[hall]] [[the cellar]]\n\n[[the cellar]]:\nDark."))).toBe(true);
    // Until the change is undone
    expect(await update(script)).toBe(false);
});

test("Delete passage", async () => {
    const { squiffyApi, element } = await initScript(`Click this: [a]

[a]:
New passage`);
    
    const link = findLink(element, "passage", "a");
    const handled = await squiffyApi.clickLink(link);
    expect(handled).toBe(true);

    let defaultOutput = getSectionContent(element, "_default");
    expect(defaultOutput).toBe("Click this: a");
    let passageOutput = getPassageContent(element, "_default", "a");
    expect(passageOutput).toBe("New passage");
    expect(element.innerHTML).toMatchSnapshot();

    const updated = await compile("Click this: [a]");

    squiffyApi.update(updated.story);

    defaultOutput = getSectionContent(element, "_default");
    expect(defaultOutput).toBe("Click this: a");
    passageOutput = getPassageContent(element, "_default", "a");
    expect(passageOutput).toBeNull();

    expect(element.innerHTML).toMatchSnapshot();
});

test("Clicked passage links remain disabled after an update", async () => {
    const { squiffyApi, element } = await initScript(`Click one of these: [a] [b]

[a]:
Output for passage A.

[b]:
Output for passage B.`);

    // click linkA
    
    let linkA = findLink(element, "passage", "a");
    expect(linkA.classList).not.toContain("disabled");
    expect(await squiffyApi.clickLink(linkA)).toBe(true);

    const updated = await compile(`Click one of these (updated): [a] [b]

[a]:
Output for passage A.

[b]:
Output for passage B.`);

    squiffyApi.update(updated.story);

    // linkA should still be disabled

    linkA = findLink(element, "passage", "a");
    expect(linkA.classList).toContain("disabled");
    expect(await squiffyApi.clickLink(linkA)).toBe(false);

    // linkB should still be enabled

    const linkB = findLink(element, "passage", "b");
    expect(linkB.classList).not.toContain("disabled");
    expect(await squiffyApi.clickLink(linkB)).toBe(true);
});

test("Deleting the current section activates the previous section", async () => {
    const { squiffyApi, element } = await initScript(`Choose a section: [[a]] [[b]], or passage [start1].
    
[start1]:
Output for passage start1.

[[a]]:
Output for section A.

[[b]]:
Output for section B.`);

    // click linkA

    const linkA = findLink(element, "section", "a");
    let linkB = findLink(element, "section", "b");
    expect(linkA.classList).not.toContain("disabled");
    expect(await squiffyApi.clickLink(linkA)).toBe(true);

    // can't click start1 passage as we're in section [[a]] now
    let linkStart1 = findLink(element, "passage", "start1");
    expect(await squiffyApi.clickLink(linkStart1)).toBe(false);

    // can't click linkB as we're in section [[a]] now
    expect(await squiffyApi.clickLink(linkB)).toBe(false);

    // now we delete section [[a]]

    const updated = await compile(`Choose a section: [[a]] [[b]], or passage [start1].
    
[start1]:
Output for passage start1.

[[b]]:
Output for section B. Here's a passage: [b1].

[b1]:
Passage in section B.`);

    squiffyApi.update(updated.story);

    // We're in the first section, so the start1 passage should be clickable now
    linkStart1 = findLink(element, "passage", "start1");
    expect(await squiffyApi.clickLink(linkStart1)).toBe(true);

    // We're in the first section, so linkB should be clickable now
    linkB = findLink(element, "section", "b");
    expect(await squiffyApi.clickLink(linkB)).toBe(true);

    // and the passage [b1] within it should be clickable
    const linkB1 = findLink(element, "passage", "b1");
    expect(await squiffyApi.clickLink(linkB1)).toBe(true);
});

test("Print an array element by index", async () => {
    const script = `
[[section1]]:
    squiffy.set("fruits", ["apple", "banana", "cherry"]);

The second fruit is {{fruits.[1]}}.
`;

    const { element } = await initScript(script);

    const output = getSectionContent(element, "section1");
    expect(output).toBe("The second fruit is banana.");
});

test("Embed text from a section", async () => {
    const script = `
[[section1]]:
Here is some text from the next section: {{embed "section2"}}

[[section2]]:
Text from next section.
`;

    const { element } = await initScript(script);

    const output = getSectionContent(element, "section1");
    expect(output).toBe("Here is some text from the next section: Text from next section.");
});

test("Embed text from a passage", async () => {
    const script = `
[[section1]]:
Here is some text from a passage: {{embed "passage"}}

[passage]:
Text from a passage.
`;

    const { element } = await initScript(script);

    const output = getSectionContent(element, "section1");
    expect(output).toBe("Here is some text from a passage: Text from a passage.");
});

describe("Where an embed finds a passage", () => {
    const start = async (script: string) => {
        const { element, squiffyApi } = await initScript(script);
        return { output: getSectionContent(element, "start"), squiffyApi };
    };

    test("Embedded text embeds passages of its own section, by name or from a parameter", async () => {
        const { output } = await start(`
[[start]]:
{{embed "items" item="key"}}, {{embed "items" item="lamp"}}

[[items]]:
{{embed item}}

[key]:
a key {{embed "note"}}

[lamp]:
a lamp

[note]:
(rusty)
`);
        expect(output).toBe("a key (rusty), a lamp");
    });

    test("Its own section's passages come before the player's section's, which come before sections", async () => {
        const { output } = await start(`
[[start]]:
{{embed "box"}} {{embed "a"}}

[a]:
start a

[b]:
start b

[[box]]:
{{embed "a"}}, {{embed "b"}}, {{embed "c"}}.

[a]:
box a

[[b]]:
section b

[[c]]:
section c
`);
        expect(output).toBe("box a, start b, section c. start a");
    });

    test("Wrapped text finds passages where it's written", async () => {
        const { output } = await start(`
[[start]]:
{{#embed "box"}}{{embed "a"}}{{/embed}}

[a]:
start a

[[box]]:
({{content}} {{embed "a"}})

[a]:
box a
`);
        expect(output).toBe("(start a box a)");
    });

    test("The master section's passages can be embedded anywhere, but come last", async () => {
        const { output, squiffyApi } = await start(`
[[]]:

[bar]:
{{label}}: {{value}}

[status]:
{{embed "bar" label="HP" value=7}} {{embed "status"}}

[[start]]:
{{embed "bar" label="Gold" value=5}}

[[status]]:
Well.
`);
        expect(output).toBe("Gold: 5");
        expect(squiffyApi.renderPassage("status")).toBe("<p>HP: 7 Well.</p>");
    });

    test("A master section passage doesn't embed itself", async () => {
        const script = (passages: string) => `
[[]]:

[hint]:
Hint: {{embed "hint"}}{{embed "other"}}

[other]:
{{embed "hint"}}

[[start]]:
Hello.
${passages}`;
        const without = await start(script(""));
        expect(without.squiffyApi.renderPassage("hint")).toBe("<p>Hint: </p>");
        const withHint = await start(script("\n[hint]:\nLook up.\n"));
        expect(withHint.squiffyApi.renderPassage("hint")).toBe("<p>Hint: Look up.Look up.</p>");
    });

    test("A panel can list items that are passages in another section", async () => {
        const { squiffyApi } = await start(`
[[]]:

[inventory]:
{{#each (array "iron key" "red candles")}}{{embed "items" item=this}}; {{/each}}

[[start]]:
Hello.

[[items]]:
{{embed item}}

[iron key]:
{{#if (seen "basement")}}basement key{{else}}iron key{{/if}}

[red candles]:
red candles
`);
        expect(squiffyApi.renderPassage("inventory")).toBe("<p>iron key; red candles; </p>");
    });
});

describe("Embed with parameters and wrapped text (#450)", () => {
    test("Parameters are shown in the embedded text", async () => {
        const script = `
[[section1]]:
{{embed "say" who="Ann" mood="happy"}}

[[say]]:
{{who}} looks {{mood}}.
`;
        const { element } = await initScript(script);
        expect(getSectionContent(element, "section1")).toBe("Ann looks happy.");
    });

    test("A parameter's value can be an attribute", async () => {
        const script = `
[[section1]]:
@set name = Bob
{{embed "say" who=name}}

[[say]]:
Hello, {{who}}.
`;
        const { element } = await initScript(script);
        expect(getSectionContent(element, "section1")).toBe("Hello, Bob.");
    });

    test("A parameter's value can be an expression", async () => {
        const script = `
[[section1]]:
@set gold = 10
{{embed "say" left=gold - 3 items=["a", "b"]}}

[[say]]:
{{left}} gold, {{join items " and "}}.
`;
        const { element } = await initScript(script, true);
        expect(getSectionContent(element, "section1")).toBe("7 gold, a and b.");
    });

    test("A parameter hides an attribute with the same name, without changing it", async () => {
        const script = `
[[section1]]:
@set who = Bob
{{embed "say" who="Ann"}} Then {{who}}.

[[say]]:
{{who}}, and {{get "who"}}.
`;
        const { element, squiffyApi } = await initScript(script);
        expect(getSectionContent(element, "section1")).toBe("Ann, and Ann. Then Bob.");
        expect(squiffyApi.get("who")).toBe("Bob");
    });

    test("Setting a parameter changes it for the rest of the embed only", async () => {
        const script = `
[[section1]]:
@set who = Bob
{{embed "say" who="Ann"}} Then {{who}}, {{mood}}.

[[say]]:
{{set "who" "Cat"}}{{set "mood" "happy"}}{{who}}.
`;
        const { element, squiffyApi } = await initScript(script);
        expect(getSectionContent(element, "section1")).toBe("Cat. Then Bob, happy.");
        expect(squiffyApi.get("who")).toBe("Bob");
        expect(squiffyApi.get("mood")).toBe("happy");
    });

    test("A parameter works in a condition", async () => {
        const script = `
[[section1]]:
{{embed "say" who="Ann"}} {{embed "say" who="Bob"}}

[[say]]:
{{#if who = "Ann"}}Hi Ann.{{else}}Who are you?{{/if}}
`;
        const { element } = await initScript(script, true);
        expect(getSectionContent(element, "section1")).toBe("Hi Ann. Who are you?");
    });

    test("An embed inside an embed doesn't see the outer one's parameters", async () => {
        const script = `
[[section1]]:
@set who = Bob
{{embed "outer" who="Ann"}}

[[outer]]:
{{who}} / {{embed "inner"}}

[[inner]]:
{{who}}
`;
        const { element } = await initScript(script);
        expect(getSectionContent(element, "section1")).toBe("Ann / Bob");
    });

    test("Wrapped text is shown by {{content}}, with the caller's attributes", async () => {
        const script = `
[[section1]]:
@set name = Bob
{{#embed "say" who="Ann" name="not this"}}Hello, {{name}}!{{/embed}}

[[say]]:
{{who}}: "{{content}}"
`;
        const { element } = await initScript(script);
        expect(getSectionContent(element, "section1")).toBe("Ann: \"Hello, Bob!\"");
    });

    test("Wrapped text can use the caller's parameters and loop items", async () => {
        const script = `
[[section1]]:
{{embed "outer" who="Ann"}}

[[outer]]:
{{#each (array "x" "y")}}{{#embed "box"}}{{who}}-{{this}}{{/embed}}{{/each}}

[[box]]:
({{content}})
`;
        const { element } = await initScript(script);
        expect(getSectionContent(element, "section1")).toBe("(Ann-x)(Ann-y)");
    });

    test("Setting an attribute in wrapped text sets the caller's", async () => {
        const script = `
[[section1]]:
{{embed "outer" n=1}}

[[outer]]:
{{#embed "box" n=10}}{{set "n" 2}}{{/embed}}{{n}}

[[box]]:
{{content}}{{n}}
`;
        const { element } = await initScript(script);
        expect(getSectionContent(element, "section1")).toBe("102");
    });

    test("{{content}} with nothing wrapped shows a content attribute, if there is one", async () => {
        const script = `
[[section1]]:
@set content = stuff
{{embed "box"}} {{content}}

[[box]]:
({{content}})
`;
        const { element } = await initScript(script);
        expect(getSectionContent(element, "section1")).toBe("(stuff) stuff");
    });
});

test("Update section with embedded text", async () => {
    const script = `
[[section1]]:
Here is some text from the next section: {{embed "section2"}}

[[section2]]:
Text from next section.
`;

    const { squiffyApi, element } = await initScript(script);

    let output = getSectionContent(element, "section1");
    expect(output).toBe("Here is some text from the next section: Text from next section.");

    const script2 = `
[[section1]]:
Here is an updated script with text from the next section: {{embed "section2"}}

[[section2]]:
Updated text from next section.
`;

    const updated = await compile(script2);
    squiffyApi.update(updated.story);
    output = getSectionContent(element, "section1");

    // section1 changed, so it is re-rendered using the new section2 text.
    // NOTE: If only section2 changed, the embedded text would not currently get updated. We would need to
    // track where the embedded text has been written.
    expect(output).toBe("Here is an updated script with text from the next section: Updated text from next section.");
});

test("Update passage with embedded text", async () => {
    const script = `
[[section1]]:
Here is some text from a passage: {{embed "passage"}}

[passage]:
Text from a passage.
`;

    const { squiffyApi, element } = await initScript(script);

    let output = getSectionContent(element, "section1");
    expect(output).toBe("Here is some text from a passage: Text from a passage.");

    const script2 = `
[[section1]]:
Here is an updated script with text from a passage: {{embed "passage"}}

[passage]:
Updated text from a passage.
`;

    const updated = await compile(script2);
    squiffyApi.update(updated.story);
    output = getSectionContent(element, "section1");

    // section1 changed, so it is re-rendered using the new passage text.
    // NOTE: If only the passage changed, the embedded text would not currently get updated. We would need to
    // track where the embedded text has been written.
    expect(output).toBe("Here is an updated script with text from a passage: Updated text from a passage.");
});

test("Update section to embed a newly added passage", async () => {
    const script = `
[[section1]]:
Here is some text from a passage: {{embed "passage"}}
`;

    const { squiffyApi, element } = await initScript(script);

    let output = getSectionContent(element, "section1");
    expect(output).toBe("Here is some text from a passage: ");

    const script2 = `
[[section1]]:
Here is updated text from a passage: {{embed "passage"}}

[passage]:
Text from a passage.
`;

    const updated = await compile(script2);
    squiffyApi.update(updated.story);
    output = getSectionContent(element, "section1");

    expect(output).toBe("Here is updated text from a passage: Text from a passage.");
});

test("Update passage to embed a newly added passage", async () => {
    const script = `
[[section1]]:
Click [a passage].

[a passage]:
Embedded: {{embed "other"}}
`;

    const { squiffyApi, element } = await initScript(script);

    await squiffyApi.clickLink(findLink(element, "passage", "a passage"));
    let output = getPassageContent(element, "section1", "a passage");
    expect(output).toBe("Embedded: ");

    const script2 = `
[[section1]]:
Click [a passage].

[a passage]:
Updated embedded: {{embed "other"}}

[other]:
Other passage text.
`;

    const updated = await compile(script2);
    squiffyApi.update(updated.story);
    output = getPassageContent(element, "section1", "a passage");

    expect(output).toBe("Updated embedded: Other passage text.");
});

test("Update section to embed a newly added section", async () => {
    const script = `
[[section1]]:
Here is some text from the next section: {{embed "section2"}}
`;

    const { squiffyApi, element } = await initScript(script);

    let output = getSectionContent(element, "section1");
    expect(output).toBe("Here is some text from the next section: ");

    const script2 = `
[[section1]]:
Here is updated text from the next section: {{embed "section2"}}

[[section2]]:
Text from next section.
`;

    const updated = await compile(script2);
    squiffyApi.update(updated.story);
    output = getSectionContent(element, "section1");

    expect(output).toBe("Here is updated text from the next section: Text from next section.");
});

test("random chooses from an array, or from the items given (#720)", async () => {
    const { element, squiffyApi } = await initScript(`From an array: {{random (array "x") set="first"}}.
From the items: {{random "a" "b" "c" set="second"}}.
One item: {{random "only"}}.`);
    expect(element.textContent).not.toContain("Template error");
    expect(element.textContent).toContain("From an array: x.");
    expect(["a", "b", "c"]).toContain(squiffyApi.get("second"));
    expect(element.textContent).toContain(`From the items: ${squiffyApi.get("second")}.`);
    expect(element.textContent).toContain("One item: only.");
    expect(squiffyApi.get("first")).toBe("x");
});

test("random with an array and items, or an empty array (#720)", async () => {
    const mixed = await initScript("{{random (array \"a\") \"a\" set=\"choice\"}}. Empty: ({{random (array)}}).");
    expect(mixed.squiffyApi.get("choice")).toBe("a");
    expect(mixed.element.textContent).toContain("a. Empty: ().");
});

test("random with no items says what it needs (#720)", async () => {
    const { element } = await initScript("{{random}}");
    expect(element.textContent).toContain("random needs some items to choose from");
});

test("random with words without quotes says to quote them (#720)", async () => {
    const { element } = await initScript("{{random sunny cloudy}}");
    expect(element.textContent).toContain("put them in quotes");
});

test("Section link to a random section", async () => {
    const script = `
[[start]]:
{{section (random (array "a" "b" "c"))}}

[[a]]:
A

[[b]]:
B

[[c]]:
C
`;

    const { element } = await initScript(script);

    expect(element.textContent).not.toContain("Template error");
    const link = element.querySelector("a.squiffy-link.link-section");
    expect(link).not.toBeNull();
    const section = link!.getAttribute("data-section");
    expect(["a", "b", "c"]).toContain(section);
    expect(link!.textContent).toBe(section);
});

test("Section link to a random section with link text", async () => {
    const script = `
[[start]]:
{{section (random (array "a" "b")) text="Go through the door"}}

[[a]]:
A

[[b]]:
B
`;

    const { element } = await initScript(script);

    expect(element.textContent).not.toContain("Template error");
    const link = findLink(element, "section", "Go through the door");
    expect(link).toBeDefined();
    expect(["a", "b"]).toContain(link.getAttribute("data-section"));
});

test("Clear entire script, then update", async () => {
    const script = "Original content";

    const { squiffyApi, element } = await initScript(script);

    let output = getSectionContent(element, "_default");
    expect(output).toBe("Original content");

    const script2 = "";
    const update2 = await compile(script2);
    squiffyApi.update(update2.story);
    output = getSectionContent(element, "_default");
    expect(output).toBeNull();

    const script3 = "New content";
    const update3 = await compile(script3);
    squiffyApi.update(update3.story);
    output = getSectionContent(element, "_default");
    expect(output).toBe("New content");
});

test("Changing the start section", async () => {
    const script = "Original content in default section";

    const { squiffyApi, element } = await initScript(script);

    let output = getSectionContent(element, "_default");
    expect(output).toBe("Original content in default section");

    const script2 = `[[new]]:
This is the new start section`;
    const update2 = await compile(script2);
    squiffyApi.update(update2.story);
    output = getSectionContent(element, "new");
    expect(output).toBe("This is the new start section");
});

test("Update @set directive in section re-renders text", async () => {
    const script = `@set score = 75

Your score is {{score}}.`;

    const { squiffyApi, element } = await initScript(script);

    let output = getSectionContent(element, "_default");
    expect(output).toBe("Your score is 75.");

    const script2 = `@set score = 100

Your score is {{score}}.`;
    const update2 = await compile(script2);
    squiffyApi.update(update2.story);

    output = getSectionContent(element, "_default");
    expect(output).toBe("Your score is 100.");
});

test("Update @set directive in passage re-renders text", async () => {
    const script = `Click [here]

[here]:
@set score = 75
Your score is {{score}}.`;

    const { squiffyApi, element } = await initScript(script);

    const link = findLink(element, "passage", "here");
    await squiffyApi.clickLink(link);

    let output = getPassageContent(element, "_default", "here");
    expect(output).toBe("Your score is 75.");

    const script2 = `Click [here]

[here]:
@set score = 100
Your score is {{score}}.`;
    const update2 = await compile(script2);
    squiffyApi.update(update2.story);

    output = getPassageContent(element, "_default", "here");
    expect(output).toBe("Your score is 100.");
});

test("Adding @set directive updates text", async () => {
    const script = "Your score is {{score}}.";

    const { squiffyApi, element } = await initScript(script);

    let output = getSectionContent(element, "_default");
    expect(output).toBe("Your score is .");

    const script2 = `@set score = 50

Your score is {{score}}.`;
    const update2 = await compile(script2);
    squiffyApi.update(update2.story);

    output = getSectionContent(element, "_default");
    expect(output).toBe("Your score is 50.");
});

test("Removing @set directive updates text", async () => {
    const script = `@set score = 75

Your score is {{score}}.`;

    const { squiffyApi, element } = await initScript(script);

    let output = getSectionContent(element, "_default");
    expect(output).toBe("Your score is 75.");

    // Note: Removing the @set doesn't unset the variable, but the text should still re-render
    // with whatever the current state is (still 75 in this case since we didn't unset it)
    const script2 = "Your score is {{score}}.";
    const update2 = await compile(script2);
    squiffyApi.update(update2.story);

    output = getSectionContent(element, "_default");
    expect(output).toBe("Your score is 75.");
});

test("Update multiple @set directives", async () => {
    const script = `@set name = Alice
@set score = 100

Hello {{name}}, your score is {{score}}.`;

    const { squiffyApi, element } = await initScript(script);

    let output = getSectionContent(element, "_default");
    expect(output).toBe("Hello Alice, your score is 100.");

    const script2 = `@set name = Bob
@set score = 200

Hello {{name}}, your score is {{score}}.`;
    const update2 = await compile(script2);
    squiffyApi.update(update2.story);

    output = getSectionContent(element, "_default");
    expect(output).toBe("Hello Bob, your score is 200.");
});

test("Update boolean @set directive from true to false", async () => {
    const script = `@set has_key = true

{{#if has_key}}
You have the key.
{{else}}
You don't have the key.
{{/if}}`;

    const { squiffyApi, element } = await initScript(script);

    let output = getSectionContent(element, "_default");
    expect(output).toBe("You have the key.");

    const script2 = `@set has_key = false

{{#if has_key}}
You have the key.
{{else}}
You don't have the key.
{{/if}}`;
    const update2 = await compile(script2);
    squiffyApi.update(update2.story);

    output = getSectionContent(element, "_default");
    expect(output).toBe("You don't have the key.");
});

test("Update boolean @set directive from false to true", async () => {
    const script = `@set has_key = false

{{#if has_key}}
You have the key.
{{else}}
You don't have the key.
{{/if}}`;

    const { squiffyApi, element } = await initScript(script);

    let output = getSectionContent(element, "_default");
    expect(output).toBe("You don't have the key.");

    const script2 = `@set has_key = true

{{#if has_key}}
You have the key.
{{else}}
You don't have the key.
{{/if}}`;
    const update2 = await compile(script2);
    squiffyApi.update(update2.story);

    output = getSectionContent(element, "_default");
    expect(output).toBe("You have the key.");
});

test("Boolean values work correctly with logic helpers", async () => {
    const script = `@set has_key = true
@set door_locked = true

{{#if (and has_key door_locked)}}
You unlock the door.
{{else}}
Cannot unlock.
{{/if}}`;

    const { squiffyApi, element } = await initScript(script);

    let output = getSectionContent(element, "_default");
    expect(output).toBe("You unlock the door.");

    // Change has_key to false
    const script2 = `@set has_key = false
@set door_locked = true

{{#if (and has_key door_locked)}}
You unlock the door.
{{else}}
Cannot unlock.
{{/if}}`;
    const update2 = await compile(script2);
    squiffyApi.update(update2.story);

    output = getSectionContent(element, "_default");
    expect(output).toBe("Cannot unlock.");
});

test("Going back handling @clear and attribute changes", async () => {
    const script = `
Choose: [a], [b]

[a]:
@set test = 123
You chose a. Now [[continue]]

[b]:
@set test = 456
You chose b. Now [[continue]]

[[continue]]:
@set test = 789
Now choose: [c], [d]

[c]:
@clear
@set test = 321
You chose c. Now [[finish]]

[d]:
You chose d. Now [[finish]]

[[finish]]:
Done.
`;

    const { squiffyApi, element } = await initScript(script);

    const linkA = findLink(element, "passage", "a");

    // Click link to "a"
    await squiffyApi.clickLink(linkA);

    // "a" should be marked as seen
    expect(squiffyApi.get("_seen_sections") as []).toContain("a");
    expect(squiffyApi.get("test")).toBe(123);

    // Go back
    squiffyApi.goBack();

    // "a" should not be marked as seen
    expect(squiffyApi.get("_seen_sections") as []).not.toContain("a");
    expect(squiffyApi.get("test")).toBe(null);

    // Click link to "b", then click link to "continue"
    let linkB = findLink(element, "passage", "b");
    await squiffyApi.clickLink(linkB);
    expect(squiffyApi.get("test")).toBe(456);
    let continueLink = findLink(element, "section", "continue");
    await squiffyApi.clickLink(continueLink);

    expect(squiffyApi.get("_seen_sections") as []).toContain("b");
    expect(squiffyApi.get("test")).toBe(789);

    // Go back
    squiffyApi.goBack();

    // "b" should still be marked as seen, because we didn't go back that far yet
    expect(squiffyApi.get("_seen_sections") as []).toContain("b");
    expect(squiffyApi.get("test")).toBe(456);

    // Go back
    squiffyApi.goBack();

    // Now "b" should not be marked as seen
    expect(squiffyApi.get("_seen_sections") as []).not.toContain("b");
    expect(squiffyApi.get("test")).toBe(null);

    // Click "b" again, then "continue", and "c", which clears the screen
    linkB = findLink(element, "passage", "b");
    await squiffyApi.clickLink(linkB);
    continueLink = findLink(element, "section", "continue");
    await squiffyApi.clickLink(continueLink);
    const linkC = findLink(element, "passage", "c");
    await squiffyApi.clickLink(linkC);

    // Should match snapshot, where passage "c" is the only thing visible
    expect(element.innerHTML).toMatchSnapshot();
    expect(squiffyApi.get("test")).toBe(321);

    // Go back
    squiffyApi.goBack();

    // Should match snapshot, where the previous text is visible again
    expect(element.innerHTML).toMatchSnapshot();
    expect(squiffyApi.get("test")).toBe(789);
});

// Going back keeps only what changed in an object or list, such as _visits, so the text, which is
// saved, doesn't keep a copy of every section visited for each one (#645)
describe("Going back with objects and lists", () => {
    const script = `
[[start]]:
@set bag = { lamp: 1 }
[[cave]]

[[cave]]:
[[lake]] or [Look]

[Look]:
@set bag.rope = 1
You find a rope.

[[lake]]:
@set bag.lamp = 0
Back to the [[cave]].
`;
    const tracked = ["_visits", "_lastvisit", "_seen_sections", "bag", "_section"];
    const snapshot = (api: { get: (a: string) => any }) => Object.fromEntries(tracked.map(a => [a, api.get(a)]));

    test("puts them back as they were, one step at a time", async () => {
        const { squiffyApi, element } = await initScript(script, true);
        const steps = [snapshot(squiffyApi)];
        for (const [type, text] of [["section", "cave"], ["passage", "Look"], ["section", "lake"], ["section", "cave"]]) {
            await squiffyApi.clickLink(findLink(element, type, text, true));
            steps.push(snapshot(squiffyApi));
        }
        expect(steps.at(-1)!._visits).toEqual({ start: 1, cave: 2, Look: 1, lake: 1 });
        // Only what changed is kept, not a copy of each
        for (const el of element.querySelectorAll("[data-undo]")) {
            expect(JSON.parse(el.getAttribute("data-undo")!)._visits ?? null).toBeNull();
        }
        expect(element.querySelector("[data-undo-changes]")).not.toBeNull();

        for (let i = steps.length - 2; i >= 0; i--) {
            squiffyApi.goBack();
            expect(snapshot(squiffyApi)).toEqual(steps[i]);
        }
    });

    test("a game saved with whole old values still goes back", async () => {
        const { squiffyApi, element } = await initScript(script, true);
        const before = snapshot(squiffyApi);
        await squiffyApi.clickLink(findLink(element, "section", "cave"));
        // As Squiffy 7.0 betas saved it: the section's old values in full, in data-undo
        const save = squiffyApi.getSave();
        const output = document.createElement("div");
        output.innerHTML = save.state._output as string;
        const cave = output.querySelector("[data-section=cave]")!;
        const old = { ...JSON.parse(cave.getAttribute("data-undo")!), _visits: before._visits, _lastvisit: before._lastvisit, _seen_sections: before._seen_sections };
        cave.setAttribute("data-undo", JSON.stringify(old));
        cave.removeAttribute("data-undo-changes");
        save.state._output = output.innerHTML;

        expect(await squiffyApi.loadSave(save)).toEqual({ success: true });
        squiffyApi.goBack();
        expect(snapshot(squiffyApi)).toEqual(before);
    });

    test("a change made after the section's shown is undone too", async () => {
        const { squiffyApi, element } = await initScript("[[start]]:\n@set bag = { lamp: 1 }\n[[cave]]\n\n[[cave]]:\n@set bag.lamp = 2\n[[lake]]\n\n[[lake]]:\nA lake.", true);
        await squiffyApi.clickLink(findLink(element, "section", "cave"));
        await squiffyApi.clickLink(findLink(element, "section", "lake"));
        squiffyApi.set("bag.torch", 1);
        squiffyApi.goBack();
        expect(squiffyApi.get("bag")).toEqual({ lamp: 2, torch: 1 });
        squiffyApi.goBack();
        expect(squiffyApi.get("bag")).toEqual({ lamp: 1 });
    });

    test("what an {{#every}} changes is undone with the section", async () => {
        vi.useFakeTimers();
        try {
            const everyScript = `
[[start]]:
@set counts = { a: 0 }
[[Next]](next)

[[next]]:
@set counts.b = 1
{{#every 1000}}{{inc "counts.a"}}{{/every}}
`;
            const { squiffyApi, element } = await initScript(everyScript, true);
            await squiffyApi.clickLink(findLink(element, "section", "Next"));
            await vi.advanceTimersByTimeAsync(3000);
            expect(squiffyApi.get("counts")).toEqual({ a: 3, b: 1 });
            squiffyApi.goBack();
            expect(squiffyApi.get("counts")).toEqual({ a: 0 });
        }
        finally {
            vi.useRealTimers();
        }
    });
});

// State Persistence Tests
test("State persistence: attributes saved to localStorage", async () => {
    const script = `
[[start]]:
@set score = 100
@set name = Player
Score: {score}, Name: {name}
`;

    const element = document.getElementById("squiffy")!;
    const compileResult = await compile(script, "test-story-123.squiffy");

    // Initialize with persistence enabled (using GUID like file:// protocol games would)
    const squiffyApi = await init({
        element: element,
        story: compileResult.story,
        persist: true,
        storyId: "00000000-0000-0000-0000-000000000000",
    });

    await squiffyApi.begin();

    // Verify attributes are set
    expect(squiffyApi.get("score")).toBe(100);
    expect(squiffyApi.get("name")).toBe("Player");

    // Verify localStorage contains the values with correct prefixes (using the GUID from story.id)
    expect(localStorage["00000000-0000-0000-0000-000000000000-score"]).toBe("100");
    expect(localStorage["00000000-0000-0000-0000-000000000000-name"]).toBe('"Player"');

    // Clean up localStorage
    localStorage.clear();
});

test("State persistence: load state from localStorage", async () => {
    const script = `
[[start]]:
Score: {score}, Name: {name}
`;

    // Pre-populate localStorage with state (using the mocked GUID)
    localStorage["00000000-0000-0000-0000-000000000000-score"] = "250";
    localStorage["00000000-0000-0000-0000-000000000000-name"] = '"SavedPlayer"';
    localStorage["00000000-0000-0000-0000-000000000000-level"] = "5";

    const element = document.getElementById("squiffy")!;
    const compileResult = await compile(script, "persist-load-test.squiffy");

    // Initialize with persistence enabled - should load from localStorage (using GUID like file:// protocol games would)
    const squiffyApi = await init({
        element: element,
        story: compileResult.story,
        persist: true,
        storyId: "00000000-0000-0000-0000-000000000000",
    });

    await squiffyApi.begin();

    // Verify state was loaded from localStorage
    expect(squiffyApi.get("score")).toBe(250);
    expect(squiffyApi.get("name")).toBe("SavedPlayer");
    expect(squiffyApi.get("level")).toBe(5);

    // Clean up localStorage
    localStorage.clear();
});

test("State persistence: restart clears localStorage", async () => {
    const script = `
[[start]]:
@set data = important
Content here.
`;

    const element = document.getElementById("squiffy")!;
    const compileResult = await compile(script, "reset-test.squiffy");

    const squiffyApi = await init({
        element: element,
        story: compileResult.story,
        persist: true,
        storyId: "00000000-0000-0000-0000-000000000000",
    });

    await squiffyApi.begin();

    // Verify state is set in localStorage (using the GUID)
    expect(localStorage["00000000-0000-0000-0000-000000000000-data"]).toBe('"important"');
    expect(squiffyApi.get("data")).toBe("important");

    // Restart the story
    squiffyApi.restart();

    // Verify localStorage is cleared
    expect(localStorage["00000000-0000-0000-0000-000000000000-data"]).toBeUndefined();
    expect(squiffyApi.get("data")).toBe(null);

    // Clean up localStorage
    localStorage.clear();
});

test("State persistence: disabled when persist is false", async () => {
    const script = `
[[start]]:
@set value = 42
Value: {value}
`;

    const element = document.getElementById("squiffy")!;
    const compileResult = await compile(script, "no-persist-test.squiffy");

    // Initialize with persistence disabled
    const squiffyApi = await init({
        element: element,
        story: compileResult.story,
        persist: false,
    });

    await squiffyApi.begin();

    // Verify attribute is set in memory
    expect(squiffyApi.get("value")).toBe(42);

    // Verify nothing is saved to localStorage
    expect(localStorage["no-persist-test.squiffy-value"]).toBeUndefined();

    // Clean up localStorage
    localStorage.clear();
});

test("State persistence: complex objects serialized correctly", async () => {
    const script = `
[[start]]:
Content here.
`;

    const element = document.getElementById("squiffy")!;
    const compileResult = await compile(script, "complex-persist.squiffy");

    const squiffyApi = await init({
        element: element,
        story: compileResult.story,
        persist: true,
        storyId: "00000000-0000-0000-0000-000000000000",
    });

    await squiffyApi.begin();

    // Set complex objects via the API
    squiffyApi.set("inventory", ["sword", "shield", "potion"]);
    squiffyApi.set("player", { health: 100, mana: 50 });

    // Verify complex objects are saved and can be retrieved
    const inventory = squiffyApi.get("inventory");
    expect(inventory).toEqual(["sword", "shield", "potion"]);

    const player = squiffyApi.get("player");
    expect(player).toEqual({ health: 100, mana: 50 });

    // Verify localStorage contains serialized JSON (using the GUID from story.id)
    expect(JSON.parse(localStorage["00000000-0000-0000-0000-000000000000-inventory"])).toEqual(["sword", "shield", "potion"]);
    expect(JSON.parse(localStorage["00000000-0000-0000-0000-000000000000-player"])).toEqual({ health: 100, mana: 50 });

    // Clean up localStorage
    localStorage.clear();
});

test("State persistence: seen sections tracked correctly", async () => {
    const script = `
[[start]]:
Go to: [[section1]], [[section2]]

[[section1]]:
Section 1 content.

[[section2]]:
Section 2 content.
`;

    const element = document.getElementById("squiffy")!;
    const compileResult = await compile(script, "seen-persist.squiffy");

    const squiffyApi = await init({
        element: element,
        story: compileResult.story,
        persist: true,
        storyId: "00000000-0000-0000-0000-000000000000",
    });

    await squiffyApi.begin();

    // Click section1
    const link1 = findLink(element, "section", "section1");
    await squiffyApi.clickLink(link1);

    // Verify section1 is marked as seen
    const seenSections = squiffyApi.get("_seen_sections");
    expect(seenSections).toContain("section1");

    // Verify it's saved to localStorage (using the GUID)
    expect(localStorage["00000000-0000-0000-0000-000000000000-_seen_sections"]).toBeDefined();
    const storedSeen = JSON.parse(localStorage["00000000-0000-0000-0000-000000000000-_seen_sections"]);
    expect(storedSeen).toContain("section1");

    // Clean up localStorage
    localStorage.clear();
});

test("State persistence: state isolation between different storyIds", async () => {
    const scriptA = `
[[start]]:
Content.
`;

    const scriptB = `
[[start]]:
Content.
`;

    const element = document.getElementById("squiffy")!;
    const compileResultA = await compile(scriptA, "story-A.squiffy");

    // Initialize first story
    const api1 = await init({
        element: element,
        story: compileResultA.story,
        persist: true,
        storyId: "story-A.squiffy",
    });

    await api1.begin();
    api1.set("shared", "Story A value");

    // Verify localStorage for story A
    expect(localStorage["story-A.squiffy-shared"]).toBe('"Story A value"');

    // Reset and initialize second story with different storyId
    element.innerHTML = "";
    const compileResultB = await compile(scriptB, "story-B.squiffy");
    const api2 = await init({
        element: element,
        story: compileResultB.story,
        persist: true,
        storyId: "story-B.squiffy",
    });

    await api2.begin();
    api2.set("shared", "Story B value");

    // Verify localStorage for story B
    expect(localStorage["story-B.squiffy-shared"]).toBe('"Story B value"');

    // Verify both stories have independent state
    expect(localStorage["story-A.squiffy-shared"]).toBe('"Story A value"');
    expect(localStorage["story-B.squiffy-shared"]).toBe('"Story B value"');

    // Clean up localStorage
    localStorage.clear();
});

test("State persistence: restart only clears current storyId", async () => {
    // Pre-populate localStorage with data from multiple stories
    localStorage["story1.squiffy-data"] = '"story1 value"';
    localStorage["story2.squiffy-data"] = '"story2 value"';
    localStorage["other-key"] = '"unrelated"';

    const script = "[[start]]:";
    const element = document.getElementById("squiffy")!;
    const compileResult = await compile(script, "story1.squiffy");

    const squiffyApi = await init({
        element: element,
        story: compileResult.story,
        persist: true,
        storyId: "story1.squiffy",
    });

    await squiffyApi.begin();

    // Restart story1
    squiffyApi.restart();

    // Verify only story1 data is cleared
    expect(localStorage["story1.squiffy-data"]).toBeUndefined();
    expect(localStorage["story2.squiffy-data"]).toBe('"story2 value"');
    expect(localStorage["other-key"]).toBe('"unrelated"');

    // Clean up localStorage
    localStorage.clear();
});

// localStorage holds a few megabytes for every story on the site (#645)
test("State persistence: a story carries on when localStorage is full, and stops keeping its progress there", async () => {
    const storyId = "full-story";
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
        const script = "[[start]]:\n@set gold = 1\n[[cave]]\n\n[[cave]]:\n@set gold = 2\nA cave. [[lake]]\n\n[[lake]]:\nA lake.";
        const element = document.getElementById("squiffy")!;
        const { story } = await compile(script);
        // Restarting starts again in the element, rather than reloading the page
        const squiffyApi = await init({ element, story, persist: true, storyId, scroll: "element" });
        await squiffyApi.begin();
        expect(localStorage.getItem(`${storyId}-gold`)).toBe("1");

        // Nearly all of jsdom's 5,000,000 code units
        const room = 5_000_000 - Object.keys(localStorage).reduce((n, k) => n + k.length + localStorage.getItem(k)!.length, 0);
        localStorage.setItem("filler", "x".repeat(room - 20 - "filler".length));
        await squiffyApi.clickLink(findLink(element, "section", "cave"));
        expect(squiffyApi.get("gold")).toBe(2);
        expect(element.textContent).toContain("A cave.");
        expect(warn).toHaveBeenCalledWith(expect.stringContaining("can't be kept in the browser's storage"));
        // What was kept would be partly from one turn and partly from another
        expect(Object.keys(localStorage).filter(k => k.startsWith(storyId + "-"))).toEqual([]);

        // It isn't tried again for each attribute
        warn.mockClear();
        await squiffyApi.clickLink(findLink(element, "section", "lake"));
        expect(element.textContent).toContain("A lake.");
        expect(warn).not.toHaveBeenCalled();

        // Restarting tries again
        localStorage.removeItem("filler");
        squiffyApi.restart();
        await vi.waitFor(() => expect(localStorage.getItem(`${storyId}-gold`)).toBe("1"));
    }
    finally {
        warn.mockRestore();
        localStorage.clear();
    }
});

// Edge Case Tests
test("Edge case: Unicode and emoji in content", async () => {
    const script = `
[[start]]:
Hello! 你好! مرحبا! 🌍🎉

Click here: [[next]]

[[next]]:
More unicode: ñ, é, ü, ö, ß
Emoji: 👍 💯 🚀
`;

    const { squiffyApi, element } = await initScript(script);

    const content = getSectionContent(element, "start");
    expect(content).toContain("你好");
    expect(content).toContain("🌍🎉");

    const link = findLink(element, "section", "next");
    await squiffyApi.clickLink(link);

    const nextContent = getSectionContent(element, "next");
    expect(nextContent).toContain("ñ, é, ü, ö, ß");
    expect(nextContent).toContain("👍 💯 🚀");
});

test("Edge case: Special characters in section names", async () => {
    const script = `
[[start]]:
Go to: [[section-with-dashes]], [[section_with_underscores]], [[section with spaces]]

[[section-with-dashes]]:
Dashes work!

[[section_with_underscores]]:
Underscores work!

[[section with spaces]]:
Spaces work!
`;

    const { squiffyApi, element } = await initScript(script);

    const link1 = findLink(element, "section", "section-with-dashes");
    await squiffyApi.clickLink(link1);
    expect(getSectionContent(element, "section-with-dashes")).toBe("Dashes work!");
});

test("Edge case: Empty sections and passages", async () => {
    const script = `
[[start]]:
[empty passage]

[[empty section]]:

[empty passage]:
`;

    const { element } = await initScript(script);

    // Empty section should be rendered
    expect(element.querySelector('[data-section="empty section"]')).toBeDefined();
});

test("Edge case: Very long attribute values", async () => {
    const longString = "a".repeat(10000);

    const script = `
[[start]]:
Content here.
`;

    const { squiffyApi } = await initScript(script);

    // Set a very long attribute value
    squiffyApi.set("longValue", longString);

    // Verify it can be retrieved
    const retrieved = squiffyApi.get("longValue");
    expect(retrieved.length).toBe(10000);
    expect(retrieved).toBe(longString);
});

test("Edge case: Attributes with underscores", async () => {
    const script = `
[[start]]:
@set test_value = 123
@set another_test = 456
Value: {test_value} and {another_test}
`;

    const { squiffyApi } = await initScript(script);

    expect(squiffyApi.get("test_value")).toBe(123);
    expect(squiffyApi.get("another_test")).toBe(456);
});

test("Edge case: Multiple consecutive link clicks", async () => {
    const script = `
[[start]]:
Click: [a], [b], [c]

[a]:
A clicked

[b]:
B clicked

[c]:
C clicked
`;

    const { squiffyApi, element } = await initScript(script);

    // Click all three passages in quick succession
    const linkA = findLink(element, "passage", "a");
    const linkB = findLink(element, "passage", "b");
    const linkC = findLink(element, "passage", "c");

    await squiffyApi.clickLink(linkA);
    await squiffyApi.clickLink(linkB);
    await squiffyApi.clickLink(linkC);

    // All three should be present (they're in the "start" section, not "_default")
    expect(getPassageContent(element, "start", "a")).toBe("A clicked");
    expect(getPassageContent(element, "start", "b")).toBe("B clicked");
    expect(getPassageContent(element, "start", "c")).toBe("C clicked");
});

test("Edge case: Attribute with null and undefined values", async () => {
    const script = `
[[start]]:
Content.
`;

    const { squiffyApi } = await initScript(script);

    // Get non-existent attribute
    expect(squiffyApi.get("nonexistent")).toBe(null);

    // Set attribute to undefined (should convert to true)
    squiffyApi.set("testAttr", undefined);
    expect(squiffyApi.get("testAttr")).toBe(true);
});

test("Edge case: Section with only whitespace", async () => {
    const script = `
[[start]]:
Go to: [[whitespace]]

[[whitespace]]:

`;

    const { squiffyApi, element } = await initScript(script);

    const link = findLink(element, "section", "whitespace");
    await squiffyApi.clickLink(link);

    // Section should exist even if empty
    const section = element.querySelector('[data-section="whitespace"]');
    expect(section).not.toBeNull();
});

// Maths helpers and arithmetic in infix expressions
test.each([
    ["{{set \"x\" (add 2 3)}}", 5],
    ["{{set \"x\" (sub 2 3)}}", -1],
    ["{{set \"x\" (mul 2 3)}}", 6],
    ["{{set \"x\" (div 3 2)}}", 1.5],
    ["{{set \"x\" (mod 7 3)}}", 1],
    ["{{set \"x\" (add \"2\" 3)}}", 5],
    ["{{set \"x\" (add \"Bob\" \" the Brave\")}}", "Bob the Brave"],
    ["{{set \"x\" (add \"Bob\" 2)}}", "Bob2"],
    ["{{set \"x\" (add unsetattr 2)}}", 2],
    ["{{set \"x\" (mul unsetattr 2)}}", 0],
])("maths helper: %s", async (text, expected) => {
    const { squiffyApi } = await initScript(`[[start]]:\n${text}`);
    expect(squiffyApi.get("x")).toBe(expected);
});

test.each([
    ["{{= (div 1 0)}}", "division by zero"],
    ["{{= (mod 1 0)}}", "division by zero"],
    ["{{= (mul \"a\" 2)}}", "\"mul\" needs numbers, but was given \"a\""],
    ["{{= (sub 1)}}", "\"sub\" needs two values, but was given 1"],
    ["{{= (add (array 1) 2)}}", "\"add\" can't add a list"],
])("maths helper error: %s", async (text, message) => {
    const { element } = await initScript(`[[start]]:\n${text}`);
    expect(element.querySelector(".squiffy-error")?.textContent).toContain(message);
});

test("arithmetic in {{set}}, {{inc}}, {{dec}} and conditions", async () => {
    const script = `
[[start]]:
@set gold = 10
@set price = 3
@set name = Bob
{{set "gold" gold + price * 2}}
{{inc "count" price * 2}}
{{dec "count" (price - 1) * 2}}
{{set "title" name + " the Brave"}}
{{#if gold >= price * 5 + 1}}Rich{{else}}Poor{{/if}}. Double: {{= price * 2}}.
`;

    const { squiffyApi, element } = await initScript(script);
    expect(squiffyApi.get("gold")).toBe(16);
    expect(squiffyApi.get("count")).toBe(2);
    expect(squiffyApi.get("title")).toBe("Bob the Brave");
    expect(element.textContent).toContain("Rich. Double: 6.");
});

test("Invalid arithmetic shows a template error", async () => {
    const { element } = await initBrokenText("{{set \"gold\" gold +}}");
    expect(element.querySelector(".squiffy-error")?.textContent).toContain("Invalid expression");
});

test("{{inc}} and {{dec}} use amounts stored as text (#374)", async () => {
    const script = `
[[start]]:
@set price = 0
{{set "price" "10"}}{{set "a" 0}}{{set "b" 20}}
{{inc "a" "10"}}{{inc "a" price}}{{dec "b" price}}
`;
    const { squiffyApi } = await initScript(script);
    expect(squiffyApi.get("a")).toBe(20);
    expect(squiffyApi.get("b")).toBe(10);
});

test("{{inc}} and {{dec}} add to values stored as text, rather than joining them (#374)", async () => {
    const script = `
[[start]]:
{{set "a" "5"}}{{inc "a"}}{{set "b" "5"}}{{inc "b" 2}}{{set "c" "5"}}{{dec "c"}}
`;
    const { squiffyApi } = await initScript(script);
    expect(squiffyApi.get("a")).toBe(6);
    expect(squiffyApi.get("b")).toBe(7);
    expect(squiffyApi.get("c")).toBe(4);
});

test("{{inc}} on text that isn't a number shows a template error (#374)", async () => {
    const { element, squiffyApi } = await initScript("[[start]]:\n{{set \"a\" \"abc\"}}{{inc \"a\"}}");
    expect(element.querySelector(".squiffy-error")?.textContent).toContain("\"inc\" needs numbers, but was given \"abc\"");
    expect(squiffyApi.get("a")).toBe("abc");
});

test("@inc, @dec and += etc. work on values stored as text (#374)", async () => {
    const script = `
[[start]]:
{{set "a" "5"}}{{set "b" "5"}}{{set "c" "5"}}{{set "d" "5"}}{{set "price" "3"}}
[[next]]

[[next]]:
@inc a
@dec b 2
@set c += @price
@set d *= 2
@set e += 4
`;
    const { element, squiffyApi } = await initScript(script);
    await squiffyApi.clickLink(findLink(element, "section", "next"));
    expect(squiffyApi.get("a")).toBe(6);
    expect(squiffyApi.get("b")).toBe(3);
    expect(squiffyApi.get("c")).toBe(8);
    expect(squiffyApi.get("d")).toBe(10);
    expect(squiffyApi.get("e")).toBe(4);
    expect(element.querySelector(".squiffy-error")).toBeNull();
});

test("+= on text that isn't a number shows an error and leaves the attribute alone (#374)", async () => {
    const script = `
[[start]]:
@set name = Bob
@set name += 1
@set gold += lots
Hello.
`;
    const { element, squiffyApi } = await initScript(script);
    const errors = [...element.querySelectorAll(".squiffy-error")].map(e => e.textContent);
    expect(errors).toEqual([
        "Error in \"name += 1\": \"+=\" needs numbers, but was given \"Bob\"",
        "Error in \"gold += lots\": \"+=\" needs numbers, but was given \"lots\"",
    ]);
    expect(squiffyApi.get("name")).toBe("Bob");
    expect(squiffyApi.get("gold")).toBeNull();
    expect(element.textContent).toContain("Hello.");
});

test("an error in a link's setters is shown in the next section (#374)", async () => {
    const script = `
[[start]]:
@set name = Bob
[[Go]](next, name+=1)

[[next]]:
Arrived.
`;
    const { element, squiffyApi } = await initScript(script);
    await squiffyApi.clickLink(findLink(element, "section", "Go"));
    expect(getSectionContent(element, "next")).toBe("Error in \"name+=1\": \"+=\" needs numbers, but was given \"Bob\"Arrived.");
});

// ---- Expressions in @set and link setters, for a story with a squiffy.json (#373) ----

test("attribute names can have letters from any language in them (#660)", async () => {
    const script = `
[[start]]:
@set Zähler = 2
@set Zähler += 1
@set mönjääkäsissä
@set größe.wert = "groß"
{{Zähler}} {{#if mönjääkäsissä}}yes{{/if}} {{größe.wert}}
`;
    for (const expressions of [true, false]) {
        const { squiffyApi, element } = await initScript(expressions ? script : script.replace("\"groß\"", "groß"), expressions);
        expect(squiffyApi.get("Zähler")).toBe(3);
        expect(squiffyApi.get("mönjääkäsissä")).toBe(true);
        if (expressions) expect(element.textContent).toContain("3 yes groß");
    }
});

test("@set takes expressions, with the same rules as {{#if}}", async () => {
    const script = `
[[start]]:
@set weapon = "sword"
@set price = 3
@set gold = 10
@set gold = gold + price * 2
@set rich = gold > 15
@set poor = not rich
@set best = gold
@set title = 'Bob' + " the Brave"
@set negative = -price
@set empty = ""
`;
    const { squiffyApi } = await initScript(script, true);
    expect(squiffyApi.get("weapon")).toBe("sword");
    expect(squiffyApi.get("gold")).toBe(16);
    expect(squiffyApi.get("rich")).toBe(true);
    expect(squiffyApi.get("poor")).toBe(false);
    expect(squiffyApi.get("best")).toBe(16);
    expect(squiffyApi.get("title")).toBe("Bob the Brave");
    expect(squiffyApi.get("negative")).toBe(-3);
    expect(squiffyApi.get("empty")).toBe("");
});

test("+=, -=, *= and /= take expressions", async () => {
    const script = `
[[start]]:
@set price = 3
@set gold = 10
@set gold += price * 2
@set gold -= 1
@set gold *= (price - 1)
@set gold /= 2
@inc count
@inc count 4
@dec count
`;
    const { squiffyApi } = await initScript(script, true);
    expect(squiffyApi.get("gold")).toBe(15);
    expect(squiffyApi.get("count")).toBe(4);
});

test("flags and := work as before with expressions", async () => {
    const script = `
[[start]]:
@set name = "Bob"
@set has_key
@set not has_map
@set greeting := Hello, {{name}}!
`;
    const { squiffyApi } = await initScript(script, true);
    expect(squiffyApi.get("has_key")).toBe(true);
    expect(squiffyApi.get("has_map")).toBe(false);
    expect(squiffyApi.get("greeting")).toBe("Hello, Bob!");
});

test("helpers can be used in setter expressions", async () => {
    const script = `
[[start]]:
@set visited = (seen "start")
@set here = (at "start")
`;
    const { squiffyApi } = await initScript(script, true);
    expect(squiffyApi.get("visited")).toBe(true);
    expect(squiffyApi.get("here")).toBe(true);
});

describe("objects (#442)", () => {
    test("@set can set an object, and values inside it", async () => {
        const script = `
[[start]]:
@set hero = { hp: 10, name: "Ann", "max hp": 12 }
@set hero.hp += 5
@set hero.level = 1
@set hero.poisoned
@set not hero.blessed
@set hero.title := {{hero.name}} the Brave
@set bag.gold = 3
HP: {{hero.hp}}. {{#if hero.hp > 12}}Healthy.{{/if}} {{= hero.hp * 2}}
`;
        const { squiffyApi, element } = await initScript(script, true);
        expect(squiffyApi.get("hero")).toEqual({ hp: 15, name: "Ann", "max hp": 12, level: 1, poisoned: true, blessed: false, title: "Ann the Brave" });
        expect(squiffyApi.get("bag")).toEqual({ gold: 3 });
        expect(element.textContent).toContain("HP: 15. Healthy. 30");
    });

    test("lists of objects, with an index from another attribute", async () => {
        const script = `
[[start]]:
@set inventory = [{ name: "lamp", weight: 2 }, { name: "rope", weight: 1 }]
@set i = 1
@set inventory[i].weight = 5
@set inventory[0].lit = true
@set chosen = inventory[i]
@set first = inventory[0].name
{{#each inventory}}{{this.name}} ({{weight}}) {{/each}}
{{#if inventory[i].weight > 4}}Heavy {{= inventory[i].name}}.{{/if}}
`;
        const { squiffyApi, element } = await initScript(script, true);
        expect(squiffyApi.get("inventory")).toEqual([{ name: "lamp", weight: 2, lit: true }, { name: "rope", weight: 5 }]);
        expect(squiffyApi.get("chosen")).toEqual({ name: "rope", weight: 5 });
        expect(squiffyApi.get("first")).toBe("lamp");
        expect(element.textContent).toContain("lamp (2) rope (5)");
        expect(element.textContent).toContain("Heavy rope.");
    });

    test("copying an object copies it, rather than sharing it", async () => {
        const script = `
[[start]]:
@set hero = { hp: 10 }
@set saved = hero
@set hero.hp = 1
`;
        const { squiffyApi } = await initScript(script, true);
        expect(squiffyApi.get("saved")).toEqual({ hp: 10 });
        expect(squiffyApi.get("hero.hp")).toBe(1);
    });

    test("link setters can set values inside objects", async () => {
        const script = `
[[start]]:
@set hero = { hp: 10, name: "Ann" }
[[Heal]](inn, hero.hp += 5, hero.mood = { happy: true, reason: "rest, at last" })

[[inn]]:
HP {{hero.hp}}.
`;
        const { squiffyApi, element } = await initScript(script, true);
        await squiffyApi.clickLink(findLink(element, "section", "Heal"));
        expect(squiffyApi.get("hero")).toEqual({ hp: 15, name: "Ann", mood: { happy: true, reason: "rest, at last" } });
        expect(element.textContent).toContain("HP 15.");
    });

    test("a link's setters can use square brackets, which aren't passage links", async () => {
        const script = `
[[start]]:
@set party = [{ name: "Ann", hp: 10 }, { name: "Bo", hp: 4 }]
@set leader = 0
[[Make Bo the leader]](next, leader = 1, party[1].hp += 2, list = ["a", "b"])

[[next]]:
{{= party[leader].name}} has {{= party[leader].hp}} HP.
`;
        const { squiffyApi, element } = await initScript(script, true);
        await squiffyApi.clickLink(findLink(element, "section", "Make Bo the leader"));
        expect(element.textContent).toContain("Bo has 6 HP.");
        expect(squiffyApi.get("list")).toEqual(["a", "b"]);
    });

    test("going back undoes a change inside an object", async () => {
        const script = `
[[start]]:
@set hero = { hp: 10 }
[[next]]

[[next]]:
@set hero.hp = 3
`;
        const { squiffyApi, element } = await initScript(script, true);
        await squiffyApi.clickLink(findLink(element, "section", "next"));
        expect(squiffyApi.get("hero.hp")).toBe(3);
        squiffyApi.goBack();
        expect(squiffyApi.get("hero")).toEqual({ hp: 10 });
    });

    test("saves keep objects", async () => {
        const script = `
[[start]]:
@set hero = { hp: 10, items: ["lamp"] }
`;
        const { squiffyApi } = await initScript(script, true);
        const save = squiffyApi.getSave();
        squiffyApi.set("hero.hp", 1);
        await squiffyApi.loadSave(save);
        expect(squiffyApi.get("hero")).toEqual({ hp: 10, items: ["lamp"] });
    });

    test("squiffy.get and set, and {{set}}, {{inc}} and {{append}}, take paths", async () => {
        const script = `
[[start]]:
{{set "hero" { hp: 10 }}}{{set "hero.name" "Ann"}}{{inc "hero.hp" 2}}{{append "hero.items" "lamp"}}
`;
        const { squiffyApi } = await initScript(script, true);
        expect(squiffyApi.get("hero")).toEqual({ hp: 12, name: "Ann", items: ["lamp"] });
        squiffyApi.set("hero.items.0", "rope");
        squiffyApi.set("hero[\"max hp\"]", 20);
        expect(squiffyApi.get("hero.items[0]")).toBe("rope");
        expect(squiffyApi.get("hero.max hp")).toBe(20);
        expect(squiffyApi.get("hero.missing.deeper")).toBeNull();
        expect(squiffyApi.get("nothing.here")).toBeNull();
    });

    test("setting inside something that isn't an object is an error", async () => {
        const script = `
[[start]]:
@set gold = 5
@set gold.amount = 1

[[next]]
`;
        const { squiffyApi, element } = await initScript(script, true);
        await squiffyApi.clickLink(findLink(element, "section", "next"));
        expect(squiffyApi.get("gold")).toBe(5);
        expect(element.querySelector(".squiffy-error")?.textContent).toContain("gold isn't an object, so it has no amount");
    });

    test("an object can't reach the prototype", async () => {
        const script = `
[[start]]:
@set hero = {}
@set hero.__proto__.polluted = true
@set key = "constructor"
@set hero[key] = 1

[[next]]
`;
        const { squiffyApi, element } = await initScript(script, true);
        await squiffyApi.clickLink(findLink(element, "section", "next"));
        expect(({} as Record<string, unknown>).polluted).toBeUndefined();
        expect(squiffyApi.get("hero")).toEqual({});
        expect(element.querySelectorAll(".squiffy-error").length).toBe(2);
    });
});

test("link setters take expressions, and can have commas in quotes", async () => {
    const script = `
[[start]]:
@set gold = 10
@set price = 3
[[Buy]](shop, gold -= price, swords += 1, message = "Thanks, come again", weapon = 'sword')

[[shop]]:
{{message}}
[[Haggle]](haggle, price = price - 1)

[[haggle]]:
Done.
{{section "end" text="End" set="gold = gold + price * 10, done"}}

[[end]]:
The end.
`;
    const { squiffyApi, element } = await initScript(script, true);
    await squiffyApi.clickLink(findLink(element, "section", "Buy"));
    expect(squiffyApi.get("gold")).toBe(7);
    expect(squiffyApi.get("swords")).toBe(1);
    expect(squiffyApi.get("message")).toBe("Thanks, come again");
    expect(squiffyApi.get("weapon")).toBe("sword");
    expect(getSectionContent(element, "shop")).toContain("Thanks, come again");
    await squiffyApi.clickLink(findLink(element, "section", "Haggle"));
    expect(squiffyApi.get("price")).toBe(2);
    await squiffyApi.clickLink(findLink(element, "section", "End"));
    expect(squiffyApi.get("gold")).toBe(27);
    expect(squiffyApi.get("done")).toBe(true);
});

test("link setters can have brackets in them", async () => {
    const script = `
[[start]]:
@set gold = 10
@set price = 3
[[Buy]](shop, gold *= (price - 1), title = "Shop (open)")

[[shop]]:
{{title}}
[Haggle](deal, gold = (gold + (price * 2)) / 2)

[deal]:
Done.
`;
    const { squiffyApi, element } = await initScript(script, true);
    await squiffyApi.clickLink(findLink(element, "section", "Buy"));
    expect(squiffyApi.get("gold")).toBe(20);
    expect(squiffyApi.get("title")).toBe("Shop (open)");
    await squiffyApi.clickLink(findLink(element, "passage", "Haggle"));
    expect(squiffyApi.get("gold")).toBe(13);
    expect(element.querySelector(".squiffy-error")).toBeNull();
});

test("passage link setters take expressions", async () => {
    const script = `
[[start]]:
@set gold = 10
[Spend](spend, gold = gold / 2)

[spend]:
Spent.
`;
    const { squiffyApi, element } = await initScript(script, true);
    await squiffyApi.clickLink(findLink(element, "passage", "Spend"));
    expect(squiffyApi.get("gold")).toBe(5);
});

test("an invalid setter expression shows an error and leaves the attribute alone", async () => {
    const script = `
[[start]]:
@set gold = 10
@set gold = gold +
@set gold += "lots"
@set gold > 5
Hello.
`;
    const { squiffyApi, element } = await initScript(script, true);
    const errors = [...element.querySelectorAll(".squiffy-error")].map(e => e.textContent);
    expect(errors).toEqual([
        "Error in \"gold = gold +\": Invalid expression \"gold +\": expected a value after '+'",
        "Error in \"gold += \"lots\"\": \"+=\" needs numbers, but was given \"lots\"",
        "Error in \"gold > 5\": expected an attribute name, e.g. gold = 10, gold += 5, has_key or not has_key",
    ]);
    expect(squiffyApi.get("gold")).toBe(10);
    expect(element.textContent).toContain("Hello.");
});

test("without a squiffy.json, setters keep the Squiffy 6 rules", async () => {
    const script = `
[[start]]:
@set weapon = sword
@set price = 3
@set best = @price
@set gold = gold + price
[[Go]](next, name = Bob's, message = Hi, there)

[[next]]:
Done.
`;
    const { squiffyApi, element } = await initScript(script);
    expect(squiffyApi.get("weapon")).toBe("sword");
    expect(squiffyApi.get("best")).toBe(3);
    expect(squiffyApi.get("gold")).toBe("gold + price");
    await squiffyApi.clickLink(findLink(element, "section", "Go"));
    expect(squiffyApi.get("name")).toBe("Bob's");
    expect(squiffyApi.get("message")).toBe("Hi");
    expect(squiffyApi.get("there")).toBe(true);
});

test("a converted story runs the same with expressions as it did without (#373)", async () => {
    const script = `
[[start]]:
@set weapon = sword
@set greeting = Hello there
@set name = Bob's
@set quoted = say "hi"
@set gold = 10
@set price = 3
@set half = 0.5
@set big = 1e3
@set flag = true
@set off = false
@set best = @gold
@set gold += @price
@set gold -= 1
@set gold *= 2
@inc count
@inc count 4
@dec count
@set has_key
@set not has_map
@set hello := Hi, {{name}}
[[Shop]](shop, item = sword and shield, gold -= @price, visited, msg = Hi, there)

[[shop]]:
{{section "end" text="End" set="title = The End, done, final = @gold"}}

[[end]]:
The end.
`;
    const run = async (text: string, expressions: boolean) => {
        const { squiffyApi, element } = await initScript(text, expressions);
        await squiffyApi.clickLink(findLink(element, "section", "Shop"));
        await squiffyApi.clickLink(findLink(element, "section", "End"));
        const names = ["weapon", "greeting", "name", "quoted", "gold", "price", "half", "big", "flag", "off", "best",
            "count", "has_key", "has_map", "hello", "item", "visited", "msg", "there", "title", "done", "final"];
        expect(element.querySelector(".squiffy-error")).toBeNull();
        return Object.fromEntries(names.map(name => [name, squiffyApi.get(name)]));
    };

    const before = await run(script, false);
    const converted = convertSetters(script);
    expect(converted.problems).toEqual([]);
    expect(converted.converted).toBeGreaterThan(5);
    const after = await run(converted.script, true);
    expect(after).toEqual(before);
    expect(before).toMatchObject({ weapon: "sword", quoted: "say \"hi\"", gold: 21, best: 10, item: "sword and shield", msg: "Hi", there: true, final: 21 });
});

// State modification helper tests
test("{{set}} helper sets attribute value", async () => {
    const script = `
[[start]]:
{{set "score" 100}}
Score is {{score}}.
`;

    const { squiffyApi } = await initScript(script);
    expect(squiffyApi.get("score")).toBe(100);
});

test("{{set}} helper with string value", async () => {
    const script = `
[[start]]:
{{set "name" "Alice"}}
Name is {{name}}.
`;

    const { squiffyApi } = await initScript(script);
    expect(squiffyApi.get("name")).toBe("Alice");
});

test("{{unset}} helper sets attribute to false", async () => {
    const script = `
[[start]]:
@set flag
{{unset "flag"}}
Done.
`;

    const { squiffyApi } = await initScript(script);
    expect(squiffyApi.get("flag")).toBe(false);
});

test("{{inc}} helper increments attribute by 1", async () => {
    const script = `
[[start]]:
@set counter = 5
{{inc "counter"}}
Counter is {{counter}}.
`;

    const { squiffyApi } = await initScript(script);
    expect(squiffyApi.get("counter")).toBe(6);
});

test("{{inc}} helper increments by specified amount", async () => {
    const script = `
[[start]]:
@set counter = 10
{{inc "counter" 5}}
Counter is {{counter}}.
`;

    const { squiffyApi } = await initScript(script);
    expect(squiffyApi.get("counter")).toBe(15);
});

test("{{inc}} helper starts from 0 for unset attributes", async () => {
    const script = `
[[start]]:
{{inc "newCounter"}}
Counter is {{newCounter}}.
`;

    const { squiffyApi } = await initScript(script);
    expect(squiffyApi.get("newCounter")).toBe(1);
});

test("{{dec}} helper decrements attribute by 1", async () => {
    const script = `
[[start]]:
@set counter = 10
{{dec "counter"}}
Counter is {{counter}}.
`;

    const { squiffyApi } = await initScript(script);
    expect(squiffyApi.get("counter")).toBe(9);
});

test("{{dec}} helper decrements by specified amount", async () => {
    const script = `
[[start]]:
@set counter = 20
{{dec "counter" 7}}
Counter is {{counter}}.
`;

    const { squiffyApi } = await initScript(script);
    expect(squiffyApi.get("counter")).toBe(13);
});

test("{{inc}} inside {{#if}} only executes when condition is true", async () => {
    const script = `
[[start]]:
@set score = 0
@set condition
{{#if condition}}{{inc "score"}}Condition was true.{{/if}}
Score is {{score}}.
`;

    const { squiffyApi } = await initScript(script);
    expect(squiffyApi.get("score")).toBe(1);
});

test("{{inc}} inside {{#if}} does NOT execute when condition is false", async () => {
    const script = `
[[start]]:
@set score = 0
@set not condition
{{#if condition}}{{inc "score"}}Condition was true.{{/if}}
Score is {{score}}.
`;

    const { squiffyApi } = await initScript(script);
    expect(squiffyApi.get("score")).toBe(0);
});

test("{{set}} inside {{#if}} only executes when condition is true", async () => {
    const script = `
[[start]]:
@set flag
{{#if flag}}{{set "result" "yes"}}{{else}}{{set "result" "no"}}{{/if}}
Result: {{result}}.
`;

    const { squiffyApi } = await initScript(script);
    expect(squiffyApi.get("result")).toBe("yes");
});

test("{{set}} inside {{else}} executes when condition is false", async () => {
    const script = `
[[start]]:
@set not flag
{{#if flag}}{{set "result" "yes"}}{{else}}{{set "result" "no"}}{{/if}}
Result: {{result}}.
`;

    const { squiffyApi } = await initScript(script);
    expect(squiffyApi.get("result")).toBe("no");
});

test("State modification helpers produce no output", async () => {
    const script = `
[[start]]:
Before{{set "x" 1}}{{inc "y"}}{{dec "z"}}{{unset "w"}}After
`;

    const { element } = await initScript(script);
    const content = getSectionContent(element, "start");
    expect(content).toBe("BeforeAfter");
});

test("Multiple {{inc}} calls accumulate correctly", async () => {
    const script = `
[[start]]:
@set counter = 0
{{inc "counter"}}{{inc "counter"}}{{inc "counter"}}
Counter is {{counter}}.
`;

    const { squiffyApi } = await initScript(script);
    expect(squiffyApi.get("counter")).toBe(3);
});

test("{{inc}} with seen() condition in practical example", async () => {
    const script = `
[[start]]:
@set relationship = 0
Talk to [friend].

[friend]:
{{#if (seen "previous chat")}}{{inc "relationship"}}You talked before!{{else}}First time meeting.{{/if}}
Relationship: {{relationship}}.

[previous chat]:
Had a chat.
`;

    const { squiffyApi, element } = await initScript(script);

    // Click friend link - should NOT increment (haven't seen "previous chat")
    const friendLink = findLink(element, "passage", "friend");
    await squiffyApi.clickLink(friendLink);
    expect(squiffyApi.get("relationship")).toBe(0);
});

test("{{attribute}} reflects changes from {{inc}} in same render pass", async () => {
    const script = `
[[start]]:
@set score = 0
{{inc "score" 5}}
Score is now {{score}}.
`;

    const { squiffyApi, element } = await initScript(script);

    // The score should be 5, and the text should reflect the updated value
    expect(squiffyApi.get("score")).toBe(5);
    const content = getSectionContent(element, "start");
    expect(content).toBe("Score is now 5.");
});

test("Multiple {{inc}} and {{attribute}} reads work correctly in sequence", async () => {
    const script = `
[[start]]:
@set x = 0
Start: {{x}}. {{inc "x"}}After first inc: {{x}}. {{inc "x" 10}}After second inc: {{x}}.
`;

    const { squiffyApi, element } = await initScript(script);

    expect(squiffyApi.get("x")).toBe(11);
    const content = getSectionContent(element, "start");
    expect(content).toBe("Start: 0. After first inc: 1. After second inc: 11.");
});

test("{{at}} helper returns true when at specified section", async () => {
    const script = `
[[start]]:
{{#if (at "start")}}Currently at start.{{else}}Not at start.{{/if}}
Go to [[next]].

[[next]]:
{{#if (at "start")}}At start.{{else}}Not at start anymore.{{/if}}
{{#if (at "next")}}Now at next.{{/if}}
`;

    const { squiffyApi, element } = await initScript(script);

    let content = getSectionContent(element, "start");
    expect(content).toContain("Currently at start.");

    const nextLink = findLink(element, "section", "next");
    await squiffyApi.clickLink(nextLink);

    content = getSectionContent(element, "next");
    expect(content).toContain("Not at start anymore.");
    expect(content).toContain("Now at next.");
});

test("{{at}} helper with array returns true when at any of specified sections", async () => {
    const script = `
[[start]]:
{{#if (at (array "start" "other"))}}At start or other.{{else}}Elsewhere.{{/if}}
Go to [[next]].

[[next]]:
{{#if (at (array "start" "other"))}}At start or other.{{else}}Not at start or other.{{/if}}
{{#if (at (array "next" "another"))}}At next or another.{{/if}}
`;

    const { squiffyApi, element } = await initScript(script);

    let content = getSectionContent(element, "start");
    expect(content).toContain("At start or other.");

    const nextLink = findLink(element, "section", "next");
    await squiffyApi.clickLink(nextLink);

    content = getSectionContent(element, "next");
    expect(content).toContain("Not at start or other.");
    expect(content).toContain("At next or another.");
});

test("Text boxes ask password managers not to fill them in, unless they have an autocomplete attribute", async () => {
    const script = `
Name: <input type="text" data-attribute="player_name">

Notes: <textarea data-attribute="notes"></textarea>

Email: <input type="email" data-attribute="email" autocomplete="email">
`;

    const { element } = await initScript(script);

    const [name, email] = element.querySelectorAll("input");
    const notes = element.querySelector("textarea")!;
    for (const input of [name, notes]) {
        expect(input.getAttribute("autocomplete")).toBe("off");
        expect(input.hasAttribute("data-1p-ignore")).toBe(true);
        expect(input.getAttribute("data-lpignore")).toBe("true");
        expect(input.hasAttribute("data-bwignore")).toBe(true);
        expect(input.getAttribute("data-form-type")).toBe("other");
    }
    expect(email.getAttribute("autocomplete")).toBe("email");
    expect(email.hasAttribute("data-1p-ignore")).toBe(false);
});

test("Input validation: links are disabled when required input is empty", async () => {
    const script = `
Enter your name: <input type="text" data-attribute="player_name" required>

[[Continue]]

[[Continue]]:
Hello, {{player_name}}!
`;

    const { squiffyApi, element } = await initScript(script);

    // Find the section link
    const continueLink = findLink(element, "section", "Continue", true);

    // Initially link should be disabled because required input is empty
    expect(continueLink.classList.contains("validation-disabled")).toBe(true);
    expect(continueLink.getAttribute("aria-disabled")).toBe("true");

    // Try to click - should not navigate
    await squiffyApi.clickLink(continueLink);
    expect(element.querySelectorAll(".squiffy-output-section").length).toBe(1);
});

test("Input validation: links are enabled when required input is filled", async () => {
    const script = `
Enter your name: <input type="text" data-attribute="player_name" required>

[[Continue]]

[[Continue]]:
Hello, {{player_name}}!
`;

    const { squiffyApi, element } = await initScript(script);

    // Find the input and link
    const input = element.querySelector('input[data-attribute="player_name"]') as HTMLInputElement;
    const continueLink = findLink(element, "section", "Continue", true);

    // Fill the input
    input.value = "Alice";
    input.dispatchEvent(new window.Event("input", { bubbles: true }));

    // Link should now be enabled
    expect(continueLink.classList.contains("validation-disabled")).toBe(false);
    expect(continueLink.hasAttribute("aria-disabled")).toBe(false);

    // Click should work
    await squiffyApi.clickLink(continueLink);
    expect(element.querySelectorAll(".squiffy-output-section").length).toBe(2);
    expect(getSectionContent(element, "Continue")).toContain("Hello, Alice!");
});

test("Input validation: clearing input re-disables links", async () => {
    const script = `
Enter your name: <input type="text" data-attribute="player_name" required>

[[Continue]]

[[Continue]]:
Hello, {{player_name}}!
`;

    const { squiffyApi, element } = await initScript(script);

    const input = element.querySelector('input[data-attribute="player_name"]') as HTMLInputElement;
    const continueLink = findLink(element, "section", "Continue", true);

    // Fill the input
    input.value = "Test";
    input.dispatchEvent(new window.Event("input", { bubbles: true }));

    // Link should be enabled
    expect(continueLink.classList.contains("validation-disabled")).toBe(false);

    // Clear the input
    input.value = "";
    input.dispatchEvent(new window.Event("input", { bubbles: true }));

    // Link should be disabled again
    expect(continueLink.classList.contains("validation-disabled")).toBe(true);

    // Try to click - should not navigate
    await squiffyApi.clickLink(continueLink);
    expect(element.querySelectorAll(".squiffy-output-section").length).toBe(1);
});

test("Input validation: passage links are also validated", async () => {
    const script = `
Enter your name: <input type="text" data-attribute="player_name" required>

You can [look around] or [check inventory].

[look around]:
You see a room.

[check inventory]:
Your pockets are empty.
`;

    const { squiffyApi, element } = await initScript(script);

    const input = element.querySelector('input[data-attribute="player_name"]') as HTMLInputElement;

    // Find passage links
    const lookLink = findLink(element, "passage", "look around");
    const inventoryLink = findLink(element, "passage", "check inventory");

    // Initially both should be disabled
    expect(lookLink.classList.contains("validation-disabled")).toBe(true);
    expect(inventoryLink.classList.contains("validation-disabled")).toBe(true);

    // Try to click - should not work
    await squiffyApi.clickLink(lookLink);
    expect(element.querySelectorAll(".squiffy-output-passage").length).toBe(0);

    // Fill the input
    input.value = "Bob";
    input.dispatchEvent(new window.Event("input", { bubbles: true }));

    // Links should now be enabled
    expect(lookLink.classList.contains("validation-disabled")).toBe(false);
    expect(inventoryLink.classList.contains("validation-disabled")).toBe(false);

    // Click should work
    await squiffyApi.clickLink(lookLink);
    expect(element.querySelectorAll(".squiffy-output-passage").length).toBe(1);
});

test("Input validation: multiple inputs all must be valid", async () => {
    const script = `
Name: <input type="text" data-attribute="name" required>
Age: <input type="number" data-attribute="age" required min="1" max="120">

[[Continue]]

[[Continue]]:
Name: {{name}}, Age: {{age}}
`;

    const { squiffyApi, element } = await initScript(script);

    const nameInput = element.querySelector('input[data-attribute="name"]') as HTMLInputElement;
    const ageInput = element.querySelector('input[data-attribute="age"]') as HTMLInputElement;
    const continueLink = findLink(element, "section", "Continue", true);

    // Initially disabled
    expect(continueLink.classList.contains("validation-disabled")).toBe(true);

    // Fill only name
    nameInput.value = "Charlie";
    nameInput.dispatchEvent(new window.Event("input", { bubbles: true }));

    // Still disabled because age is empty
    expect(continueLink.classList.contains("validation-disabled")).toBe(true);

    // Fill age with invalid value
    ageInput.value = "150";
    ageInput.dispatchEvent(new window.Event("input", { bubbles: true }));

    // Still disabled because age is out of range
    expect(continueLink.classList.contains("validation-disabled")).toBe(true);

    // Fill age with valid value
    ageInput.value = "25";
    ageInput.dispatchEvent(new window.Event("input", { bubbles: true }));

    // Now should be enabled
    expect(continueLink.classList.contains("validation-disabled")).toBe(false);

    // Click should work
    await squiffyApi.clickLink(continueLink);
    expect(element.querySelectorAll(".squiffy-output-section").length).toBe(2);
});

test("Input validation: validation resets when moving to new section", async () => {
    const script = `
Name: <input type="text" data-attribute="name" required>

[[Continue]]

[[Continue]]:
Email: <input type="email" data-attribute="email" required>

[[Finish]]

[[Finish]]:
Done!
`;

    const { squiffyApi, element } = await initScript(script);

    // Fill first input and navigate
    const nameInput = element.querySelector('input[data-attribute="name"]') as HTMLInputElement;
    nameInput.value = "Dave";
    nameInput.dispatchEvent(new window.Event("input", { bubbles: true }));

    const continueLink = findLink(element, "section", "Continue", true);
    await squiffyApi.clickLink(continueLink);

    // In second section, new input should block navigation
    const finishLink = findLink(element, "section", "Finish", true);
    expect(finishLink.classList.contains("validation-disabled")).toBe(true);

    // Fill email and continue
    const emailInput = element.querySelector('input[data-attribute="email"]') as HTMLInputElement;
    emailInput.value = "dave@example.com";
    emailInput.dispatchEvent(new window.Event("input", { bubbles: true }));

    expect(finishLink.classList.contains("validation-disabled")).toBe(false);

    await squiffyApi.clickLink(finishLink);
    expect(getSectionContent(element, "Finish")).toContain("Done!");
});

test("Input validation: disabled inputs are ignored", async () => {
    const script = `
Active: <input type="text" data-attribute="active" required>
Disabled: <input type="text" data-attribute="disabled" required disabled>

[[Continue]]

[[Continue]]:
Done!
`;

    const { squiffyApi, element } = await initScript(script);

    const activeInput = element.querySelector('input[data-attribute="active"]') as HTMLInputElement;
    const continueLink = findLink(element, "section", "Continue", true);

    // Fill only the active input (disabled one should be ignored)
    activeInput.value = "test";
    activeInput.dispatchEvent(new window.Event("input", { bubbles: true }));

    // Link should be enabled (disabled input doesn't count)
    expect(continueLink.classList.contains("validation-disabled")).toBe(false);

    await squiffyApi.clickLink(continueLink);
    expect(element.querySelectorAll(".squiffy-output-section").length).toBe(2);
});

test("Input validation: select element with required attribute", async () => {
    const script = `
Choose difficulty: <select data-attribute="difficulty" required>
    <option value="">-- Select --</option>
    <option value="easy">Easy</option>
    <option value="normal">Normal</option>
    <option value="hard">Hard</option>
</select>

[[Start]]

[[Start]]:
You selected {{difficulty}} mode.
`;

    const { squiffyApi, element } = await initScript(script);

    const select = element.querySelector('select[data-attribute="difficulty"]') as HTMLSelectElement;
    const startLink = findLink(element, "section", "Start", true);

    // Initially link should be disabled because no option is selected
    expect(startLink.classList.contains("validation-disabled")).toBe(true);
    expect(startLink.getAttribute("aria-disabled")).toBe("true");

    // Try to click - should not navigate
    await squiffyApi.clickLink(startLink);
    expect(element.querySelectorAll(".squiffy-output-section").length).toBe(1);

    // Select an option
    select.value = "normal";
    select.dispatchEvent(new window.Event("change", { bubbles: true }));

    // Link should now be enabled
    expect(startLink.classList.contains("validation-disabled")).toBe(false);
    expect(startLink.hasAttribute("aria-disabled")).toBe(false);

    // Click should work
    await squiffyApi.clickLink(startLink);
    expect(element.querySelectorAll(".squiffy-output-section").length).toBe(2);
    expect(getSectionContent(element, "Start")).toContain("You selected normal mode.");
});

test("Input validation: select element value is stored in attribute", async () => {
    const script = `
Choose difficulty: <select data-attribute="difficulty" required>
    <option value="">-- Select --</option>
    <option value="easy">Easy</option>
    <option value="normal">Normal</option>
    <option value="hard">Hard</option>
</select>

[[Start]]

[[Start]]:
Difficulty: {{difficulty}}
`;

    const { squiffyApi, element } = await initScript(script);

    const select = element.querySelector('select[data-attribute="difficulty"]') as HTMLSelectElement;
    const startLink = findLink(element, "section", "Start", true);

    // Select an option
    select.value = "hard";
    select.dispatchEvent(new window.Event("change", { bubbles: true }));

    // Navigate
    await squiffyApi.clickLink(startLink);

    // Check that the value was stored correctly
    expect(squiffyApi.get("difficulty")).toBe("hard");
    expect(getSectionContent(element, "Start")).toContain("Difficulty: hard");
});

test("Input validation: changing select back to empty re-disables links", async () => {
    const script = `
Choose: <select data-attribute="choice" required>
    <option value="">-- Select --</option>
    <option value="a">Option A</option>
    <option value="b">Option B</option>
</select>

[[Continue]]

[[Continue]]:
Done!
`;

    const { squiffyApi, element } = await initScript(script);

    const select = element.querySelector('select[data-attribute="choice"]') as HTMLSelectElement;
    const continueLink = findLink(element, "section", "Continue", true);

    // Select an option
    select.value = "a";
    select.dispatchEvent(new window.Event("change", { bubbles: true }));

    // Link should be enabled
    expect(continueLink.classList.contains("validation-disabled")).toBe(false);

    // Change back to empty
    select.value = "";
    select.dispatchEvent(new window.Event("change", { bubbles: true }));

    // Link should be disabled again
    expect(continueLink.classList.contains("validation-disabled")).toBe(true);

    // Try to click - should not navigate
    await squiffyApi.clickLink(continueLink);
    expect(element.querySelectorAll(".squiffy-output-section").length).toBe(1);
});

test("Input validation: select combined with other inputs", async () => {
    const script = `
Name: <input type="text" data-attribute="name" required>
Level: <select data-attribute="level" required>
    <option value="">-- Select --</option>
    <option value="1">Level 1</option>
    <option value="2">Level 2</option>
</select>

[[Continue]]

[[Continue]]:
{{name}} at level {{level}}
`;

    const { squiffyApi, element } = await initScript(script);

    const nameInput = element.querySelector('input[data-attribute="name"]') as HTMLInputElement;
    const levelSelect = element.querySelector('select[data-attribute="level"]') as HTMLSelectElement;
    const continueLink = findLink(element, "section", "Continue", true);

    // Initially disabled
    expect(continueLink.classList.contains("validation-disabled")).toBe(true);

    // Fill only name
    nameInput.value = "Player";
    nameInput.dispatchEvent(new window.Event("input", { bubbles: true }));

    // Still disabled because select is empty
    expect(continueLink.classList.contains("validation-disabled")).toBe(true);

    // Select level but clear name
    levelSelect.value = "1";
    levelSelect.dispatchEvent(new window.Event("change", { bubbles: true }));
    nameInput.value = "";
    nameInput.dispatchEvent(new window.Event("input", { bubbles: true }));

    // Still disabled because name is empty
    expect(continueLink.classList.contains("validation-disabled")).toBe(true);

    // Fill both
    nameInput.value = "Hero";
    nameInput.dispatchEvent(new window.Event("input", { bubbles: true }));

    // Now should be enabled
    expect(continueLink.classList.contains("validation-disabled")).toBe(false);

    // Click should work
    await squiffyApi.clickLink(continueLink);
    expect(getSectionContent(element, "Continue")).toContain("Hero at level 1");
});

// Presses Enter in a text box, and waits for the story to go on
const pressEnter = async (input: HTMLElement) => {
    input.dispatchEvent(new window.KeyboardEvent("keypress", { key: "Enter", bubbles: true, cancelable: true }));
    await new Promise(resolve => setTimeout(resolve, 0));
};

test("A text box with data-section goes to the section when Enter is pressed", async () => {
    // https://github.com/textadventures/squiffy/issues/454
    const script = `
[[start]]:
What's your name? <input type="text" data-attribute="name" data-section="greet">

[[greet]]:
Hello, {{name}}!
`;
    const { squiffyApi, element } = await initScript(script);
    const input = element.querySelector("input") as HTMLInputElement;
    input.value = "Ann";
    await pressEnter(input);

    expect(squiffyApi.get("_section")).toBe("greet");
    expect(getSectionContent(element, "greet")).toContain("Hello, Ann!");
    expect(squiffyApi.get("turns")).toBe(1);
    expect(input.disabled).toBe(true);

    squiffyApi.goBack();
    expect(squiffyApi.get("_section")).toBe("start");
    expect(squiffyApi.get("name")).toBe(null);
    expect(input.disabled).toBe(false);
});

test("A text box with data-passage shows the passage when Enter is pressed, once", async () => {
    // https://github.com/textadventures/squiffy/issues/454
    const script = `
[[start]]:
What's your name? <input type="text" data-attribute="name" data-passage="greet">

[greet]:
Hello, {{name}}!
`;
    const { squiffyApi, element } = await initScript(script);
    const input = element.querySelector("input") as HTMLInputElement;
    input.value = "Ann";
    await pressEnter(input);

    expect(getPassageContent(element, "start", "greet")).toContain("Hello, Ann!");
    expect(input.disabled).toBe(true);
    await pressEnter(input);
    expect(element.querySelectorAll(".squiffy-output-passage").length).toBe(1);

    squiffyApi.goBack();
    expect(element.querySelectorAll(".squiffy-output-passage").length).toBe(0);
    expect(input.disabled).toBe(false);
    expect(squiffyApi.get("name")).toBe(null);
});

test("A text box going to a @repeat passage can be used again", async () => {
    // https://github.com/textadventures/squiffy/issues/454
    const script = `
[[start]]:
Guess: <input type="text" data-attribute="guess" data-passage="check">

[check]:
@repeat
You guessed {{guess}}.
`;
    const { element } = await initScript(script);
    const input = element.querySelector("input") as HTMLInputElement;
    input.value = "1";
    await pressEnter(input);
    input.value = "2";
    await pressEnter(input);

    expect(input.disabled).toBe(false);
    expect(element.textContent).toContain("You guessed 1.");
    expect(element.textContent).toContain("You guessed 2.");
});

test("Enter does nothing until the text boxes are filled in properly", async () => {
    // https://github.com/textadventures/squiffy/issues/454
    const script = `
[[start]]:
<input type="text" data-attribute="name" data-section="greet" required>

[[greet]]:
Hello, {{name}}!
`;
    const { squiffyApi, element } = await initScript(script);
    const input = element.querySelector("input") as HTMLInputElement;
    await pressEnter(input);
    expect(squiffyApi.get("_section")).toBe("start");
    expect(input.classList.contains("squiffy-invalid")).toBe(true);

    input.value = "Ann";
    await pressEnter(input);
    expect(squiffyApi.get("_section")).toBe("greet");
});

test("Enter in a text box without data-section or data-passage does nothing", async () => {
    const script = `
[[start]]:
<input type="text" data-attribute="name">

[[greet]]:
Hello.
`;
    const { squiffyApi, element } = await initScript(script);
    await pressEnter(element.querySelector("input") as HTMLElement);
    expect(squiffyApi.get("_section")).toBe("start");
});

test("A text box can set a value inside an object", async () => {
    // https://github.com/textadventures/squiffy/issues/454
    const script = `
[[start]]:
@set hero = { name: "", hp: 10 }
<input type="text" data-attribute="hero.name" data-section="greet">

[[greet]]:
Hello, {{hero.name}}! You have {{hero.hp}} HP.
`;
    const { squiffyApi, element } = await initScript(script, true);
    const input = element.querySelector("input") as HTMLInputElement;
    input.value = "Ann";
    await pressEnter(input);

    expect(squiffyApi.get("hero")).toEqual({ name: "Ann", hp: 10 });
    expect(getSectionContent(element, "greet")).toContain("Hello, Ann! You have 10 HP.");

    squiffyApi.goBack();
    expect(squiffyApi.get("hero")).toEqual({ name: "", hp: 10 });
});

// Array management helper tests

test("{{append}} helper adds element to end of array", async () => {
    const script = `
[[start]]:
{{set "items" (array "a" "b")}}
{{append "items" "c"}}
Done.
`;

    const { squiffyApi } = await initScript(script);
    expect(squiffyApi.get("items")).toEqual(["a", "b", "c"]);
});

test("{{append}} helper adds array of elements to end", async () => {
    const script = `
[[start]]:
{{set "items" (array "a" "b")}}
{{append "items" (array "c" "d")}}
Done.
`;

    const { squiffyApi } = await initScript(script);
    expect(squiffyApi.get("items")).toEqual(["a", "b", "c", "d"]);
});

test("{{append}} helper creates array if variable doesn't exist", async () => {
    const script = `
[[start]]:
{{append "items" "first"}}
Done.
`;

    const { squiffyApi } = await initScript(script);
    expect(squiffyApi.get("items")).toEqual(["first"]);
});

test("{{prepend}} helper adds element to start of array", async () => {
    const script = `
[[start]]:
{{set "items" (array "b" "c")}}
{{prepend "items" "a"}}
Done.
`;

    const { squiffyApi } = await initScript(script);
    expect(squiffyApi.get("items")).toEqual(["a", "b", "c"]);
});

test("{{prepend}} helper adds array of elements to start", async () => {
    const script = `
[[start]]:
{{set "items" (array "c" "d")}}
{{prepend "items" (array "a" "b")}}
Done.
`;

    const { squiffyApi } = await initScript(script);
    expect(squiffyApi.get("items")).toEqual(["a", "b", "c", "d"]);
});

test("{{pop}} helper removes and returns first element", async () => {
    const script = `
[[start]]:
{{set "items" (array "first" "second" "third")}}
{{set "removed" (pop "items")}}
Done.
`;

    const { squiffyApi } = await initScript(script);
    expect(squiffyApi.get("removed")).toBe("first");
    expect(squiffyApi.get("items")).toEqual(["second", "third"]);
});

test("{{pop}} helper returns empty string for empty array", async () => {
    const script = `
[[start]]:
{{set "items" (array)}}
{{set "removed" (pop "items")}}
Done.
`;

    const { squiffyApi } = await initScript(script);
    expect(squiffyApi.get("removed")).toBe("");
    expect(squiffyApi.get("items")).toEqual([]);
});

test("{{remove}} helper removes first matching value from array", async () => {
    const script = `
[[start]]:
{{set "items" (array "a" "b" "c" "b" "d")}}
{{remove "items" "b"}}
Done.
`;

    const { squiffyApi } = await initScript(script);
    expect(squiffyApi.get("items")).toEqual(["a", "c", "b", "d"]);
});

test("{{remove}} helper does nothing if value not found", async () => {
    const script = `
[[start]]:
{{set "items" (array "a" "b" "c")}}
{{remove "items" "x"}}
Done.
`;

    const { squiffyApi } = await initScript(script);
    expect(squiffyApi.get("items")).toEqual(["a", "b", "c"]);
});

test("{{contains}} helper returns true when array contains value", async () => {
    const script = `
[[start]]:
{{set "items" (array "apple" "banana" "cherry")}}
{{#if (contains "items" "banana")}}Found banana!{{else}}Not found.{{/if}}
`;

    const { element } = await initScript(script);
    expect(element.textContent).toContain("Found banana!");
});

test("{{contains}} helper returns false when array doesn't contain value", async () => {
    const script = `
[[start]]:
{{set "items" (array "apple" "banana" "cherry")}}
{{#if (contains "items" "mango")}}Found mango!{{else}}Not found.{{/if}}
`;

    const { element } = await initScript(script);
    expect(element.textContent).toContain("Not found.");
});

test("{{contains}} helper works with inline array", async () => {
    const script = `
[[start]]:
{{#if (contains (array "a" "b" "c") "b")}}Found!{{else}}Not found.{{/if}}
`;

    const { element } = await initScript(script);
    expect(element.textContent).toContain("Found!");
});

test("{{length}} helper returns array length from variable", async () => {
    const script = `
[[start]]:
{{set "items" (array "a" "b" "c")}}
Length is {{length "items"}}.
`;

    const { element } = await initScript(script);
    expect(element.textContent).toContain("Length is 3.");
});

test("{{length}} helper returns 0 for empty array", async () => {
    const script = `
[[start]]:
{{set "items" (array)}}
Length is {{length "items"}}.
`;

    const { element } = await initScript(script);
    expect(element.textContent).toContain("Length is 0.");
});

test("{{length}} helper counts the values in an object", async () => {
    const script = `
[[start]]:
@set endings = { good: true, bad: true }
Found {{length "endings"}}, {{length endings}}{{#if (length "endings") = 2}}, all{{/if}}.
`;

    const { element } = await initScript(script, true);
    expect(element.textContent).toContain("Found 2, 2, all.");
});

test("{{length}} helper returns 0 for non-existent variable", async () => {
    const script = `
[[start]]:
Length is {{length "nonexistent"}}.
`;

    const { element } = await initScript(script);
    expect(element.textContent).toContain("Length is 0.");
});

test("{{length}} helper works with inline array", async () => {
    const script = `
[[start]]:
Length is {{length (array "x" "y")}}.
`;

    const { element } = await initScript(script);
    expect(element.textContent).toContain("Length is 2.");
});

// {{#each}} loops

test("{{#each}} lists an array, with @index, @first and {{else}}", async () => {
    const script = `
[[start]]:
@set gold = 3
{{set "inventory" (array "sword" "key" "lamp")}}
{{set "empty" (array)}}
A: {{#each inventory}}{{#unless @first}}, {{/unless}}{{@index}} {{this}}{{/each}}.
B: {{#each empty}}{{this}}{{else}}nothing{{/each}}.
`;

    const { element } = await initScript(script);
    expect(element.textContent).toContain("A: 0 sword, 1 key, 2 lamp.");
    expect(element.textContent).toContain("B: nothing.");
});

// {{#join}} as a block (#525)

test("{{#join}} shows its text for each item, with separators between them", async () => {
    const script = `
[[start]]:
@set gold = 3
@set bag = ["lamp", "key", "rope"]
@set two = ["lamp", "key"]
@set one = ["lamp"]
@set empty = []
A: {{#join bag ", " " and "}}the {{this}}{{/join}}.
B: {{#join two ", " " and "}}the {{this}}{{/join}}.
C: {{#join one ", " " and "}}the {{this}}{{/join}}.
D: {{#join empty ", " " and "}}the {{this}}{{else}}nothing{{/join}}.
E: {{#join empty}}the {{this}}{{/join}}.
F: {{#join bag}}{{this}}{{/join}}.
G: {{#join bag " / "}}{{@index}}{{#if @first}}F{{/if}}{{#if @last}}L{{/if}}{{/join}}.
H: {{#join bag "; " as |item i|}}{{i}}={{item}}{{/join}}.
I: {{#join two}}{{this}} {{gold}} {{../gold}}{{/join}}.
J: {{#join bag " < " " & "}}{{this}}{{/join}}.
K: {{join bag ", " " and "}}.
`;

    const { element } = await initScript(script, true);
    const text = element.textContent;
    expect(text).toContain("A: the lamp, the key and the rope.");
    expect(text).toContain("B: the lamp and the key.");
    expect(text).toContain("C: the lamp.");
    expect(text).toContain("D: nothing.");
    expect(text).toContain("E: .");
    expect(text).toContain("F: lamp, key, rope.");
    expect(text).toContain("G: 0F / 1 / 2L.");
    expect(text).toContain("H: 0=lamp; 1=key; 2=rope.");
    expect(text).toContain("I: lamp 3 3, key 3 3.");
    expect(text).toContain("J: lamp < key & rope.");
    expect(text).toContain("K: lamp, key and rope.");
});

test("{{#join}} can list links, and items that are objects", async () => {
    const script = `
[[start]]:
@set ways = ["north", "south"]
@set people = [{"who": "man", "as": "a man"}, {"who": "woman", "as": "a woman"}]
I can see {{#join people ", " " and "}}{{passage this.who text=this.as}}{{/join}}.

Change to {{#join ways ", " " or "}}the [[{{this}}]](change, to = "{{this}}"){{/join}}.

[man]:
He nods.

[woman]:
She waves.

[[change]]:
You go {{to}}.
`;

    const { squiffyApi, element } = await initScript(script, true);
    expect(element.textContent).toContain("I can see a man and a woman.");
    expect(element.textContent).toContain("Change to the north or the south.");
    await squiffyApi.clickLink(findLink(element, "passage", "a woman"));
    expect(element.textContent).toContain("She waves.");
    await squiffyApi.clickLink(findLink(element, "section", "south"));
    expect(element.textContent).toContain("You go south.");
});

test("{{#join}} reports a value that isn't a list", async () => {
    const { element } = await initScript("[[start]]:\n{{#join \"bag\"}}{{this}}{{/join}}");
    expect(element.querySelector(".squiffy-error")?.textContent).toContain("\"join\" needs a list, but was given the text \"bag\"");
});

test("Attributes can be read inside {{#each}}", async () => {
    const script = `
[[start]]:
@set gold = 3
{{set "inventory" (array "sword" "key")}}
A: {{#each inventory}}{{this}} {{gold}}; {{/each}}
B: {{#each inventory}}{{../gold}}{{/each}}
C: {{#each inventory}}{{#if gold > 2 and this = "key"}}yes{{/if}}{{/each}}
D: {{#each inventory}}{{inc "gold"}}{{/each}}{{gold}}
`;

    const { element } = await initScript(script, true);
    expect(element.textContent).toContain("A: sword 3; key 3;");
    expect(element.textContent).toContain("B: 33");
    expect(element.textContent).toContain("C: yes");
    expect(element.textContent).toContain("D: 5");
});

test("Links inside {{#each}} can use the item in their text and setters", async () => {
    const script = `
[[start]]:
@set gold = 3
{{set "inventory" (array "sword" "key")}}
{{#each inventory}}
- [[Drop the {{this}}]](drop, item = "{{this}}", gold += 1)
- [Look at the {{this}}](look, looking = "{{this}}")
{{/each}}

[look]:
You look at the {{looking}}.

[[drop]]:
You dropped the {{item}}, and have {{gold}} gold.
`;

    const { squiffyApi, element } = await initScript(script, true);
    expect(findLink(element, "section", "Drop the sword")).toBeDefined();

    await squiffyApi.clickLink(findLink(element, "passage", "Look at the sword"));
    expect(element.textContent).toContain("You look at the sword.");

    await squiffyApi.clickLink(findLink(element, "section", "Drop the key"));
    expect(squiffyApi.get("item")).toBe("key");
    expect(element.textContent).toContain("You dropped the key, and have 4 gold.");
});

test("A link's text can show an attribute", async () => {
    const script = `
[[start]]:
@set gold = 3
[[Spend {{gold}} gold]](shop)

[[shop]]:
Spent.
`;

    const { element } = await initScript(script, true);
    expect(findLink(element, "section", "Spend 3 gold")).toBeDefined();
});

test("Names every object has, like valueOf, aren't attributes", async () => {
    const script = `
[[start]]:
{{#if constructor}}yes{{else}}no{{/if}}
`;

    const { squiffyApi, element } = await initScript(script);
    expect(element.textContent).toContain("no");
    expect(squiffyApi.get("valueOf")).toBeNull();
});

test("Array helpers work together for game round tracking", async () => {
    const script = `
[[start]]:
{{set "rounds" (array "Round A" "Round B" "Round C")}}
{{set "played" (pop "rounds")}}
Played: {{played}}. Remaining: {{length "rounds"}}.
{{#if (gt (length "rounds") 0)}}More rounds available.{{else}}No more rounds.{{/if}}
`;

    const { squiffyApi, element } = await initScript(script);
    expect(squiffyApi.get("played")).toBe("Round A");
    expect(squiffyApi.get("rounds")).toEqual(["Round B", "Round C"]);
    expect(element.textContent).toContain("Played: Round A.");
    expect(element.textContent).toContain("Remaining: 2.");
    expect(element.textContent).toContain("More rounds available.");
});

test("{{remove}} helper with value from subexpression", async () => {
    const script = `
[[start]]:
{{set "rounds" (array "General Knowledge" "Science" "Mystery")}}
{{set "current" "Science"}}
{{remove "rounds" current}}
Done.
`;

    const { squiffyApi } = await initScript(script);
    expect(squiffyApi.get("rounds")).toEqual(["General Knowledge", "Mystery"]);
});

// Template error handling tests

test("Template error displays error message instead of failing silently", async () => {
    const script = "{{invalid * syntax}}";

    const { element } = await initBrokenText(script);

    // Should display an error message
    const errorDiv = element.querySelector(".squiffy-error");
    expect(errorDiv).not.toBeNull();
    expect(errorDiv?.textContent).toContain("Template error:");
});

test("Template error preserves monospace styling", async () => {
    const script = "{{broken (expression}}";

    const { element } = await initBrokenText(script);

    const errorDiv = element.querySelector(".squiffy-error") as HTMLElement;
    expect(errorDiv).not.toBeNull();
    expect(errorDiv.style.fontFamily).toBe("monospace");
    expect(errorDiv.style.whiteSpace).toBe("pre-wrap");
});
// Infix expressions in {{#if}} / {{#unless}}

test("Infix comparisons in {{#if}}", async () => {
    const script = `@set gender = male
@set score = 150
@set has_key = true

{{#if gender = "male"}}Male.{{/if}}
{{#if score > 100 and has_key}}High score with key.{{else}}No.{{/if}}
{{#if score < 100}}Low.{{else if score >= 150}}At least 150.{{else}}Medium.{{/if}}
{{#unless score != 150}}Exactly 150.{{/unless}}
{{#if not gender = "female"}}Not female.{{/if}}`;

    const { element } = await initScript(script);
    const output = getSectionContent(element, "_default");
    expect(output).toBe("Male.\nHigh score with key.\nAt least 150.\nExactly 150.\nNot female.");
});

test("Infix expressions combine with existing helpers", async () => {
    const script = `
[[start]]:
@set count = 1
{{#if not (seen "other") or count >= 3}}Not seen other.{{else}}Seen other.{{/if}}
{{#if (at "start") && !(seen "other")}}At start.{{/if}}
`;

    const { element } = await initScript(script);
    const output = getSectionContent(element, "start");
    expect(output).toBe("Not seen other.\nAt start.");
});

test("Malformed infix expression shows a template error", async () => {
    const script = "{{#if score >}}Yes{{/if}}";

    const { element } = await initBrokenText(script);
    const errorDiv = element.querySelector(".squiffy-error");
    expect(errorDiv?.textContent).toContain("Invalid condition \"score >\": expected a value after '>'");
});

test("Custom helpers can be registered in @ui", async () => {
    const script = `
@ui
    squiffy.registerHelper("shout", (text) => text.toUpperCase() + "!");
    squiffy.registerHelper("bold", (text) => new squiffy.SafeString("<b>" + text + "</b>"));
---

{{shout "hello"}} {{bold "world"}} {{shout "<i>"}}
`;

    const { element } = await initScript(script);
    const section = element.querySelector("[data-source='[[_default]]']");
    expect(section?.textContent).toBe("HELLO! world <I>!");
    expect(section?.querySelector("b")?.textContent).toBe("world");
    expect(section?.querySelector("i")).toBeNull();
});

test("A story's own helper is called on its own, even with an attribute of the same name", async () => {
    const script = `
@ui
    squiffy.registerHelper("greeting", () => "from the helper");
---

@set greeting = "from the attribute"
{{greeting}}
`;

    const { element } = await initScript(script);
    expect(element.textContent).toContain("from the helper");
});

// {{goto}} (#375)

test("{{goto}} goes to another section after showing this one", async () => {
    const script = `
[[start]]:
@set health = 1
Start. [[fight]]

[[fight]]:
@set health = 0
You fight.
{{#if health <= 0}}{{goto "death"}}{{else}}You win. [[win]]{{/if}}

[[death]]:
You died.

[[win]]:
Won.
`;
    const { squiffyApi, element } = await initScript(script, true);
    await squiffyApi.clickLink(findLink(element, "section", "fight"));

    expect(squiffyApi.get("_section")).toBe("death");
    expect(visibleText(element)).toBe("Start. fight You fight. You died.");
    expect(element.innerHTML).not.toContain("You win.");
});

test("{{goto}} isn't followed when its {{#if}} is false", async () => {
    const script = `
[[start]]:
@set health = 5
{{#if health <= 0}}{{goto "death"}}{{/if}}Alive.

[[death]]:
You died.
`;
    const { squiffyApi, element } = await initScript(script, true);
    expect(squiffyApi.get("_section")).toBe("start");
    expect(visibleText(element)).toBe("Alive.");
});

test("{{goto}} in the start section", async () => {
    const { squiffyApi, element } = await initScript(`Intro.{{goto "next"}}

[[next]]:
Next.`);
    expect(squiffyApi.get("_section")).toBe("next");
    expect(visibleText(element)).toBe("Intro. Next.");
});

test("{{goto}} with an expression, e.g. to go somewhere at random", async () => {
    const script = `
{{goto (random (array "a" "b"))}}

[[a]]:
A.

[[b]]:
B.
`;
    const { squiffyApi } = await initScript(script);
    expect(["a", "b"]).toContain(squiffyApi.get("_section"));
});

test("{{goto}} in a passage", async () => {
    const script = `
[[start]]:
Start. [open]

[open]:
@set opened
The door opens.{{goto "outside"}}

[[outside]]:
Outside.
`;
    const { squiffyApi, element } = await initScript(script);
    await squiffyApi.clickLink(findLink(element, "passage", "open"));
    expect(squiffyApi.get("_section")).toBe("outside");
    expect(visibleText(element)).toContain("The door opens. Outside.");
    expect(squiffyApi.get("opened")).toBe(true);
});

test("Only the first {{goto}} counts", async () => {
    const script = `
{{goto "a"}}{{goto "b"}}

[[a]]:
A.

[[b]]:
B.
`;
    const { squiffyApi } = await initScript(script);
    expect(squiffyApi.get("_section")).toBe("a");
});

test("{{goto}} to a section that doesn't exist shows an error", async () => {
    const { squiffyApi, element } = await initScript(`@set where = nowhere
Start.{{goto where}}`);
    expect(squiffyApi.get("_section")).toBe("_default");
    expect(element.querySelector(".squiffy-error")?.textContent).toContain("there is no section called \"nowhere\"");
});

test("A link to a section that doesn't exist leaves the player where they were", async () => {
    // As in Squiffy 5 stories with a typo in a link (#643): the section's passage links still work
    const { squiffyApi, element } = await initScript(`Start. [[Nowhere]](nowhere) [a passage]

[a passage]:
The passage.`);
    await squiffyApi.clickLink(findLink(element, "section", "Nowhere"));
    expect(squiffyApi.get("_section")).toBe("_default");
    await squiffyApi.clickLink(findLink(element, "passage", "a passage"));
    expect(element.textContent).toContain("The passage.");
});

test("A link to a section or passage that doesn't exist isn't a turn, and says so (#704)", async () => {
    const { squiffyApi, element } = await initScript(`Start. [[Nowhere]](nowhere, score=5) [Not here] [a passage]

[a passage]:
The passage.`);
    const broken: unknown[] = [];
    squiffyApi.on("brokenLink", e => broken.push(e));
    expect(await squiffyApi.clickLink(findLink(element, "section", "Nowhere"))).toBe(false);
    expect(await squiffyApi.clickLink(findLink(element, "passage", "Not here"))).toBe(false);
    expect(squiffyApi.get("turns")).toBe(0);
    expect(squiffyApi.get("score")).toBeNull();
    expect(broken).toEqual([{ linkType: "section", name: "nowhere" }, { linkType: "passage", name: "Not here" }]);
    // The passage link can still be clicked, if the passage is added later
    expect(findLink(element, "passage", "Not here").classList.contains("disabled")).toBe(false);
    await squiffyApi.clickLink(findLink(element, "passage", "a passage"));
    expect(squiffyApi.get("turns")).toBe(1);
});

test("A {{goto}} loop is stopped and reported", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const script = `
[[a]]:
A.{{goto "b"}}

[[b]]:
B.{{goto "a"}}
`;
    const { element } = await initScript(script);
    expect(element.querySelector(".squiffy-error")?.textContent).toContain("Is there a loop?");
    expect(errors).toHaveBeenCalled();
    errors.mockRestore();
});

test("Going back skips sections and passages that went somewhere else with {{goto}}", async () => {
    const script = `
[[start]]:
@set x = 1
Start. [[jump]] [open]

[open]:
@set x = 3
Open.{{goto "end"}}

[[jump]]:
@set x = 2
Jump.{{goto "end"}}

[[end]]:
End.
`;
    const { squiffyApi, element } = await initScript(script);
    let canGoBack: boolean | undefined;
    squiffyApi.on("canGoBackChanged", e => canGoBack = e.canGoBack);

    await squiffyApi.clickLink(findLink(element, "section", "jump"));
    expect(squiffyApi.get("_section")).toBe("end");
    expect(canGoBack).toBe(true);

    squiffyApi.goBack();
    expect(squiffyApi.get("_section")).toBe("start");
    expect(squiffyApi.get("x")).toBe(1);
    expect(visibleText(element)).toBe("Start. jump open");
    expect(canGoBack).toBe(false);

    await squiffyApi.clickLink(findLink(element, "passage", "open"));
    expect(squiffyApi.get("_section")).toBe("end");
    squiffyApi.goBack();
    expect(squiffyApi.get("_section")).toBe("start");
    expect(squiffyApi.get("x")).toBe(1);
    expect(findLink(element, "passage", "open", true)).toBeDefined();
});

test("Can't go back if the only earlier section went somewhere else with {{goto}}", async () => {
    const { squiffyApi } = await initScript(`Intro.{{goto "next"}}

[[next]]:
Next.`);
    let canGoBack = true;
    squiffyApi.on("canGoBackChanged", e => canGoBack = e.canGoBack);
    squiffyApi.goBack();
    expect(squiffyApi.get("_section")).toBe("next");
    expect(canGoBack).toBe(true); // unchanged: no event
});

test("Can't go back to a title that went on with {{goto ... after=}}, past a @clear", async () => {
    vi.useFakeTimers();
    try {
        const script = `
[[title]]:
The title.{{goto "first" after=3000}}

[[first]]:
@clear
First. [[second]]

[[second]]:
Second.
`;
        const { squiffyApi, element } = await initScript(script);
        let canGoBack: boolean | undefined;
        squiffyApi.on("canGoBackChanged", e => canGoBack = e.canGoBack);
        await vi.advanceTimersByTimeAsync(3000);
        expect(squiffyApi.get("_section")).toBe("first");
        expect(squiffyApi.canGoBack()).toBe(false);

        await squiffyApi.clickLink(findLink(element, "section", "second"));
        expect(squiffyApi.canGoBack()).toBe(true);
        squiffyApi.goBack();
        expect(squiffyApi.get("_section")).toBe("first");
        expect(squiffyApi.canGoBack()).toBe(false);
        expect(canGoBack).toBe(false);

        // Going back anyway stays where it is, rather than showing the title for good
        squiffyApi.goBack();
        expect(squiffyApi.get("_section")).toBe("first");
        expect(visibleText(element)).toBe("First. second");
    }
    finally {
        vi.useRealTimers();
    }
});

test("{{goto ... after=}} waits", async () => {
    vi.useFakeTimers();
    try {
        const script = `
[[start]]:
The lights go out.{{goto "darkness" after=3000}}

[[darkness]]:
Darkness.
`;
        const { squiffyApi, element } = await initScript(script);
        expect(squiffyApi.get("_section")).toBe("start");
        await vi.advanceTimersByTimeAsync(2999);
        expect(squiffyApi.get("_section")).toBe("start");
        await vi.advanceTimersByTimeAsync(1);
        expect(squiffyApi.get("_section")).toBe("darkness");
        expect(visibleText(element)).toBe("The lights go out. Darkness.");
    }
    finally {
        vi.useRealTimers();
    }
});

test.each([
    ["after=(delay * 1000)", 2000],
    ["after=delay * 1000 + 500", 2500],
    ['after="1.5s"', 1500],
    ['after="250ms"', 250],
    ["after=time", 3000],
])("{{goto ... %s}} waits for a delay worked out as the story runs (#451)", async (after, ms) => {
    vi.useFakeTimers();
    try {
        const script = `
[[start]]:
@set delay = 2
@set time = 3s
Waiting.{{goto "later" ${after}}}

[[later]]:
Later.
`;
        const { squiffyApi } = await initScript(script);
        await vi.advanceTimersByTimeAsync(ms - 1);
        expect(squiffyApi.get("_section")).toBe("start");
        await vi.advanceTimersByTimeAsync(1);
        expect(squiffyApi.get("_section")).toBe("later");
    }
    finally {
        vi.useRealTimers();
    }
});

test("{{goto ... after=}} with something that isn't a delay is an error", async () => {
    const { element } = await initScript("{{goto \"later\" after=\"soon\"}}\n\n[[later]]:\nLater.");
    expect(element.querySelector(".squiffy-error")?.textContent).toContain('after="3s"');
});

test("Following a link cancels a {{goto ... after=}}", async () => {
    vi.useFakeTimers();
    try {
        const script = `
[[start]]:
Quick! [[run]]{{goto "caught" after=3000}}

[[run]]:
You got away.

[[caught]]:
Caught.
`;
        const { squiffyApi, element } = await initScript(script);
        await squiffyApi.clickLink(findLink(element, "section", "run"));
        await vi.advanceTimersByTimeAsync(5000);
        expect(squiffyApi.get("_section")).toBe("run");
    }
    finally {
        vi.useRealTimers();
    }
});

test("Going back cancels a {{goto ... after=}}", async () => {
    vi.useFakeTimers();
    try {
        const script = `
[[start]]:
Start. [[wait]]

[[wait]]:
Waiting.{{goto "later" after=3000}}

[[later]]:
Later.
`;
        const { squiffyApi, element } = await initScript(script);
        await squiffyApi.clickLink(findLink(element, "section", "wait"));
        squiffyApi.goBack();
        expect(squiffyApi.get("_section")).toBe("start");
        await vi.advanceTimersByTimeAsync(5000);
        expect(squiffyApi.get("_section")).toBe("start");
    }
    finally {
        vi.useRealTimers();
    }
});

test("Loading a story saved during a {{goto ... after=}} carries on waiting", async () => {
    vi.useFakeTimers();
    try {
        const script = `
[[start]]:
Waiting.{{goto "later" after=3000}}

[[later]]:
Later.
`;
        const element = document.getElementById("squiffy")!;
        const { story } = await compile(script);
        const first = await init({ element, story });
        await first.begin();
        expect(first.get("_section")).toBe("start");

        element.innerHTML = "";
        const second = await init({ element, story });
        await second.begin();
        expect(second.get("_section")).toBe("start");
        await vi.advanceTimersByTimeAsync(3000);
        expect(second.get("_section")).toBe("later");
    }
    finally {
        vi.useRealTimers();
    }
});

test("{{goto}} in the master section, leaving out the section it goes to", async () => {
    const script = `
[[]]:
{{#if health <= 0 and not (at "death")}}{{goto "death"}}{{/if}}

[[start]]:
@set health = 1
Start. [[Fight]](fight, health -= 1)

[[fight]]:
Ouch.

[[death]]:
You died.
`;
    const { squiffyApi, element } = await initScript(script, true);
    await squiffyApi.clickLink(findLink(element, "section", "Fight"));
    expect(squiffyApi.get("_section")).toBe("death");
    expect(element.querySelector(".squiffy-error")).toBeNull();
});

// Visit counts and the story-wide turn count (#377)

test("{{visits}} counts visits to sections and passages", async () => {
    const script = `
[[start]]:
Start. [look] [[cave]]

[look]:
You look. Looked {{visits "look"}} times.

[[cave]]:
Cave visit {{visits "cave"}}. Start {{visits "start"}}, nowhere {{visits "nowhere"}}. [[start]]
`;
    const { squiffyApi, element } = await initScript(script);
    expect(squiffyApi.get("_visits")).toEqual({ start: 1 });

    await squiffyApi.clickLink(findLink(element, "passage", "look"));
    expect(visibleText(element)).toContain("Looked 1 times.");

    await squiffyApi.clickLink(findLink(element, "section", "cave"));
    expect(visibleText(element)).toContain("Cave visit 1. Start 1, nowhere 0.");

    await squiffyApi.clickLink(findLink(element, "section", "start", true));
    await squiffyApi.clickLink(findLink(element, "passage", "look", true));
    expect(visibleText(element)).toContain("Looked 2 times.");
    await squiffyApi.clickLink(findLink(element, "section", "cave", true));
    expect(visibleText(element)).toContain("Cave visit 2. Start 2, nowhere 0.");
});

test("{{lastvisited}} says how many turns ago a section or passage was visited (#540)", async () => {
    const script = `
[[start]]:
Start. [look] [[cave]]

[look]:
You look.

[[cave]]:
Cave {{lastvisited "cave"}}, start {{lastvisited "start"}}, look {{lastvisited "look"}}, lake {{lastvisited "lake"}}. [[lake]]

[[lake]]:
Lake. Cave {{lastvisited "cave"}}. [[start]]
`;
    const { squiffyApi, element } = await initScript(script);
    await squiffyApi.clickLink(findLink(element, "passage", "look"));
    await squiffyApi.clickLink(findLink(element, "section", "cave"));
    expect(visibleText(element)).toContain("Cave 0, start 2, look 1, lake -1.");
    await squiffyApi.clickLink(findLink(element, "section", "lake"));
    expect(visibleText(element)).toContain("Lake. Cave 1.");
});

for (const expressions of [false, true]) {
    test(`{{visits}} works in conditions${expressions ? " in a story with a squiffy.json" : ""}`, async () => {
        const script = `
[[start]]:
[[cave]]

[[cave]]:
{{#if (visits "cave") > 1}}Back again.{{else}}A new cave.{{/if}} [[start]]
`;
        const { squiffyApi, element } = await initScript(script, expressions);
        await squiffyApi.clickLink(findLink(element, "section", "cave"));
        expect(visibleText(element)).toContain("A new cave.");
        await squiffyApi.clickLink(findLink(element, "section", "start", true));
        await squiffyApi.clickLink(findLink(element, "section", "cave", true));
        expect(visibleText(element)).toContain("Back again.");
    });
}

test("squiffy.story.visits() in JS", async () => {
    // Note: the 4-space indent on the JS lines is the squiffy JS syntax - don't trim it!
    const script = `Click [a] then [check].

[a]:
Passage a.

[check]:
    squiffy.set("visits_a", squiffy.story.visits("a"));
    squiffy.set("visits_b", squiffy.story.visits("b"));
Checked.`;
    const { squiffyApi, element } = await initScript(script);
    await squiffyApi.clickLink(findLink(element, "passage", "a"));
    await squiffyApi.clickLink(findLink(element, "passage", "check"));
    expect(squiffyApi.get("visits_a")).toBe(1);
    expect(squiffyApi.get("visits_b")).toBe(0);
});

test("turns counts every section and passage link clicked, across sections", async () => {
    const script = `
[[start]]:
Turn {{turns}}. [a] [b] [[next]]

[a]:
A at turn {{turns}}, section turn {{_turncount}}.

[b]:
B.

[[next]]:
Next at turn {{turns}}. [c]

[c]:
C at turn {{turns}}, section turn {{_turncount}}.
`;
    const { squiffyApi, element } = await initScript(script);
    expect(visibleText(element)).toContain("Turn 0.");
    await squiffyApi.clickLink(findLink(element, "passage", "a"));
    expect(visibleText(element)).toContain("A at turn 1, section turn 1.");
    await squiffyApi.clickLink(findLink(element, "passage", "b"));
    await squiffyApi.clickLink(findLink(element, "section", "next"));
    expect(visibleText(element)).toContain("Next at turn 3.");
    await squiffyApi.clickLink(findLink(element, "passage", "c"));
    expect(visibleText(element)).toContain("C at turn 4, section turn 1.");
    expect(squiffyApi.get("turns")).toBe(4);
});

test("turns works in conditions", async () => {
    const script = `
[[start]]:
[a] [b] [c]

[a]:
A.

[b]:
B.

[c]:
{{#if turns > 2}}Late.{{else}}Early.{{/if}}
`;
    const { squiffyApi, element } = await initScript(script, true);
    await squiffyApi.clickLink(findLink(element, "passage", "a"));
    await squiffyApi.clickLink(findLink(element, "passage", "b"));
    await squiffyApi.clickLink(findLink(element, "passage", "c"));
    expect(visibleText(element)).toContain("Late.");
});

test("{{goto}} counts as a visit but not a turn", async () => {
    const script = `
[[start]]:
[[fight]]

[[fight]]:
{{goto "death"}}

[[death]]:
Died at turn {{turns}}, visit {{visits "death"}}.
`;
    const { squiffyApi, element } = await initScript(script);
    await squiffyApi.clickLink(findLink(element, "section", "fight"));
    expect(squiffyApi.get("_section")).toBe("death");
    expect(visibleText(element)).toContain("Died at turn 1, visit 1.");
    expect(squiffyApi.get("_visits")).toEqual({ start: 1, fight: 1, death: 1 });
});

test("Going back undoes visit counts and turns", async () => {
    const script = `
[[start]]:
[a] [[next]]

[a]:
A.

[[next]]:
Next.
`;
    const { squiffyApi, element } = await initScript(script);
    await squiffyApi.clickLink(findLink(element, "passage", "a"));
    await squiffyApi.clickLink(findLink(element, "section", "next"));
    expect(squiffyApi.get("turns")).toBe(2);
    expect(squiffyApi.get("_visits")).toEqual({ start: 1, a: 1, next: 1 });

    squiffyApi.goBack();
    expect(squiffyApi.get("turns")).toBe(1);
    expect(squiffyApi.get("_visits")).toEqual({ start: 1, a: 1 });

    squiffyApi.goBack();
    expect(squiffyApi.get("turns")).toBe(0);
    expect(squiffyApi.get("_visits")).toEqual({ start: 1 });

    await squiffyApi.clickLink(findLink(element, "passage", "a", true));
    expect(squiffyApi.get("_visits")).toEqual({ start: 1, a: 1 });
});

test("A save from before visit counts treats each seen section or passage as visited once", async () => {
    const script = `
[[start]]:
Start {{visits "start"}}, cave {{visits "cave"}}, lake {{visits "lake"}}, turns {{turns}}.
`;
    const storyId = "00000000-0000-0000-0000-000000000000";
    localStorage[`${storyId}-_seen_sections`] = JSON.stringify(["start", "cave"]);

    const element = document.getElementById("squiffy")!;
    const compileResult = await compile(script, "old-save.squiffy");
    const squiffyApi = await init({ element, story: compileResult.story, persist: true, storyId });
    await squiffyApi.begin();

    // Going to start makes it the second visit
    expect(visibleText(element)).toContain("Start 2, cave 1, lake 0, turns 0.");
    expect(squiffyApi.get("_visits")).toEqual({ start: 2 });

    localStorage.clear();
});


test("previous and previous_section say where the player was before (#56)", async () => {
    const script = `
[[start]]:
Start, previous "{{previous}}". [a] [b] [[cave]]

[a]:
A after {{previous}}.

[b]:
B after {{previous}}.

[[cave]]:
Cave after {{previous}}, from section {{previous_section}}. [c]

[c]:
C after {{previous}}, from section {{previous_section}}.
`;
    const { squiffyApi, element } = await initScript(script);
    expect(visibleText(element)).toContain("Start, previous \"\".");
    expect(squiffyApi.get("previous")).toBeNull();
    await squiffyApi.clickLink(findLink(element, "passage", "a"));
    expect(visibleText(element)).toContain("A after start.");
    await squiffyApi.clickLink(findLink(element, "passage", "b"));
    expect(visibleText(element)).toContain("B after a.");
    await squiffyApi.clickLink(findLink(element, "section", "cave"));
    expect(visibleText(element)).toContain("Cave after b, from section start.");
    await squiffyApi.clickLink(findLink(element, "passage", "c"));
    expect(visibleText(element)).toContain("C after cave, from section start.");
});

test("previous works in conditions", async () => {
    const script = `
[[start]]:
[[river]] [[forest]]

[[river]]:
[[cave]]

[[forest]]:
[[cave]]

[[cave]]:
{{#if previous_section = "river"}}You squeeze out of the water.{{else}}You step in from the trees.{{/if}}
`;
    const { squiffyApi, element } = await initScript(script, true);
    await squiffyApi.clickLink(findLink(element, "section", "river"));
    await squiffyApi.clickLink(findLink(element, "section", "cave"));
    expect(visibleText(element)).toContain("You squeeze out of the water.");
});

test("A section reached with {{goto}} has the section before it as previous", async () => {
    const script = `
[[start]]:
[[fight]]

[[fight]]:
{{goto "death"}}

[[death]]:
Died after {{previous}}.
`;
    const { squiffyApi, element } = await initScript(script);
    await squiffyApi.clickLink(findLink(element, "section", "fight"));
    expect(visibleText(element)).toContain("Died after fight.");
    expect(squiffyApi.get("previous_section")).toBe("fight");
});

test("Going back undoes previous and previous_section", async () => {
    const script = `
[[start]]:
[a] [[next]]

[a]:
A.

[[next]]:
Next.
`;
    const { squiffyApi, element } = await initScript(script);
    await squiffyApi.clickLink(findLink(element, "passage", "a"));
    await squiffyApi.clickLink(findLink(element, "section", "next"));
    expect(squiffyApi.get("previous")).toBe("a");
    expect(squiffyApi.get("previous_section")).toBe("start");

    squiffyApi.goBack();
    expect(squiffyApi.get("previous")).toBe("start");
    expect(squiffyApi.get("previous_section")).toBeNull();

    squiffyApi.goBack();
    expect(squiffyApi.get("previous")).toBeNull();
});

test("squiffy.ui.afterWrite runs once the text and its {{...}} are on the page", async () => {
    // https://github.com/textadventures/squiffy/issues/106
    // Note: the 4-space indent on the JS lines is the squiffy JS syntax - don't trim it!
    const script = `
[[start]]:
@set n = 5
    set("order", "before");
    squiffy.ui.afterWrite(() => {
        set("shown", document.getElementById("count").textContent);
        set("order", get("order") + ",after");
    });
    set("order", get("order") + ",js");
Count: <span id="count">{{n}}</span> [a] [[next]]

[a]:
    squiffy.ui.afterWrite(() => set("passage_shown", document.getElementById("passage").textContent));
<span id="passage">{{n}} again</span>

[[next]]:
Next.
`;
    const { squiffyApi, element } = await initScript(script);
    expect(squiffyApi.get("shown")).toBe("5");
    expect(squiffyApi.get("order")).toBe("before,js,after");

    await squiffyApi.clickLink(findLink(element, "passage", "a"));
    expect(squiffyApi.get("passage_shown")).toBe("5 again");

    // What an afterWrite function changes is part of the turn, so going back undoes it
    squiffyApi.goBack();
    expect(squiffyApi.get("passage_shown")).toBeNull();
    expect(squiffyApi.get("shown")).toBe("5");
});

test("squiffy.story.go() in squiffy.ui.afterWrite goes there once the section has finished", async () => {
    // https://github.com/textadventures/squiffy/issues/106
    // Note: the 4-space indent on the JS lines is the squiffy JS syntax - don't trim it!
    const script = `
[[start]]:
@set x = 1
Start. [[next]]

[[next]]:
@set x = 2
    squiffy.ui.afterWrite(() => squiffy.story.go("other"));
    squiffy.ui.afterWrite(() => set("ran", true));
Next.

[[other]]:
@set x = 3
Other.
`;
    const { squiffyApi, element } = await initScript(script);
    await squiffyApi.clickLink(findLink(element, "section", "next"));
    expect(squiffyApi.get("_section")).toBe("other");
    expect(squiffyApi.get("ran")).toBe(true);
    expect(visibleText(element)).toBe("Start. next Next. Other.");

    // Going back steps back through both sections, as with {{goto}}
    squiffyApi.goBack();
    expect(squiffyApi.get("_section")).toBe("start");
    expect(squiffyApi.get("x")).toBe(1);
    expect(visibleText(element)).toBe("Start. next");
});

// Number, text and conditional helpers (#446)
test.each([
    ["{{set \"x\" (round 2.5)}}", 3],
    ["{{set \"x\" (round -2.5)}}", -2],
    ["{{set \"x\" (round 1.005 2)}}", 1.01],
    ["{{set \"x\" (round 1234 -2)}}", 1200],
    ["{{set \"x\" (round \"2.4\")}}", 2],
    ["{{set \"x\" (floor 2.7)}}", 2],
    ["{{set \"x\" (ceil 2.1)}}", 3],
    ["{{set \"x\" (abs -4)}}", 4],
    ["{{set \"x\" (min 3 1 2)}}", 1],
    ["{{set \"x\" (max 3 1 2)}}", 3],
    ["{{set \"x\" (max (array 4 9 2))}}", 9],
    ["{{set \"x\" (min 5)}}", 5],
    ["{{set \"x\" (upper \"Ann\")}}", "ANN"],
    ["{{set \"x\" (lower \"Ann\")}}", "ann"],
    ["{{set \"x\" (capitalise \"ann lee\")}}", "Ann lee"],
    ["{{set \"x\" (capitalize \"ann\")}}", "Ann"],
    ["{{set \"x\" (upper unsetattr)}}", ""],
    ["{{set \"x\" (upper 5)}}", "5"],
    ["{{set \"x\" (cond true \"a\" \"b\")}}", "a"],
    ["{{set \"x\" (cond 0 \"a\" \"b\")}}", "b"],
])("helper: %s", async (text, expected) => {
    const { squiffyApi } = await initScript(`[[start]]:\n${text}`);
    expect(squiffyApi.get("x")).toBe(expected);
});

test.each([
    ["{{= (round \"a\")}}", "\"round\" needs numbers, but was given \"a\""],
    ["{{= (round 1 2 3)}}", "\"round\" needs one or two values, but was given 3"],
    ["{{= (floor 1 2)}}", "\"floor\" needs one value, but was given 2"],
    ["{{= (max)}}", "\"max\" needs at least one value"],
    ["{{= (upper (array 1))}}", "\"upper\" needs text, but was given a list"],
    ["{{= (cond true 1)}}", "\"cond\" needs three values, but was given 2"],
])("helper error: %s", async (text, message) => {
    const { element } = await initScript(`[[start]]:\n${text}`);
    expect(element.querySelector(".squiffy-error")?.textContent).toContain(message);
});

// List helpers (#447)
test.each([
    ["{{set \"x\" (join (array \"a\" \"b\" \"c\"))}}", "a, b, c"],
    ["{{set \"x\" (join (array \"a\" \"b\" \"c\") \" / \")}}", "a / b / c"],
    ["{{set \"x\" (join (array \"a\" \"b\" \"c\") \", \" \" and \")}}", "a, b and c"],
    ["{{set \"x\" (join (array \"a\" \"b\") \", \" \" and \")}}", "a and b"],
    ["{{set \"x\" (join (array \"a\") \", \" \" and \")}}", "a"],
    ["{{set \"x\" (join unsetattr)}}", ""],
    ["{{set \"x\" (join (array 1 2) \"\")}}", "12"],
    ["{{set \"x\" (sort (array \"pear\" \"Apple\" \"item 10\" \"item 2\" 10 2))}}", [2, 10, "Apple", "item 2", "item 10", "pear"]],
    ["{{set \"x\" (slice (array 1 2 3 4) 1 3)}}", [2, 3]],
    ["{{set \"x\" (slice (array 1 2 3 4) 1)}}", [2, 3, 4]],
    ["{{set \"x\" (slice (array 1 2 3 4) -2)}}", [3, 4]],
    ["{{set \"x\" (slice \"hello\" 1 3)}}", "el"],
    ["{{set \"x\" (first (array 1 2 3))}}", 1],
    ["{{set \"x\" (last (array 1 2 3))}}", 3],
    ["{{set \"x\" (first (array))}}", ""],
    ["{{set \"x\" (indexof (array \"a\" \"b\") \"b\")}}", 1],
    ["{{set \"x\" (indexof (array \"a\" \"b\") \"c\")}}", -1],
    ["{{set \"x\" (indexof \"hello\" \"l\")}}", 2],
    ["{{set \"x\" (count (array \"a\" \"b\" \"a\") \"a\")}}", 2],
    ["{{set \"x\" (count \"banana\" \"an\")}}", 2],
    ["{{set \"x\" (range 1 5)}}", [1, 2, 3, 4, 5]],
    ["{{set \"x\" (range 3 1)}}", [3, 2, 1]],
    ["{{set \"x\" (range 0 0)}}", [0]],
])("list helper: %s", async (text, expected) => {
    const { squiffyApi } = await initScript(`[[start]]:\n${text}`);
    expect(squiffyApi.get("x")).toEqual(expected);
});

test.each([
    ["{{= (sort \"bag\")}}", "\"sort\" needs a list, but was given the text \"bag\". To use an attribute's list, leave out the quotes"],
    ["{{= (sort 5)}}", "\"sort\" needs a list, but was given 5"],
    ["{{= (slice (array 1))}}", "\"slice\" needs 2 to 3 values, but was given 1"],
    ["{{= (range 1 100000)}}", "\"range\" can make a list of up to 10,000 numbers, but was asked for 100000"],
    ["{{= (join (array (array 1)))}}", "\"join\" needs text, but was given a list"],
])("list helper error: %s", async (text, message) => {
    const { element } = await initScript(`[[start]]:\n${text}`);
    expect(element.querySelector(".squiffy-error")?.textContent).toContain(message);
});

test("list helpers with attributes, in expressions and loops (#447)", async () => {
    const script = `
[[start]]:
@set bag = ["rope", "lamp", "key"]
@set i = 1
@set n = 3
@set bag = (sort bag)
@set mixed = (shuffle bag)
You have {{join bag ", " " and "}}. First: {{first bag}}. Last: {{last bag}}. Item {{= i}}: {{= bag[i]}}.
{{#each (range 1 3)}}n{{this}} {{/each}}
{{#if (indexof bag "lamp") = 1}}Lamp second.{{/if}}
{{#if (count bag "rope") > 0}}Has rope.{{/if}}
Two: {{join (slice bag 0 2)}}.
Down: {{#each (range 0 (n - 1))}}n{{this}} {{/each}}. Second last: {{= bag[bag.length - 2]}}.
`;
    const { squiffyApi, element } = await initScript(script, true);
    expect(squiffyApi.get("bag")).toEqual(["key", "lamp", "rope"]);
    expect([...squiffyApi.get("mixed")].sort()).toEqual(["key", "lamp", "rope"]);
    expect(element.textContent).toContain("You have key, lamp and rope. First: key. Last: rope. Item 1: lamp.");
    expect(element.textContent).toContain("n1 n2 n3");
    expect(element.textContent).toContain("Lamp second.");
    expect(element.textContent).toContain("Has rope.");
    expect(element.textContent).toContain("Two: key, lamp.");
    expect(element.textContent).toContain("Down: n0 n1 n2 . Second last: lamp.");
});

// An attribute can have a helper's name: {{count}} on its own shows it, rather than calling
// the helper with no values (#447)
test.each(["count", "first", "min", "round", "upper", "cond"])("an attribute called %s", async (name) => {
    const { element } = await initScript(`[[start]]:\n@set ${name} = 3\nIt's {{${name}}}, then {{= ${name} + 1}}.`, true);
    expect(element.textContent).toContain("It's 3, then 4.");
});

test("contains, ? : and the new helpers in expressions (#446)", async () => {
    const script = `
[[start]]:
@set name = "Robin"
@set hp = 0
@set gold = 10
@set bag = ["lamp", "key"]
@set hero = { hp: 3 }
{{set "status" hp > 0 ? "alive" : "dead"}}
{{set "share" (round (gold / 3) 2)}}
{{set "shout" (upper name) + "!"}}
{{#if bag contains "key"}}Key.{{/if}}
{{#if not bag contains "rope"}}No rope.{{/if}}
{{#if name contains "ob"}}Ob.{{/if}}
{{#if hero contains "hp"}}Has hp.{{/if}}
{{#if unsetattr contains "x"}}Wrong.{{/if}}
{{#if (contains "bag" "lamp")}}Lamp.{{/if}}
Letters: {{= name.length}}. Items: {{= bag.length}}. {{= gold > 5 ? "Rich" : "Poor"}}.
Lower: {{= (lower name)["length"]}}. Abs: {{= (abs (-gold))}}. Max: {{max gold 3}}.
`;
    const { squiffyApi, element } = await initScript(script, true);
    expect(squiffyApi.get("status")).toBe("dead");
    expect(squiffyApi.get("share")).toBe(3.33);
    expect(squiffyApi.get("shout")).toBe("ROBIN!");
    expect(element.textContent).toContain("Key.");
    expect(element.textContent).toContain("No rope.");
    expect(element.textContent).toContain("Ob.");
    expect(element.textContent).toContain("Has hp.");
    expect(element.textContent).not.toContain("Wrong.");
    expect(element.textContent).toContain("Lamp.");
    expect(element.textContent).toContain("Letters: 5. Items: 2. Rich.");
    expect(element.textContent).toContain("Lower: 5. Abs: 10. Max: 10.");
});

// {{#every}} (#451)
describe("{{#every}}", () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    const everyText = (element: HTMLElement) =>
        [...element.querySelectorAll(".squiffy-every")].map(el => el.textContent);

    test("shows its text again every so often, replacing what it showed before", async () => {
        const { squiffyApi, element } = await initScript("@set n = 0\nTicks: {{#every 1000}}{{inc \"n\"}}{{n}}{{/every}}", true);
        expect(everyText(element)).toEqual([""]);
        await vi.advanceTimersByTimeAsync(999);
        expect(everyText(element)).toEqual([""]);
        await vi.advanceTimersByTimeAsync(1);
        expect(everyText(element)).toEqual(["1"]);
        await vi.advanceTimersByTimeAsync(2000);
        expect(everyText(element)).toEqual(["3"]);
        expect(squiffyApi.get("n")).toBe(3);
    });

    test("scrolls down to the new text once its first tick has filled it in", async () => {
        // The page is too short, when the section is written, to scroll down to where its text
        // starts, as the {{#every}} is empty until it ticks. Then it's taller.
        const { squiffyApi, element } = await initScript("[[start]]:\nStart. [[next]]\n\n[[next]]:\n{{#every 100 times=1}}\n\nA big box.\n\n{{/every}}", true);
        let pageHeight = 900;
        Object.defineProperty(window.HTMLElement.prototype, "scrollHeight", { configurable: true, get: () => 1000 });
        Object.defineProperty(document.documentElement, "scrollHeight", { configurable: true, get: () => pageHeight });
        Object.defineProperty(document.documentElement, "scrollTop", { configurable: true, get: () => 0 });
        const scrollTo = vi.fn();
        window.scrollTo = scrollTo;

        try {
            await squiffyApi.clickLink(findLink(element, "section", "next"));
            expect(scrollTo).toHaveBeenLastCalledWith({ top: 900 - window.innerHeight, behavior: "smooth" });

            pageHeight = 2000;
            await vi.advanceTimersByTimeAsync(100);
            expect(scrollTo).toHaveBeenLastCalledWith({ top: 1000, behavior: "smooth" });
        }
        finally {
            delete (window.HTMLElement.prototype as any).scrollHeight;
        }
    });

    test("append=true adds to what it showed, and times= stops it", async () => {
        const { element } = await initScript("{{#every 500 append=true times=3}}Drip. {{/every}}", true);
        await vi.advanceTimersByTimeAsync(5000);
        expect(everyText(element)).toEqual(["Drip. Drip. Drip. "]);
        expect(element.querySelector(".squiffy-every")!.hasAttribute("data-every-stopped")).toBe(true);
    });

    test("{{stop}} and {{goto}} in its text", async () => {
        const script = `
[[start]]:
@set fuse = 3
{{#every 1000}}{{dec "fuse"}}{{fuse}}...{{#if fuse <= 0}}{{stop}}{{goto "boom"}}{{/if}}{{/every}}

[[boom]]:
BOOM.
`;
        const { squiffyApi, element } = await initScript(script, true);
        await vi.advanceTimersByTimeAsync(2000);
        expect(squiffyApi.get("_section")).toBe("start");
        expect(everyText(element)).toEqual(["1..."]);
        await vi.advanceTimersByTimeAsync(1000);
        expect(squiffyApi.get("_section")).toBe("boom");
        expect(visibleText(element)).toBe("0... BOOM.");
        await vi.advanceTimersByTimeAsync(5000);
        expect(squiffyApi.get("fuse")).toBe(0);
    });

    test.each([
        ["delay * 100", 1000],
        ["\"1.5s\"", 1500],
        ["(delay * 100)", 1000],
    ])("{{#every %s}} works out its delay as the story runs", async (delay, ms) => {
        const { element } = await initScript(`@set delay = 10\n{{#every ${delay}}}Tick.{{/every}}`, true);
        await vi.advanceTimersByTimeAsync(ms - 1);
        expect(everyText(element)).toEqual([""]);
        await vi.advanceTimersByTimeAsync(1);
        expect(everyText(element)).toEqual(["Tick."]);
    });

    test("text with paragraphs is a block", async () => {
        const { element } = await initScript("{{#every 1000 times=1}}\n\nOne.\n\nTwo.\n\n{{/every}}", true);
        await vi.advanceTimersByTimeAsync(1000);
        const every = element.querySelector(".squiffy-every")!;
        expect(every.tagName).toBe("DIV");
        expect(every.querySelectorAll("p").length).toBe(2);
    });

    test("nested {{#every}}s each keep their own text", async () => {
        const { element } = await initScript("{{#every 1000 times=1}}Outer {{#every 500 times=2}}inner{{/every}}{{/every}}", true);
        await vi.advanceTimersByTimeAsync(1000);
        expect(everyText(element)).toEqual(["Outer ", ""]);
        await vi.advanceTimersByTimeAsync(500);
        expect(everyText(element)).toEqual(["Outer inner", "inner"]);
    });

    test("keeps going when a passage is shown, and stops when the player leaves the section", async () => {
        const script = `
[[start]]:
@set n = 0
{{#every 1000}}{{inc "n"}}{{/every}} [Look] [[Leave]](away)

[Look]:
You look.

[[away]]:
Away.
`;
        const { squiffyApi, element } = await initScript(script, true);
        await vi.advanceTimersByTimeAsync(1500);
        await squiffyApi.clickLink(findLink(element, "passage", "Look"));
        await vi.advanceTimersByTimeAsync(1500);
        expect(squiffyApi.get("n")).toBe(3);
        await squiffyApi.clickLink(findLink(element, "section", "Leave"));
        await vi.advanceTimersByTimeAsync(5000);
        expect(squiffyApi.get("n")).toBe(3);
    });

    test("going back undoes what its text changed", async () => {
        const script = `
[[start]]:
@set n = 0
[[Next]](next)

[[next]]:
{{#every 1000}}{{inc "n"}}{{n}}{{/every}}
`;
        const { squiffyApi, element } = await initScript(script, true);
        await squiffyApi.clickLink(findLink(element, "section", "Next"));
        await vi.advanceTimersByTimeAsync(3000);
        expect(squiffyApi.get("n")).toBe(3);
        squiffyApi.goBack();
        expect(squiffyApi.get("n")).toBe(0);
        await vi.advanceTimersByTimeAsync(3000);
        expect(squiffyApi.get("n")).toBe(0);
    });

    test("going back from a passage undoes the ticks since, and carries on", async () => {
        const script = `
[[start]]:
@set n = 0
{{#every 1000}}{{inc "n"}}{{/every}} [Look]

[Look]:
You look.
`;
        const { squiffyApi, element } = await initScript(script, true);
        await vi.advanceTimersByTimeAsync(2000);
        await squiffyApi.clickLink(findLink(element, "passage", "Look"));
        await vi.advanceTimersByTimeAsync(3000);
        expect(squiffyApi.get("n")).toBe(5);
        squiffyApi.goBack();
        expect(squiffyApi.get("n")).toBe(2);
        await vi.advanceTimersByTimeAsync(1000);
        expect(squiffyApi.get("n")).toBe(3);
    });

    test("a saved game carries on", async () => {
        const script = "@set n = 0\n{{#every 1000}}{{inc \"n\"}}{{n}}{{/every}}";
        const element = document.getElementById("squiffy")!;
        const { story } = await compile(script, undefined, true);
        const first = await init({ element, story });
        await first.begin();
        await vi.advanceTimersByTimeAsync(2000);
        first.dispose();

        element.innerHTML = "";
        const second = await init({ element, story });
        await second.begin();
        expect(everyText(element)).toEqual(["2"]);
        await vi.advanceTimersByTimeAsync(1000);
        expect(everyText(element)).toEqual(["3"]);
        expect(element.querySelector(".squiffy-every")!.getAttribute("data-every-count")).toBe("3");
    });

    test("keeps going after the story is edited, and stops when it's disposed", async () => {
        const script = "@set n = 0\nTicks: {{#every 1000}}{{inc \"n\"}}{{/every}}";
        const { squiffyApi } = await initScript(script, true);
        await vi.advanceTimersByTimeAsync(1000);
        const updated = await compile(script.replace("Ticks", "Tocks"), undefined, true);
        squiffyApi.update(updated.story);
        await vi.advanceTimersByTimeAsync(1000);
        expect(squiffyApi.get("n")).toBe(2);
        squiffyApi.dispose();
        await vi.advanceTimersByTimeAsync(3000);
        expect(squiffyApi.get("n")).toBe(2);
    });

    test.each([
        ["{{#every}}x{{/every}}", "how often"],
        ["{{#every 0}}x{{/every}}", "how often"],
        ["{{#every \"soon\"}}x{{/every}}", "not \"soon\""],
        ["{{#every 1000 times=0}}x{{/every}}", "times="],
    ])("%s is an error", async (script, message) => {
        const { element } = await initScript(script, true);
        expect(element.querySelector(".squiffy-error")?.textContent).toContain(message);
    });
});

describe('scroll: "element"', () => {
    // A story in a box 100px tall, whose text is 500px, as jsdom has no layout
    const boxedStory = (element: HTMLElement) => {
        element.style.overflowY = "auto";
        Object.defineProperty(element, "clientHeight", { value: 100 });
        Object.defineProperty(element, "scrollHeight", { value: 500 });
        const scrolls: ScrollToOptions[] = [];
        element.scrollTo = ((options: ScrollToOptions) => { scrolls.push(options); }) as typeof element.scrollTo;
        return scrolls;
    };

    // Where the text so far ends in the box, as the bottom of the output's children, with what's
    // in the box moving up as it scrolls
    const textEndsAt = (element: HTMLElement, bottom: () => number) => {
        vi.spyOn(window.Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
            const inBox = this !== element && element.contains(this);
            const top = inBox ? -element.scrollTop : 0;
            const b = top + (this.parentElement?.parentElement === element ? bottom() : 0);
            return { top, bottom: b, left: 0, right: 0, width: 0, height: b - top, x: 0, y: top, toJSON: () => ({}) };
        });
    };

    test("scrolls the story's own box, and not the page around it", async () => {
        const element = document.getElementById("squiffy")!;
        const scrolls = boxedStory(element);
        const scrollIntoView = vi.fn();
        window.Element.prototype.scrollIntoView = scrollIntoView;
        const windowScroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
        let bottom = 0;
        textEndsAt(element, () => bottom += 50);

        const { story } = await compile("[[start]]:\n[[Go on]](next)\n\n[[next]]:\nYou go on.\n\n[[Clear]](clear)\n\n[[clear]]:\n@clear\nA fresh page.");
        const squiffyApi = await init({ element, story, scroll: "element" });
        await squiffyApi.begin();
        scrolls.length = 0;

        await squiffyApi.clickLink(findLink(element, "section", "Go on"));
        expect(scrolls.length).toBeGreaterThan(0);

        scrolls.length = 0;
        await squiffyApi.clickLink(findLink(element, "section", "Clear"));
        expect(scrolls.length).toBeGreaterThan(0);

        expect(scrollIntoView).not.toHaveBeenCalled();
        expect(windowScroll).not.toHaveBeenCalled();
    });

    const goOn = async (textBottom: number, scrollTop = 0) => {
        const element = document.getElementById("squiffy")!;
        const scrolls = boxedStory(element);
        Object.defineProperty(element, "scrollTop", { value: scrollTop, configurable: true });
        let bottom = 0;
        textEndsAt(element, () => bottom);
        const { story } = await compile("[[start]]:\n[[Go on]](next)\n\n[[next]]:\nYou go on.");
        const squiffyApi = await init({ element, story, scroll: "element" });
        await squiffyApi.begin();
        scrolls.length = 0;
        bottom = textBottom;
        await squiffyApi.clickLink(findLink(element, "section", "Go on"));
        return scrolls;
    };

    test("scrolls down to where the new text starts, not past it", async () => {
        expect(await goOn(250)).toEqual([{ top: 250, behavior: "smooth" }]);
    });

    test("scrolls no further than the end of the box, its padding included", async () => {
        expect((await goOn(450)).at(-1)).toEqual({ top: 400, behavior: "smooth" });
    });

    test("doesn't scroll up to where the new text starts", async () => {
        expect(await goOn(250, 300)).toEqual([]);
    });
});

// The CLI's --play carries on from a saved game without beginning the story first, and the
// editor's preview begins at the section being edited
const helperStory = `
@ui
    window.uiRuns = (window.uiRuns || 0) + 1;
    squiffy.registerHelper("shout", (text) => text.toUpperCase() + "!");
---

{{shout "one"}} [[b]]

[[b]]:
{{shout "two"}} [[c]] [more]

[more]:
{{shout "more"}}

[[c]]:
{{shout "three"}}
`;

const initHelperStory = async () => {
    const compiled = await compile(helperStory);
    const element = document.getElementById("squiffy")!;
    element.innerHTML = "";
    const api = await init({ element, story: compiled.story, scroll: "element" });
    return { api, element };
};

test("@ui has run when the story begins at another section", async () => {
    const { api, element } = await initHelperStory();
    await api.begin({ section: "b", passage: "more" });
    expect(element.textContent).toContain("TWO!");
    expect(element.textContent).toContain("MORE!");
    expect((window as any).uiRuns).toBe(1);
});

test("@ui has run when a saved game is loaded before the story begins, and runs once", async () => {
    const first = await initHelperStory();
    await first.api.begin({ section: "b" });
    const save = JSON.parse(JSON.stringify(first.api.getSave()));
    expect((window as any).uiRuns).toBe(1);

    const { api, element } = await initHelperStory();
    expect(await api.loadSave(save)).toEqual({ success: true });
    expect((window as any).uiRuns).toBe(2);
    await api.clickLink(element.querySelector<HTMLElement>("a.squiffy-link[data-section='c']")!);
    expect(element.textContent).toContain("THREE!");
    expect(element.querySelector(".squiffy-error")).toBeNull();

    // Loading again doesn't run it again, but restarting does, as that resets the attributes
    await api.loadSave(save);
    expect((window as any).uiRuns).toBe(2);
    api.restart();
    await vi.waitFor(() => expect(element.textContent).toContain("ONE!"));
    expect((window as any).uiRuns).toBe(3);
});

describe("{{#once}} and {{#firsttime}}", () => {
    const lastSection = (element: HTMLElement) =>
        element.querySelector(".squiffy-output-section:last-child")!.textContent!.trim().replace(/\s+/g, " ");

    test("Shows its text the first time, and the {{else}} text after that", async () => {
        const script = `
[[room]]:
{{#once}}A bat flies out.{{else}}The cave is quiet.{{/once}} [[again]](room)
`;
        const { squiffyApi, element } = await initScript(script);
        expect(lastSection(element)).toBe("A bat flies out. again");
        await squiffyApi.clickLink(findLink(element, "section", "again", true));
        expect(lastSection(element)).toBe("The cave is quiet. again");
        await squiffyApi.clickLink(findLink(element, "section", "again", true));
        expect(lastSection(element)).toBe("The cave is quiet. again");
    });

    test("Shows nothing after the first time when there's no {{else}}", async () => {
        const script = `
[[room]]:
Dark.{{#once}} A bat flies out.{{/once}} [[again]](room)
`;
        const { squiffyApi, element } = await initScript(script);
        expect(lastSection(element)).toBe("Dark. A bat flies out. again");
        await squiffyApi.clickLink(findLink(element, "section", "again", true));
        expect(lastSection(element)).toBe("Dark. again");
    });

    test("Each one remembers for itself", async () => {
        const script = `
[[room]]:
{{#if lit}}{{#once}}Light!{{else}}Lit.{{/once}}{{else}}{{#once}}Dark!{{else}}Unlit.{{/once}}{{/if}} [[again]](room) [[light]](room, lit = true)
`;
        const { squiffyApi, element } = await initScript(script);
        expect(lastSection(element)).toBe("Dark! again light");
        await squiffyApi.clickLink(findLink(element, "section", "again", true));
        expect(lastSection(element)).toBe("Unlit. again light");
        await squiffyApi.clickLink(findLink(element, "section", "light", true));
        expect(lastSection(element)).toBe("Light! again light");
        await squiffyApi.clickLink(findLink(element, "section", "again", true));
        expect(lastSection(element)).toBe("Lit. again light");
    });

    test("Remembers in embedded text, wherever it's embedded", async () => {
        const script = `
[[one]]:
{{embed "bell"}} [[two]]

[[two]]:
{{embed "bell"}} [[one]]

[[bell]]:
A bell rings.{{#once}} You've never heard it before.{{/once}}
`;
        const { squiffyApi, element } = await initScript(script);
        expect(lastSection(element)).toBe("A bell rings. You've never heard it before. two");
        await squiffyApi.clickLink(findLink(element, "section", "two", true));
        expect(lastSection(element)).toBe("A bell rings. one");
    });

    test("The same text in two passages is remembered separately", async () => {
        const script = `
[[room]]:
[a] [b]

[a]:
A: {{#once}}new{{else}}old{{/once}}

[b]:
B: {{#once}}new{{else}}old{{/once}}
`;
        const { squiffyApi, element } = await initScript(script);
        await squiffyApi.clickLink(findLink(element, "passage", "a", true));
        await squiffyApi.clickLink(findLink(element, "passage", "b", true));
        expect(lastSection(element)).toBe("a bA: newB: new");
    });

    test("Ones with the same name share their memory", async () => {
        const script = `
[[one]]:
{{#once "warning"}}Mind the gap.{{/once}} [[two]]

[[two]]:
{{#once "warning"}}Mind the gap.{{else}}You mind it.{{/once}}
`;
        const { squiffyApi, element } = await initScript(script);
        expect(lastSection(element)).toBe("Mind the gap. two");
        await squiffyApi.clickLink(findLink(element, "section", "two", true));
        expect(lastSection(element)).toBe("You mind it.");
    });

    test("Going back undoes it", async () => {
        const script = `
[[start]]:
[[room]]

[[room]]:
{{#once}}A bat flies out.{{else}}The cave is quiet.{{/once}}
`;
        const { squiffyApi, element } = await initScript(script);
        await squiffyApi.clickLink(findLink(element, "section", "room", true));
        expect(lastSection(element)).toBe("A bat flies out.");
        squiffyApi.goBack();
        await squiffyApi.clickLink(findLink(element, "section", "room", true));
        expect(lastSection(element)).toBe("A bat flies out.");
    });

    test("Helpers inside it only run the first time", async () => {
        const script = `
[[room]]:
{{#once}}{{inc "bats"}}{{/once}}Bats: {{bats}} [[again]](room)
`;
        const { squiffyApi, element } = await initScript(script);
        await squiffyApi.clickLink(findLink(element, "section", "again", true));
        expect(lastSection(element)).toBe("Bats: 1 again");
    });

    test("firsttime is another name for it", async () => {
        const script = `
[[room]]:
{{#firsttime}}A bat flies out.{{else}}The cave is quiet.{{/firsttime}} [[again]](room)
`;
        const { squiffyApi, element } = await initScript(script);
        expect(lastSection(element)).toBe("A bat flies out. again");
        await squiffyApi.clickLink(findLink(element, "section", "again", true));
        expect(lastSection(element)).toBe("The cave is quiet. again");
    });
});

test("{{#animate}} around only a {{#label}}", async () => {
    const { element } = await initScript("{{#animate \"fadeIn\"}}{{#label \"x\"}}Hello{{/label}}{{/animate}}", true);
    expect(element.querySelector(".squiffy-error")).toBeNull();
    expect(element.querySelector(".squiffy-label-x")?.textContent).toBe("Hello");
});

test("{{#animate}} inside a {{#replace}} is shown", async () => {
    const script = `
[[start]]:
{{#label "x"}}[Go](p){{/label}}

[p]:
{{#replace "x"}}Replaced. {{#animate "fadeIn"}}Animated{{/animate}}{{/replace}}
`;
    const { squiffyApi, element } = await initScript(script, true);
    await squiffyApi.clickLink(findLink(element, "passage", "Go"));
    const animate = element.querySelector<HTMLElement>(".squiffy-label-x [data-name]")!;
    expect(animate.textContent).toBe("Animated");
}, 10000);

test("{{live}} with a section shows it again in the current section, and not in one the player has left", async () => {
    const script = `
[[start]]:
{{live "redo" section="shown"}} [Again] [[next]]

[Again]:
{{inc "redo"}}

[[shown]]:
Shown {{inc "count"}}{{count}}.

[[next]]:
Next. [More]

[More]:
{{inc "redo"}}
`;
    const { squiffyApi, element } = await initScript(script, true);
    const live = () => element.querySelector<HTMLElement>(".squiffy-live")!;
    expect(live().textContent).toContain("Shown 1.");
    await squiffyApi.clickLink(findLink(element, "passage", "Again"));
    await new Promise(resolve => setTimeout(resolve, 2500));
    expect(live().textContent).toContain("Shown 2.");
    await squiffyApi.clickLink(findLink(element, "section", "next"));
    await squiffyApi.clickLink(findLink(element, "passage", "More"));
    await new Promise(resolve => setTimeout(resolve, 2500));
    // Left as it was, without running its helpers again
    expect(live().textContent).toContain("Shown 2.");
    expect(squiffyApi.get("count")).toBe(2);
}, 15000);

test("text an {{#animate \"continue\"}} holds back can't be reached until it's shown", async () => {
    const script = `
[[start]]:
{{#animate "continue"}}Go on{{/animate}}

{{#animate "fadeIn" duration=10}}[[next]]{{/animate}}

[[next]]:
Done.
`;
    // begin() waits for the story's animations, which wait for the click
    const element = document.getElementById("squiffy")!;
    const { story } = await compile(script, undefined, true);
    const squiffyApi = await init({ element, story });
    const begun = squiffyApi.begin();
    await new Promise(resolve => setTimeout(resolve, 50));
    const cont = element.querySelector<HTMLElement>(".squiffy-continue")!;
    const held = findLink(element, "section", "next")!.closest<HTMLElement>("[data-name]")!;
    // Its link can't be reached with Tab, and a screen reader doesn't read it
    expect(held.hasAttribute("inert")).toBe(true);
    cont.click();
    await begun;
    expect(element.querySelector("[inert]")).toBeNull();
    expect(findLink(element, "section", "next")).toBeTruthy();
});

describe("{{#animate}} times", () => {
    test.each([
        ["\"1.5s\"", 1500],
        ["(nothing + \"s\")", undefined],
        ["\"soon\"", undefined],
    ])("start=%s", async (start, expected) => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const { element } = await initScript(`{{#animate "fadeIn" start=${start}}}Hi{{/animate}}`, true);
        const animate = element.querySelector<HTMLElement>("[data-name]")!;
        // One that isn't a time is left out, so the text still appears, at once
        expect(animate.dataset.start).toBe(expected === undefined ? undefined : String(expected));
        expect(warn).toHaveBeenCalledTimes(expected === undefined ? 1 : 0);
        warn.mockRestore();
    });
});

test("Starting at a later section sets what the start's @set lines set first (#712)", async () => {
    const element = document.getElementById("squiffy")!;
    const script = `@set loot = 5
@set heat = 1
Welcome. [[vault]]

    squiffy.set("fromJs", true);

[[vault]]:
@set heat = 2
Loot: {{loot}}, heat: {{heat}}, js: {{fromJs}}.`;
    const squiffyApi = await init({ element, story: (await compile(script)).story });
    // The section's own @set and the address's &set= come after the start's, so win
    await squiffyApi.begin({ section: "vault", set: ["loot = 7"] });
    // Only the start's setters run, not its text or JavaScript
    expect(getSectionContent(element, "vault")).toBe("Loot: 7, heat: 2, js: .");
    expect(getSectionContent(element, "_default")).toBeNull();
    expect(squiffyApi.get("loot")).toBe(7);
});

test("Starting at the start section itself runs its @set lines once", async () => {
    const element = document.getElementById("squiffy")!;
    const squiffyApi = await init({ element, story: (await compile("@inc count\nCount: {{count}}.")).story });
    await squiffyApi.begin({ section: "_default" });
    expect(getSectionContent(element, "_default")).toBe("Count: 1.");
});

test("Renaming the section the story was started at starts the story again", async () => {
    const element = document.getElementById("squiffy")!;
    const script = "Start [[a]].\n\n[[a]]:\nSection a.";
    const squiffyApi = await init({ element, story: (await compile(script)).story });
    await squiffyApi.begin({ section: "a" });
    expect(getSectionContent(element, "a")).toBe("Section a.");

    // As when the author types into its name, with the preview started from it
    const renamed = (await compile(script.replace("[[a]]:", "[[ab]]:"))).story;
    expect(() => squiffyApi.update(renamed)).not.toThrow();
    await vi.waitFor(() => expect(getSectionContent(element, "_default")).toBe("Start a."));
    expect(getSectionContent(element, "a")).toBeNull();

    // And it carries on updating
    squiffyApi.update((await compile(script.replace("Start", "Begin"))).story);
    expect(getSectionContent(element, "_default")).toBe("Begin a.");
});

test("A story whose start doesn't exist shows nothing, and an edit doesn't crash it", async () => {
    // The compiler reports this as an error, but a story built by an older one could have it
    const element = document.getElementById("squiffy")!;
    const withStart = async (text: string, start: string) => {
        const { story } = await compile(text);
        return { ...story, start };
    };
    const squiffyApi = await init({ element, story: await withStart("[[a]]:\nSection a.", "nowhere") });
    await squiffyApi.begin();
    expect(element.querySelector(".squiffy-output-section")).toBeNull();

    const edited = await withStart("[[a]]:\nSection A.", "nowhere");
    expect(() => squiffyApi.update(edited)).not.toThrow();
    expect(element.querySelector(".squiffy-output-section")).toBeNull();

    squiffyApi.update(await withStart("[[a]]:\nSection A.", "a"));
    await vi.waitFor(() => expect(getSectionContent(element, "a")).toBe("Section A."));
});

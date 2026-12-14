import { afterEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { MemoryFileSystem, MemoryStore } from "@textadventures/project-fs";
import { dialogState } from "./confirm.js";
import { chooseDialog, confirmDialog } from "./confirm.js";
import { OpenProject, readyToCloseProject } from "./project.svelte.js";
import { openNextStoryOnMap, readMapLayout } from "./map-layout.js";

// Answers the next dialog with the choice labelled `label`, or dismisses it (Escape) with null,
// and returns its message
async function answer(label: string | null): Promise<string> {
    await vi.waitFor(() => expect(get(dialogState)).not.toBeNull());
    const dialog = get(dialogState)!;
    dialogState.set(null);
    const choice = label === null ? null : dialog.choices.find(c => c.label === label);
    if (label !== null && !choice) throw new Error(`No "${label}" in ${dialog.choices.map(c => c.label).join(", ")}`);
    dialog.resolve(choice ? choice.value : null);
    return dialog.message;
}

async function setUp() {
    const store = new MemoryStore();
    const fs = new MemoryFileSystem("story", store);
    const other = new MemoryFileSystem("story", store);
    await fs.write("story.squiffy", "saved");
    const project = new OpenProject(fs, { kind: "browser", id: "test" }, "story.squiffy");
    await project.refreshFiles();
    await project.open("story.squiffy");
    const file = project.fileAt("story.squiffy")!;
    file.setText("mine");
    return { project, fs, other, file };
}

let opened: OpenProject[] = [];
afterEach(() => {
    for (const project of opened) project.closeAll();
    opened = [];
    dialogState.set(null);
    vi.restoreAllMocks();
});

describe("closing a tab", () => {
    it("saves and closes a file that can be saved", async () => {
        const { project, fs } = await setUp();
        opened.push(project);
        await project.close("story.squiffy");
        expect(project.openFiles).toEqual([]);
        expect(await fs.readText("story.squiffy")).toBe("mine");
    });

    it("keeps the tab open when a failed save's question is dismissed (#795)", async () => {
        const { project, fs, file } = await setUp();
        opened.push(project);
        vi.spyOn(fs, "write").mockRejectedValue(new Error("The drive has gone"));
        const closing = project.close("story.squiffy");
        expect(await answer(null)).toContain("couldn't be saved (The drive has gone)");
        await closing;
        expect(project.openFiles).toEqual([file]);
        expect(file.text).toBe("mine");
    });

    it("closes after a failed save only when told to (#795)", async () => {
        const { project, fs } = await setUp();
        opened.push(project);
        vi.spyOn(fs, "write").mockRejectedValue(new Error("The drive has gone"));
        const closing = project.close("story.squiffy");
        await answer("Close without saving");
        await closing;
        expect(project.openFiles).toEqual([]);
    });

    it("keeps a file changed outside the editor open when Keep your changes? is dismissed (#794)", async () => {
        const { project, other, file } = await setUp();
        opened.push(project);
        await other.write("story.squiffy", "theirs");
        await project.checkDisk();
        expect(file.conflict).not.toBeNull();
        const closing = project.close("story.squiffy");
        expect(await answer(null)).toContain("Keep your changes?");
        await closing;
        expect(project.openFiles).toEqual([file]);
        expect(file.text).toBe("mine");
    });
});

describe("closing the story", () => {
    it("saves every file and says to go ahead", async () => {
        const { project, fs } = await setUp();
        opened.push(project);
        expect(await readyToCloseProject(project)).toBe(true);
        expect(await fs.readText("story.squiffy")).toBe("mine");
    });

    it("says not to close when a question is dismissed, and a converted story doesn't open on the map", async () => {
        const { project, fs } = await setUp();
        opened.push(project);
        vi.spyOn(fs, "write").mockRejectedValue(new Error("The drive has gone"));
        openNextStoryOnMap();
        const closing = readyToCloseProject(project);
        await answer(null);
        expect(await closing).toBe(false);
        expect(readMapLayout("another")).toBeUndefined();
    });
});

describe("closing the desktop app's window (#812)", () => {
    it("doesn't offer to download a copy, as the window would be gone before it was", async () => {
        const { project, fs } = await setUp();
        opened.push(project);
        vi.spyOn(fs, "write").mockRejectedValue(new Error("The drive has gone"));
        const closing = readyToCloseProject(project, { download: false });
        await vi.waitFor(() => expect(get(dialogState)).not.toBeNull());
        expect(get(dialogState)!.choices.map(c => c.label)).toEqual(["Cancel", "Close without saving"]);
        await answer("Close without saving");
        expect(await closing).toBe(true);
    });
});

describe("dialogs", () => {
    it("dismisses one that's showing when another is shown, so its caller isn't left waiting", async () => {
        const first = confirmDialog("First?");
        const second = chooseDialog("Second?", [{ label: "Yes", value: "yes" }]);
        expect(await first).toBe(false);
        expect(await answer("Yes")).toBe("Second?");
        expect(await second).toBe("yes");
    });
});

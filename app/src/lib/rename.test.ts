import { afterEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { MemoryFileSystem, MemoryStore } from "@textadventures/project-fs";
import { dialogState } from "./confirm.js";
import { OpenProject } from "./project.svelte.js";

// A story with story.squiffy open, saved as "saved", with unsaved text "mine". `other` is another
// program writing to the same files.
async function setUp() {
    const store = new MemoryStore();
    const fs = new MemoryFileSystem("story", store);
    const other = new MemoryFileSystem("story", store);
    await fs.write("story.squiffy", "saved");
    const project = new OpenProject(fs, { kind: "browser", id: "test" }, "story.squiffy");
    opened.push(project);
    // There's no browser story "test" to record it in
    vi.spyOn(project, "touch").mockResolvedValue();
    await project.refreshFiles();
    await project.open("story.squiffy");
    project.fileAt("story.squiffy")!.setText("mine");
    return { project, fs, other };
}

let opened: OpenProject[] = [];
afterEach(() => {
    for (const project of opened) project.closeAll();
    opened = [];
    dialogState.set(null);
    vi.restoreAllMocks();
});

describe("renaming an open file (#796)", () => {
    it("saves it first, and its tab follows it", async () => {
        const { project, fs } = await setUp();
        await project.renameFile("story.squiffy", "cave.squiffy");
        expect(await fs.readText("cave.squiffy")).toBe("mine");
        const file = project.fileAt("cave.squiffy")!;
        expect(file.text).toBe("mine");
        expect(file.dirty).toBe(false);
        expect(project.activePath).toBe("cave.squiffy");
    });

    it("keeps a file changed outside the editor held, with the author's changes unsaved", async () => {
        const { project, fs, other } = await setUp();
        await other.write("story.squiffy", "theirs");
        await project.checkDisk();
        await project.renameFile("story.squiffy", "cave.squiffy");
        // The other program's version is what moved
        expect(await fs.readText("cave.squiffy")).toBe("theirs");
        const file = project.fileAt("cave.squiffy")!;
        expect(file.text).toBe("mine");
        expect(file.dirty).toBe(true);
        expect(file.conflict).toBe("theirs");
        expect(file.held).toBe(true);

        // So closing it asks, and keeping the author's changes writes them at the new name
        const closing = project.close("cave.squiffy");
        await vi.waitFor(() => expect(get(dialogState)).not.toBeNull());
        const dialog = get(dialogState)!;
        expect(dialog.message).toContain("Keep your changes?");
        dialog.resolve("keep");
        await closing;
        expect(await fs.readText("cave.squiffy")).toBe("mine");
        expect(await fs.exists("story.squiffy")).toBe(false);
    });

    it("keeps typing during the move unsaved, rather than saving it at the old name", async () => {
        const { project, fs } = await setUp();
        const file = project.fileAt("story.squiffy")!;
        const remove = fs.delete.bind(fs);
        // After the move has copied the file, and before it deletes the old one, the author types
        // and the file's saved
        vi.spyOn(fs, "delete").mockImplementation(async path => {
            if (path === "story.squiffy") {
                file.setText("newer");
                await file.save();
            }
            return remove(path);
        });
        await project.renameFile("story.squiffy", "cave.squiffy");
        const moved = project.fileAt("cave.squiffy")!;
        expect(moved.text).toBe("newer");
        expect(moved.dirty).toBe(true);
        await moved.save();
        expect(await fs.readText("cave.squiffy")).toBe("newer");
    });

    it("goes on saving at the old name if the move fails", async () => {
        const { project, fs } = await setUp();
        await fs.write("cave.squiffy", "another file");
        await expect(project.renameFile("story.squiffy", "cave.squiffy")).rejects.toThrow("already exists");
        const file = project.fileAt("story.squiffy")!;
        file.setText("more");
        await file.save();
        expect(await fs.readText("story.squiffy")).toBe("more");
    });

    it("keeps a file that couldn't be saved unsaved, with its error", async () => {
        const { project, fs } = await setUp();
        const write = fs.write.bind(fs);
        // The author's text can't be written, but the move (which copies the bytes) can
        const failing = vi.spyOn(fs, "write").mockImplementation((path, data) =>
            data === "mine" ? Promise.reject(new Error("The drive is full")) : write(path, data));
        await project.renameFile("story.squiffy", "cave.squiffy");
        expect(await fs.readText("cave.squiffy")).toBe("saved");
        const file = project.fileAt("cave.squiffy")!;
        expect(file.text).toBe("mine");
        expect(file.dirty).toBe(true);
        expect(file.saveError).toBe("The drive is full");

        // Once it can be written, saving writes it at the new name
        failing.mockRestore();
        await file.save();
        expect(await fs.readText("cave.squiffy")).toBe("mine");
        expect(file.dirty).toBe(false);
        expect(file.saveError).toBeNull();
    });
});

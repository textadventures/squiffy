// Closing the desktop app's window asks the editor first, as Close story does, so changes that
// couldn't be saved aren't lost without a word (#812).
//
// Runs the built desktop app (`./electron.sh` builds it), with a userData folder of its own:
//     npx playwright test --project=desktop
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";

const desktop = join(import.meta.dirname, "..", "..", "desktop");
const built = existsSync(join(desktop, "dist", "main.js")) && existsSync(join(desktop, "..", "app", "build", "index.html"));

test.skip(!built, "Build the desktop app first: ./electron.sh");
// A read-only file can still be written on Windows, and by root
test.skip(process.platform === "win32" || process.getuid?.() === 0, "Needs a file that can't be written");

let app: ElectronApplication;
let editor: Page;

test.afterEach(async () => {
    await app?.close();
});

const closeWindow = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
const windowCount = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);

test("closing the window after a failed save asks first, and Cancel keeps it open (#812)", async () => {
    const folder = test.info().outputPath("story");
    mkdirSync(folder, { recursive: true });
    const file = join(folder, "story.squiffy");
    writeFileSync(file, "Hello.\n");
    const require = createRequire(join(desktop, "package.json"));
    app = await electron.launch({
        executablePath: require("electron") as unknown as string,
        args: [desktop, `--user-data-dir=${test.info().outputPath("userdata")}`, file],
        cwd: desktop,
    });
    editor = await app.firstWindow();
    await expect(editor.locator(".cm-content")).toContainText("Hello.");

    // The file can't be written now, so the change below can't be saved
    chmodSync(file, 0o444);
    await editor.locator(".cm-content").click();
    await editor.keyboard.press("End");
    await editor.keyboard.type(" More.");

    await closeWindow();
    const question = editor.getByText(/story\.squiffy couldn't be saved/);
    await expect(question).toBeVisible();
    // Longer than the main process waits for an editor that doesn't answer: one that's asking
    // the author isn't hurried
    await editor.waitForTimeout(6000);
    expect(await windowCount()).toBe(1);
    // No download: the window would be gone before it was
    await expect(editor.getByRole("button", { name: "Download a copy and close" })).toHaveCount(0);
    await editor.getByRole("button", { name: "Cancel" }).click();
    await expect(question).toBeHidden();
    expect(await windowCount()).toBe(1);
    await expect(editor.locator(".cm-content")).toContainText("Hello. More.");

    // Closing again asks again. Closing without saving closes the window, without a second
    // question from Electron's "Some changes haven't been saved yet" (which would hang this test,
    // as it's a native dialog).
    const closed = editor.waitForEvent("close");
    await closeWindow();
    await editor.getByRole("button", { name: "Close without saving" }).click();
    await closed;
    // Elsewhere, closing the last window quits the app
    if (process.platform === "darwin") expect(await windowCount()).toBe(0);
});

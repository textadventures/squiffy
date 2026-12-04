// A smoke test of the VS Code extension in VS Code for the web (playwright.vscode.config.ts): that
// it starts, its language server reads the story, and the preview and the story map open. What
// they do is tested in vscode/ and compiler/; this is for what only running it in VS Code shows,
// such as a vscode-languageclient update that stops the client starting.
import { test, expect, type Page } from "@playwright/test";

// Runs a command from the Command Palette, once it's listed (the extension adds its commands when
// it starts)
async function command(page: Page, name: string) {
    await page.keyboard.press("F1");
    const input = page.locator(".quick-input-widget input");
    await input.fill(`>${name}`);
    await expect(page.locator(".quick-input-list .monaco-list-row").first()).toContainText(name, { timeout: 30_000 });
    await page.keyboard.press("Enter");
}

async function openStory(page: Page) {
    await page.goto("/");
    await expect(page.locator(".monaco-workbench")).toBeVisible({ timeout: 60_000 });
    await page.getByRole("treeitem", { name: "story.squiffy" }).click();
    await expect(page.locator(".monaco-editor .view-lines")).toContainText("@title");
}

test("the language server reports a link to a missing section", async ({ page }) => {
    await openStory(page);
    await command(page, "View: Focus Problems");
    // Once the language server has started, which can take a while
    await expect(page.locator(".markers-panel")).toContainText("squiffy/unknown-section-link", { timeout: 60_000 });
    await expect(page.locator(".markers-panel")).toContainText("[[cellar]]");
});

test("the preview plays the story", async ({ page }) => {
    await openStory(page);
    await command(page, "Squiffy: Show Preview");
    const preview = page.frameLocator("iframe.webview").frameLocator("iframe");
    // The story's output, not the screen reader announcer beside it, which has the opening text
    // for a few seconds too
    const output = preview.locator(".squiffy-output-section");
    await expect(output.getByText("You're in the hall.")).toBeVisible({ timeout: 60_000 });
    await output.getByRole("link", { name: "kitchen" }).click();
    await expect(output.getByText("The kitchen is warm.")).toBeVisible();
});

test("the story map shows the story's sections", async ({ page }) => {
    await openStory(page);
    await command(page, "Squiffy: Show Story Map");
    const map = page.frameLocator("iframe.webview").frameLocator("iframe");
    await expect(map.locator(".gm-node", { hasText: "kitchen" })).toBeVisible({ timeout: 60_000 });
    await expect(map.locator(".gm-node", { hasText: "hall" })).toBeVisible();
});

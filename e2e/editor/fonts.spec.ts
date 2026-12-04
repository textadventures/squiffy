import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { checkAccessibility } from "../axe.ts";

// The Fonts dialog (#464), whose Fontsource client comes from @textadventures/fonts: adding a font
// downloads its regular and bold weights, normal and italic, in Latin and Latin Extended, into the
// story's fonts/<id>/ folder with its licence and a stylesheet, and makes it the story's font.
//
// Fontsource and jsDelivr are stood in for with page.route, serving one of the docs site's font
// files, so this needs no internet and always gets the same answers.

const woff2 = readFileSync(new URL("../../site/public/family/ibm-plex-sans-latin-400-normal.woff2", import.meta.url));
const fileUrl = (name: string) => `https://cdn.jsdelivr.net/fontsource/fonts/lora@latest/${name}.woff2`;
const LORA = {
    id: "lora", family: "Lora", category: "serif", subsets: ["cyrillic", "latin", "latin-ext"], weights: [400, 500, 700],
    styles: ["normal", "italic"], license: "OFL-1.1", npmVersion: "5.3.0",
    unicodeRange: { latin: "U+0000-00FF", "latin-ext": "U+0100-024F", cyrillic: "U+0400-045F" },
    variants: Object.fromEntries([400, 500, 700].map(w => [String(w), Object.fromEntries(["normal", "italic"].map(s => [s,
        Object.fromEntries(["cyrillic", "latin", "latin-ext"].map(sub => [sub, { url: { woff2: fileUrl(`${sub}-${w}-${s}`) } }]))]))])),
};

async function standInForFontsource(page: Page): Promise<string[]> {
    const requested: string[] = [];
    await page.route("https://api.fontsource.org/**", route => {
        requested.push(route.request().url());
        return route.request().url().endsWith("/fonts/lora") ? route.fulfill({ json: LORA }) : route.fulfill({ status: 404 });
    });
    await page.route("https://cdn.jsdelivr.net/**", route => {
        const url = route.request().url();
        requested.push(url);
        if (url.endsWith("/LICENSE")) return route.fulfill({ body: "a test licence", contentType: "text/plain" });
        return route.fulfill({ body: woff2, contentType: "font/woff2" });
    });
    return requested;
}

test("adding a font copies it into the story's fonts folder and makes it the story's font", async ({ page }) => {
    const requested = await standInForFontsource(page);
    await page.goto("/");
    await page.getByText("New story").click();
    await expect(page.locator("#editor .cm-content:visible")).toBeVisible();

    await page.getByRole("button", { name: "Fonts", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Fonts" });
    await dialog.getByRole("button", { name: /^Lora/ }).click();
    await expect(dialog.getByRole("checkbox", { name: "Latin Extended" })).toBeChecked();
    await expect(dialog.getByRole("checkbox", { name: "Cyrillic" })).not.toBeChecked();
    await dialog.getByRole("button", { name: "Add to story" }).click();

    // It's listed as the story's font, from its stylesheet in fonts/lora
    const row = dialog.locator(".font-row", { hasText: "fonts/lora" });
    await expect(row).toContainText("Lora");
    await expect(row.getByRole("radio")).toBeChecked();

    // The regular and bold weights (not 500), normal and italic, in Latin and Latin Extended, and
    // the licence. jsDelivr's preview of the font's name is requested too.
    const files = requested.filter(url => url.startsWith("https://cdn.jsdelivr.net/fontsource/fonts/lora@latest/") && !url.endsWith("latin-400-normal.woff2"));
    expect(new Set(files)).toEqual(new Set([
        "latin-ext-400-normal", "latin-400-italic", "latin-ext-400-italic",
        "latin-700-normal", "latin-ext-700-normal", "latin-700-italic", "latin-ext-700-italic",
    ].map(fileUrl)));
    expect(requested).toContain("https://cdn.jsdelivr.net/npm/@fontsource/lora@5.3.0/LICENSE");

    // The dialog shows it in its own font, read from fonts/lora/latin-400-normal.woff2 in the story
    await expect.poll(() => page.evaluate(() => document.fonts.check("16px \"squiffy-story-fonts/lora\""))).toBe(true);
});

// A font from the author's own files (#761): two WOFF2 files, whose weight and style come from
// their names, as WOFF2 tables can't be read. They're copied into fonts/<id>/ beside a stylesheet,
// and the font becomes the story's font. Nothing is downloaded.
test("adding a font from your own files copies them into the story's fonts folder", async ({ page }) => {
    const requested = await standInForFontsource(page);
    await page.goto("/");
    await page.getByText("New story").click();
    await expect(page.locator("#editor .cm-content:visible")).toBeVisible();

    await page.getByRole("button", { name: "Fonts", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Fonts" });
    await dialog.locator("[data-font-file-input]").setInputFiles([
        { name: "Story_Face-Regular.woff2", mimeType: "font/woff2", buffer: woff2 },
        { name: "Story_Face-BoldItalic.woff2", mimeType: "font/woff2", buffer: woff2 },
    ]);

    await expect(dialog.getByRole("textbox", { name: "Name" })).toHaveValue("Story Face");
    await expect(dialog.getByRole("combobox", { name: "Weight of Story_Face-Regular.woff2" })).toHaveValue("400");
    await expect(dialog.getByRole("combobox", { name: "Weight of Story_Face-BoldItalic.woff2" })).toHaveValue("700");
    await expect(dialog.getByText("licence lets you publish it")).toBeVisible();
    await checkAccessibility(page, { exclude: ["iframe"] });
    await dialog.getByRole("combobox", { name: "Kind" }).selectOption("sans-serif");
    await dialog.getByRole("button", { name: "Add to story" }).click();

    const row = dialog.locator(".font-row", { hasText: "fonts/story-face" });
    await expect(row).toContainText("Story Face");
    await expect(row.getByRole("radio")).toBeChecked();
    // Only the previews of the suggested fonts' names
    expect(requested.filter(url => !/^https:\/\/cdn\.jsdelivr\.net\/fontsource\/fonts\/[\w-]+@latest\/latin-400-normal\.woff2$/.test(url))).toEqual([]);

    // Its files and stylesheet are in the story, and the dialog shows it in its own font
    await dialog.getByRole("button", { name: "Close" }).click();
    const files = page.getByRole("region", { name: "Files" });
    for (const folder of ["fonts", "fonts/story-face"]) {
        const button = files.getByTitle(folder, { exact: true });
        if (await button.getAttribute("aria-expanded") === "false") await button.click();
    }
    for (const name of ["400-normal.woff2", "700-italic.woff2", "story-face.css"]) {
        await expect(files.getByTitle(`fonts/story-face/${name}`, { exact: true })).toBeVisible();
    }
    await files.getByTitle("fonts/story-face/story-face.css", { exact: true }).click();
    await expect(page.locator("#editor .cm-content:visible")).toContainText("Story Face, a sans-serif font from your own files.");
    await expect(page.locator("#editor .cm-content:visible")).toContainText("--squiffy-font-family: \"Story Face\", system-ui, sans-serif;");
    await page.getByRole("button", { name: "Fonts", exact: true }).click();
    await expect.poll(() => page.evaluate(() => document.fonts.check("16px \"squiffy-story-fonts/story-face\""))).toBe(true);

    // Adding it again asks first, replaces everything in its folder, and it's still the story's
    // font, though "Use it for the story's text" isn't ticked
    await dialog.locator("[data-font-file-input]").setInputFiles([{ name: "Story_Face-Light.woff2", mimeType: "font/woff2", buffer: woff2 }]);
    await expect(dialog.getByRole("textbox", { name: "Name" })).toHaveValue("Story Face");
    await dialog.getByRole("checkbox", { name: "Use it for the story's text" }).uncheck();
    await dialog.getByRole("button", { name: "Add to story" }).click();
    await page.getByRole("button", { name: "Replace" }).click();
    await expect(row.getByRole("radio")).toBeChecked();
    await expect(files.getByTitle("fonts/story-face/300-normal.woff2", { exact: true })).toBeVisible();
    await expect(files.getByTitle("fonts/story-face/400-normal.woff2", { exact: true })).toHaveCount(0);
    await expect(files.getByTitle("fonts/story-face/700-italic.woff2", { exact: true })).toHaveCount(0);
});

<script lang="ts">
    // The story's fonts: which one its text is in, and adding fonts from Fontsource (Google Fonts
    // and other open source fonts) or from the author's own font files. An added font is copied
    // into the story's fonts folder, so only adding one from Fontsource needs the internet: the
    // fonts in the story work offline, in the preview and when publishing, and the published
    // story doesn't ask Google for anything. See lib/fonts.ts.
    import { onMount } from "svelte";
    import type { OpenProject } from "#lib/project.svelte.js";
    import {
        addFont, addLocalFont, DEFAULT_SUBSETS, fallbackFor, fetchCatalogue, fetchFontDetails, filesIn, FONT_CATEGORIES, FONT_FILE_ACCEPT,
        fontFolder, localFontId, previewUrl, readLocalFontFiles, RECOMMENDED_FONTS, removeFont, setStoryFont, storyFonts, subsetLabel,
        type FontDetails, type FontSummary, type LocalFontFace, type StoryFont,
    } from "#lib/fonts.js";
    import { confirmDialog } from "#lib/confirm.js";
    import { trapFocus } from "#lib/actions/trapFocus.js";
    import { DOCS_URL } from "#lib/links.js";

    interface Props {
        project: OpenProject;
        // Called with a font's new stylesheet, which a story without a squiffy.json has to @import
        onadded?: (css: string) => void;
        // Called with a font's stylesheet before it's removed
        onremoving?: (css: string) => void;
        oncancel: () => void;
    }
    const { project, onadded, onremoving, oncancel }: Props = $props();

    const SAMPLE = "The door creaks open. Beyond it, a narrow stair winds down into the dark. Will you take the lantern, or trust your luck?";
    const DEFAULT_STACK = `Charter, "Bitstream Charter", Georgia, serif`;

    let fonts = $state<StoryFont[]>([]);
    let busy = $state(false);
    let error = $state("");
    let dialogEl = $state<HTMLDivElement>();
    $effect(() => { dialogEl?.focus(); });

    async function refresh() {
        fonts = await storyFonts(project);
    }
    onMount(() => { void project.refreshFiles().then(refresh); });

    const storyFont = $derived(fonts.find(f => f.storyFont) ?? null);

    // The fonts in the story are already in the editor's own copy of the story, so show them in
    // their own font from the story's files, which works offline
    const loadedFamilies = new Map<string, Promise<boolean>>();
    const storyFaces = new Map<string, FontFace>();
    async function loadStoryFontFace(font: StoryFont) {
        const key = `story:${font.folder}`;
        if (loadedFamilies.has(key)) return;
        // Its regular face, or any face for a font from the author's own files that has no regular one
        const files = project.files.map(f => f.path).filter(path => path.startsWith(`${font.folder}/`) && /\.(?:woff2?|ttf|otf)$/i.test(path));
        const file = files.find(path => /\b400-normal\.\w+$/.test(path)) ?? files[0];
        if (!file) return;
        loadedFamilies.set(key, (async () => {
            try {
                const face = new FontFace(`squiffy-story-${font.folder}`, await project.fs.read(file) as BufferSource);
                document.fonts.add(await face.load());
                storyFaces.set(font.folder, face);
                return true;
            } catch {
                return false;
            }
        })());
    }
    $effect(() => { for (const font of fonts) void loadStoryFontFace(font); });

    // A folder's font changed or went, so it's shown from its files again next time
    function forgetStoryFontFace(folder: string) {
        loadedFamilies.delete(`story:${folder}`);
        const face = storyFaces.get(folder);
        if (face) document.fonts.delete(face);
        storyFaces.delete(folder);
    }

    // Adding a font replaces everything in its folder, so ask first if there's anything there, and
    // say the old stylesheets are going (a story without a squiffy.json @imports them). A font
    // replacing the story's font is the story's font.
    async function makeRoomFor(id: string, family: string): Promise<{ storyFont: boolean } | null> {
        const folder = fontFolder(project, id);
        const existing = filesIn(project, folder);
        if (!existing.length) return { storyFont: makeStoryFont };
        if (!(await confirmDialog(`${folder} is in the story already. Replace everything in it with ${family}?`, { confirmLabel: "Replace" }))) return null;
        const newCss = `${folder}/${id}.css`;
        for (const css of existing.filter(path => path.toLowerCase().endsWith(".css") && path !== newCss)) onremoving?.(css);
        forgetStoryFontFace(folder);
        return { storyFont: makeStoryFont || fonts.some(f => f.folder === folder && f.storyFont) };
    }

    // Fonts from Fontsource, shown in their own font if it can be downloaded
    let previewed = $state<Record<string, boolean>>({});
    function loadPreview(id: string) {
        if (loadedFamilies.has(id)) return;
        loadedFamilies.set(id, new FontFace(`squiffy-preview-${id}`, `url(${previewUrl(id)})`).load().then(face => {
            document.fonts.add(face);
            previewed = { ...previewed, [id]: true };
            return true;
        }, () => false));
    }
    const previewFamily = (id: string, category: string) =>
        previewed[id] ? `"squiffy-preview-${id}", ${fallbackFor(category)}` : fallbackFor(category);

    // Adding a font
    let online = $state(typeof navigator === "undefined" || navigator.onLine);
    onMount(() => {
        const update = () => { online = navigator.onLine; };
        window.addEventListener("online", update);
        window.addEventListener("offline", update);
        return () => {
            window.removeEventListener("online", update);
            window.removeEventListener("offline", update);
        };
    });

    let search = $state("");
    let catalogue = $state<FontSummary[] | null>(null);
    let catalogueError = $state(false);
    $effect(() => {
        if (!online || !search.trim() || catalogue) return;
        catalogueError = false;
        fetchCatalogue().then(list => { catalogue = list; }, () => { catalogueError = true; });
    });
    const results = $derived.by((): { id: string; family: string; category: string }[] => {
        const query = search.trim().toLowerCase();
        if (!query) return RECOMMENDED_FONTS;
        if (!catalogue) return [];
        return catalogue.filter(f => f.family.toLowerCase().includes(query))
            .sort((a, b) => Number(!a.family.toLowerCase().startsWith(query)) - Number(!b.family.toLowerCase().startsWith(query)))
            .slice(0, 40);
    });
    $effect(() => { if (online) for (const font of results) loadPreview(font.id); });

    let chosen = $state<FontDetails | null>(null);
    let chosenError = $state("");
    let subsets = $state<string[]>([]);
    let makeStoryFont = $state(true);
    let progress = $state("");

    async function choose(id: string) {
        chosenError = "";
        try {
            const details = await fetchFontDetails(id);
            chosen = details;
            const defaults = details.subsets.filter(s => DEFAULT_SUBSETS.includes(s));
            subsets = defaults.length ? defaults : details.subsets.slice(0, 1);
            loadPreview(id);
        } catch {
            chosenError = "Couldn't get that font. Check you're online, then try again.";
        }
    }

    function toggleSubset(subset: string, on: boolean) {
        subsets = on ? [...subsets, subset] : subsets.filter(s => s !== subset);
    }

    async function add() {
        if (!chosen || !subsets.length) return;
        const font = chosen;
        const room = await makeRoomFor(font.id, font.family);
        if (!room) return;
        busy = true;
        error = "";
        progress = "Downloading…";
        try {
            const css = await addFont(project, font, subsets, {
                storyFont: room.storyFont,
                onprogress: (done, total) => { progress = `Downloading ${done} of ${total} files…`; },
            });
            onadded?.(css);
            chosen = null;
            search = "";
            await refresh();
        } catch (err) {
            error = err instanceof Error ? err.message : String(err);
        } finally {
            busy = false;
            progress = "";
        }
    }

    // Adding a font from the author's own files: one file for each weight and style, which
    // become one font. Needs no internet.
    const KINDS: Record<string, string> = { serif: "Serif", "sans-serif": "Sans serif", monospace: "Monospace", display: "Display", handwriting: "Handwriting" };
    const WEIGHTS: Record<number, string> = {
        100: "Thin", 200: "Extra light", 300: "Light", 400: "Regular", 500: "Medium", 600: "Semibold", 700: "Bold", 800: "Extra bold", 900: "Black",
    };
    const weightsFor = (weight: number) => [...new Set([...Object.keys(WEIGHTS).map(Number), weight])].sort((a, b) => a - b);

    let fileInput = $state<HTMLInputElement>();
    let localFont = $state<{ family: string; category: string; faces: LocalFontFace[] } | null>(null);
    // The chosen files, loaded into the page for the sample to show them, under a name of their own
    let localPreview = $state("");
    let previewFaces: FontFace[] = [];
    let previews = 0;

    function clearLocalPreview() {
        for (const face of previewFaces) document.fonts.delete(face);
        previewFaces = [];
        localPreview = "";
    }
    onMount(() => clearLocalPreview);

    $effect(() => {
        const font = localFont;
        if (!font) return;
        // Track the faces' weights and styles, so the sample follows a change to one
        const faces = font.faces.map(f => ({ bytes: f.bytes, weight: f.weight, style: f.style }));
        clearLocalPreview();
        const n = ++previews;
        const family = `squiffy-local-preview-${n}`;
        previewFaces = faces.map(f => new FontFace(family, f.bytes.slice().buffer, { weight: String(f.weight), style: f.style }));
        Promise.all(previewFaces.map(face => face.load().then(loaded => { document.fonts.add(loaded); }))).then(() => {
            if (previews === n) localPreview = family;
        }, () => {});
    });

    async function chooseFiles(e: Event & { currentTarget: HTMLInputElement }) {
        const input = e.currentTarget;
        const files = [...(input.files ?? [])];
        input.value = "";
        if (!files.length) return;
        error = "";
        try {
            const { family, faces } = await readLocalFontFiles(files);
            if (localFont) {
                localFont.faces = [...localFont.faces, ...faces];
            } else {
                localFont = { family, category: "serif", faces };
                chosen = null;
            }
        } catch (err) {
            // readLocalFontFiles throws an error whose message is the name of a file that isn't a font
            const message = err instanceof Error ? err.message : String(err);
            error = files.some(f => f.name === message)
                ? `${message} isn't a font file Squiffy can use. Choose .ttf, .otf, .woff or .woff2 files.`
                : `Couldn't read those files: ${message}`;
        }
    }

    function removeLocalFace(index: number) {
        if (!localFont) return;
        localFont.faces = localFont.faces.filter((_, i) => i !== index);
        if (!localFont.faces.length) closeLocal();
    }

    function closeLocal() {
        localFont = null;
        clearLocalPreview();
    }

    async function addLocal() {
        if (!localFont) return;
        const family = localFont.family.trim();
        if (!family || !localFont.faces.length) return;
        const { category, faces } = localFont;
        const room = await makeRoomFor(localFontId(family), family);
        if (!room) return;
        busy = true;
        error = "";
        try {
            const css = await addLocalFont(project, { family, category, faces }, { storyFont: room.storyFont });
            onadded?.(css);
            closeLocal();
            await refresh();
        } catch (err) {
            error = err instanceof Error ? err.message : String(err);
        } finally {
            busy = false;
        }
    }

    async function use(font: StoryFont | null) {
        busy = true;
        error = "";
        try {
            await setStoryFont(project, font);
            await refresh();
        } catch (err) {
            error = err instanceof Error ? err.message : String(err);
        } finally {
            busy = false;
        }
    }

    async function remove(font: StoryFont) {
        const again = online || !font.fromFontsource ? "" : " You'll need to be online to add it again.";
        if (!(await confirmDialog(`Remove ${font.family} from the story? This deletes ${font.folder} and everything in it.${again}`, { confirmLabel: "Remove", danger: true }))) return;
        busy = true;
        error = "";
        try {
            onremoving?.(font.css);
            await removeFont(project, font);
            forgetStoryFontFace(font.folder);
            await refresh();
        } catch (err) {
            error = err instanceof Error ? err.message : String(err);
        } finally {
            busy = false;
        }
    }

    function handleKeydown(e: KeyboardEvent) {
        if (e.key !== "Escape") return;
        if (localFont) closeLocal();
        else if (chosen) chosen = null;
        else oncancel();
    }
</script>

<div
    bind:this={dialogEl}
    role="dialog"
    aria-modal="true"
    aria-labelledby="fonts-title"
    tabindex="-1"
    class="fixed inset-0 bg-black/30 flex items-center justify-center z-50 p-4"
    onclick={e => { if (e.target === e.currentTarget) oncancel(); }}
    onkeydown={handleKeydown}
    use:trapFocus
>
    <!-- A fixed height, so the dialog doesn't change size and jump about as a search changes the list -->
    <div class="card bg-surface-50-950 rounded-xl shadow-xl w-full max-w-[36rem] h-[85dvh] p-6 flex flex-col gap-4">
        <div class="flex items-center justify-between">
            <h2 id="fonts-title" class="text-base font-semibold">Fonts</h2>
            <button class="btn btn-xs preset-tonal" onclick={oncancel}>Close</button>
        </div>

        <div class="flex-1 min-h-0 overflow-y-auto flex flex-col gap-4">
            <section class="flex flex-col gap-1" aria-labelledby="story-font-heading">
                <h3 id="story-font-heading" class="text-xs font-semibold uppercase tracking-wide text-surface-600-400">The story's text</h3>
                <label class="font-row">
                    <input type="radio" name="story-font" checked={!storyFont} disabled={busy} onchange={() => use(null)} />
                    <span class="flex-1 min-w-0">
                        <span class="block text-lg truncate" style:font-family={DEFAULT_STACK}>Squiffy's default</span>
                        <span class="block text-xs text-surface-600-400">Charter, or Georgia where there's no Charter</span>
                    </span>
                </label>
                {#each fonts as font (font.css)}
                    <div class="font-row">
                        <input type="radio" name="story-font" id={`font-${font.css}`} checked={font.storyFont} disabled={busy} onchange={() => use(font)} />
                        <label for={`font-${font.css}`} class="flex-1 min-w-0 cursor-pointer">
                            <span class="block text-lg truncate" style:font-family={`"squiffy-story-${font.folder}", ${DEFAULT_STACK}`}>{font.family}</span>
                            <span class="block text-xs text-surface-600-400 truncate">{font.folder}</span>
                        </label>
                        <button type="button" class="btn btn-xs preset-outlined-error-500 text-xs px-2 py-0.5" disabled={busy} onclick={() => remove(font)}>Remove</button>
                    </div>
                {/each}
                {#if storyFont === null && fonts.length}
                    <p class="text-xs text-surface-600-400">The fonts above are in the story for your own CSS to use, with <code>font-family</code>.</p>
                {/if}
            </section>

            <section class="flex flex-col gap-2" aria-labelledby="add-font-heading">
                <h3 id="add-font-heading" class="text-xs font-semibold uppercase tracking-wide text-surface-600-400">Add a font</h3>
                <input bind:this={fileInput} type="file" accept={FONT_FILE_ACCEPT} multiple class="hidden" onchange={chooseFiles} data-font-file-input />
                {#if localFont}
                    {@const font = localFont}
                    <div class="flex flex-col gap-3">
                        <div class="flex items-end gap-2">
                            <label class="flex flex-col gap-1 text-xs text-surface-600-400 flex-1 min-w-0">
                                Name
                                <input class="input text-sm" type="text" bind:value={font.family} disabled={busy} />
                            </label>
                            <label class="flex flex-col gap-1 text-xs text-surface-600-400">
                                Kind
                                <select class="select text-sm" bind:value={font.category} disabled={busy}>
                                    {#each FONT_CATEGORIES as category (category)}
                                        <option value={category}>{KINDS[category] ?? category}</option>
                                    {/each}
                                </select>
                            </label>
                        </div>
                        <p class="text-lg leading-relaxed rounded border border-surface-200-800 p-3"
                            style:font-family={localPreview ? `"${localPreview}", ${fallbackFor(font.category)}` : fallbackFor(font.category)}>
                            {SAMPLE} <b>Bold</b>, <i>italic</i>.
                        </p>
                        <div class="flex flex-col gap-1">
                            <span class="text-xs text-surface-600-400">Its files, one for each weight and style</span>
                            {#each font.faces as face, i (i)}
                                <div class="flex items-center gap-2 text-sm">
                                    <span class="flex-1 min-w-0 truncate">{face.name}</span>
                                    <select class="select text-xs w-auto py-0.5" aria-label={`Weight of ${face.name}`} bind:value={face.weight} disabled={busy}>
                                        {#each weightsFor(face.weight) as weight (weight)}
                                            <option value={weight}>{WEIGHTS[weight] ?? weight}</option>
                                        {/each}
                                    </select>
                                    <label class="flex items-center gap-1 text-xs">
                                        <input type="checkbox" checked={face.style === "italic"} disabled={busy}
                                            onchange={e => { face.style = e.currentTarget.checked ? "italic" : "normal"; }} />
                                        Italic
                                    </label>
                                    <button type="button" class="btn btn-xs preset-tonal text-xs px-2 py-0.5" aria-label={`Remove ${face.name}`}
                                        disabled={busy} onclick={() => removeLocalFace(i)}>×</button>
                                </div>
                            {/each}
                            <button type="button" class="btn btn-xs preset-tonal self-start" disabled={busy} onclick={() => fileInput?.click()}>Add more files…</button>
                        </div>
                        <p class="text-xs text-surface-600-400">Check that the font's licence lets you publish it: everyone who plays your story gets a copy.</p>
                        <label class="flex items-center gap-1.5 text-sm">
                            <input type="checkbox" bind:checked={makeStoryFont} disabled={busy} />
                            Use it for the story's text
                        </label>
                        <div class="flex items-center gap-2">
                            <button type="button" class="btn btn-xs preset-filled-primary-500" onclick={addLocal} disabled={busy || !font.family.trim()}>Add to story</button>
                            <button type="button" class="btn btn-xs preset-tonal" onclick={closeLocal} disabled={busy}>Cancel</button>
                        </div>
                    </div>
                {:else if !online}
                    <p class="text-sm">You're offline. Adding a font from Fontsource downloads it, so you'll need to be online. The fonts already in the story work offline, and you can add a font from your own files.</p>
                    <button type="button" class="btn btn-xs preset-tonal self-start" onclick={() => fileInput?.click()}>Add from your own files…</button>
                {:else if chosen}
                    {@const font = chosen}
                    <div class="flex flex-col gap-3">
                        <div class="flex items-baseline justify-between gap-2">
                            <span class="text-lg font-semibold">{font.family}</span>
                            <button type="button" class="btn btn-xs preset-tonal" onclick={() => { chosen = null; }} disabled={busy}>Back</button>
                        </div>
                        <p class="text-lg leading-relaxed rounded border border-surface-200-800 p-3" style:font-family={previewFamily(font.id, font.category)}>
                            {SAMPLE} <b>Bold</b>, <i>italic</i>.
                        </p>
                        {#if font.subsets.length > 1}
                            <fieldset class="flex flex-col gap-1">
                                <legend class="text-xs text-surface-600-400 mb-1">Letters for</legend>
                                <div class="flex flex-wrap gap-x-4 gap-y-1">
                                    {#each font.subsets as subset (subset)}
                                        <label class="flex items-center gap-1.5 text-sm">
                                            <input type="checkbox" checked={subsets.includes(subset)} disabled={busy} onchange={e => toggleSubset(subset, e.currentTarget.checked)} />
                                            {subsetLabel(subset)}
                                        </label>
                                    {/each}
                                </div>
                            </fieldset>
                        {/if}
                        <label class="flex items-center gap-1.5 text-sm">
                            <input type="checkbox" bind:checked={makeStoryFont} disabled={busy} />
                            Use it for the story's text
                        </label>
                        <div class="flex items-center gap-2">
                            <button type="button" class="btn btn-xs preset-filled-primary-500" onclick={add} disabled={busy || !subsets.length}>Add to story</button>
                            {#if progress}<span class="text-xs text-surface-600-400">{progress}</span>{/if}
                        </div>
                    </div>
                {:else}
                    <div class="flex items-center gap-2">
                        <input
                            class="input text-sm flex-1 min-w-0"
                            type="search"
                            placeholder="Search fonts"
                            aria-label="Search fonts"
                            bind:value={search}
                        />
                        <button type="button" class="btn btn-xs preset-tonal shrink-0" onclick={() => fileInput?.click()}>Add from your own files…</button>
                    </div>
                    {#if chosenError}<p class="text-xs text-error-600-400">{chosenError}</p>{/if}
                    {#if !search.trim()}
                        <p class="text-xs text-surface-600-400">Some good fonts for stories. Search for over 2,000 more.</p>
                    {:else if catalogueError}
                        <p class="text-xs text-error-600-400">Couldn't get the list of fonts. Check you're online, then try again.</p>
                    {:else if !catalogue}
                        <p class="text-xs text-surface-600-400">Getting the list of fonts…</p>
                    {:else if !results.length}
                        <p class="text-xs text-surface-600-400">No fonts called that.</p>
                    {/if}
                    <div class="flex flex-col">
                        {#each results as font (font.id)}
                            <button type="button" class="font-row text-left" onclick={() => choose(font.id)}>
                                <span class="flex-1 min-w-0 text-lg truncate" style:font-family={previewFamily(font.id, font.category)}>{font.family}</span>
                                <span class="text-xs text-surface-600-400 shrink-0">{font.category}</span>
                            </button>
                        {/each}
                    </div>
                {/if}
            </section>
        </div>

        {#if error}<p class="text-xs text-error-600-400">{error}</p>{/if}
        <p class="text-xs text-surface-600-400">
            Fonts come from <a class="anchor" href="https://fontsource.org" target="_blank" rel="noopener">Fontsource</a>,
            which has Google Fonts and other open source fonts, or from your own font files. An added font is copied into your
            story's fonts folder, so your story works offline and doesn't load anything from Google.
            <a class="anchor" href={`${DOCS_URL}/styling/#fonts`} target="_blank" rel="noopener">More about fonts</a>
        </p>
    </div>
</div>

<style>
    .font-row {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        padding: 0.25rem 0.375rem;
        border-radius: 0.25rem;
    }
    .font-row:hover {
        background-color: color-mix(in srgb, var(--color-surface-500) 12%, transparent);
    }
</style>

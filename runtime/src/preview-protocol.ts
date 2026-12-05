// The messages between a host (the editor, the desktop app or a VS Code extension) and the
// Squiffy preview page, which runs stories in a sandboxed frame or webview. See preview-host.ts
// for the host side and preview.ts for the page.

import type { StartAt } from "./types.js";

export type { StartAt } from "./types.js";

// Every message carries this, so each side can ignore unrelated messages.
export const PREVIEW_CHANNEL = "squiffy-preview";

export interface PreviewStory {
    // The compiled story module: the output of the compiler's getJs() without globalJs, which
    // starts "export const story".
    js: string;
    // The contents of the story's own stylesheets and scripts (from @import of .css and .js files).
    // A stylesheet's url()s that are paths, such as its fonts' files, are paths from the story's
    // folder, like the assets', so a host should change any that are from the stylesheet's own
    // folder. The preview swaps them for the assets' URLs.
    css?: string[];
    scripts?: string[];
}

export interface PreviewAssets {
    // Asset contents by path, as the story refers to them (relative to the main .squiffy file).
    // The preview makes its own object URLs for these: a sandboxed frame can't load the host's
    // blob URLs.
    files?: Record<string, Blob | ArrayBuffer | Uint8Array>;
    // Or URLs the preview can load as they are, e.g. from VS Code's asWebviewUri.
    urls?: Record<string, string>;
}

// "system" follows the reader's system setting, like an exported story
export type PreviewTheme = "light" | "dark" | "system";

// The published page's buttons, which a host can ask the preview to show in its own header, for
// a reader rather than an author (the player at squiffystories.com). The editor has buttons of
// its own, so sends none of these.
export interface PreviewControls {
    back?: boolean;
    restart?: boolean;
    // Shown only if the story has music or sounds
    mute?: boolean;
    // Shown only if the story's CSS doesn't set its own color-scheme
    theme?: boolean;
    // The story's title, at the left of the header, as a site with no header of its own shows it.
    // A title the story's own header would show (squiffy.json's "headerTitle", {{headertitle}})
    // is shown in its place, and the preview shows that one even without this, as the editor's does.
    title?: string;
    // A button after the rest that asks the host to open the story in the editor: the page sends
    // "editRequested", and the host goes there. It's labelled by editLabel.
    edit?: boolean;
    editLabel?: string;
    // The page's text, by the names in the compiler's PAGE_STRINGS (squiffy.json's "strings"),
    // for these buttons and the Settings dialog. Anything left out is in English.
    strings?: Record<string, string>;
}

export type RestartReason = "scripts" | "links";

export type HostMessage =
    // Starts a story, replacing any that's running. Send assets first. showUnsetNames shows a bare
    // {{name}} that isn't set as a faint {{name}}, for the author (#712), not for a reader.
    | { type: "load"; story: PreviewStory; startAt?: StartAt; showUnsetNames?: boolean }
    // Hot-updates the running story, keeping its state. css, if given, replaces the story's own
    // stylesheets. Its scripts can't be replaced in a running story: that needs a load. If they're
    // given and aren't the ones it was loaded with, the page sends "restartNeeded".
    | { type: "update"; js: string; css?: string[]; scripts?: string[] }
    | { type: "restart" }
    | { type: "back" }
    // Replaces the assets the story can use
    | { type: "assets"; assets: PreviewAssets }
    // Shows the story in light or dark mode, e.g. to match the host's own theme. A story's own
    // CSS can still override it, e.g. with ":root { color-scheme: light; }".
    | { type: "theme"; theme: PreviewTheme }
    // Mutes or unmutes the story's music and sounds (#444)
    | { type: "muted"; muted: boolean }
    // Which of the published page's buttons to show in the preview's header
    | { type: "controls"; controls: PreviewControls }
    // Reloads the page, which then sends "ready" again. The host sends this before loading a story
    // after one that had scripts, which can leave things behind, such as a squiffy:ready listener
    // that would hear about the next story too (#528).
    | { type: "reload" };

export type PreviewMessage =
    // The page has loaded and is listening
    | { type: "ready" }
    // A story from a load message has started
    | { type: "loaded" }
    // Whether the story's own CSS sets its color-scheme, e.g. ":root { color-scheme: light; }",
    // so the theme message makes no difference. Sent each time a story is loaded, before "loaded".
    | { type: "themeFixed"; fixed: boolean }
    // An attribute was set. Internal attributes, whose names start with "_", aren't sent.
    | { type: "attributeSet"; name: string; value: unknown }
    | { type: "canGoBackChanged"; canGoBack: boolean }
    // Whether the story plays music or sounds (#444), so the host can show a mute button. Sent
    // each time a story is loaded, before "loaded", and when a sound plays.
    | { type: "usesSound"; usesSound: boolean }
    // The reader chose light or dark, or muted or unmuted, with the preview's own buttons (see
    // PreviewControls), so the host can remember it
    | { type: "themeChosen"; theme: PreviewTheme }
    | { type: "mutedChosen"; muted: boolean }
    // The reader clicked the edit button (see PreviewControls)
    | { type: "editRequested" }
    // A section or passage was shown, or Back went to one
    | { type: "navigated"; section: string; passage?: string }
    // An update can't all be shown without starting the story again (#720): its scripts have
    // changed, or a link was added or changed where the player can't click it (in a section
    // they've left, or a passage link already clicked). Sent after the update.
    | { type: "restartNeeded"; reason: RestartReason }
    // An error from the story's JavaScript or the runtime
    | { type: "runtimeError"; message: string; stack?: string };

export type Envelope<T> = T & { channel: typeof PREVIEW_CHANNEL };

export const isEnvelope = <T extends { type: string }>(data: unknown): data is Envelope<T> =>
    typeof data == "object" && data !== null && (data as { channel?: unknown }).channel === PREVIEW_CHANNEL
    && typeof (data as { type?: unknown }).type == "string";

// The host side of the Squiffy preview: drives a preview page in a sandboxed iframe (the editor
// and desktop app) or a VS Code webview. It has no runtime code in it.
//
//     import { previewHtml } from "squiffy-runtime/preview-html";
//     import { createPreviewHost, iframeChannel, setUpPreviewFrame } from "squiffy-runtime/preview-host";
//
//     setUpPreviewFrame(iframe, previewHtml);
//     const preview = createPreviewHost(iframeChannel(iframe), {
//         onNavigated: (section, passage) => ...,
//     });
//     await preview.setAssets({ files: { "cat.png": blob } });
//     await preview.load({ js: await result.getJs() }, { startAt: { section: "kitchen" } });

import {
    Envelope, HostMessage, isEnvelope, PREVIEW_CHANNEL, PreviewAssets, PreviewControls, PreviewMessage, PreviewStory, PreviewTheme, RestartReason, StartAt,
} from "./preview-protocol.js";

export type { HostMessage, PreviewAssets, PreviewControls, PreviewMessage, PreviewStory, PreviewTheme, RestartReason, StartAt } from "./preview-protocol.js";
export { PREVIEW_CHANNEL } from "./preview-protocol.js";

// How the host talks to the preview page
export interface PreviewChannel {
    send(message: Envelope<HostMessage>): void;
    // Calls handler with each message from the page. Returns a function that stops listening.
    onMessage(handler: (data: unknown) => void): () => void;
}

export interface PreviewHandlers {
    onReady?(): void;
    onLoaded?(): void;
    onAttributeSet?(name: string, value: unknown): void;
    onCanGoBackChanged?(canGoBack: boolean): void;
    onNavigated?(section: string, passage?: string): void;
    // Whether the story's own CSS sets its color-scheme, so setTheme() makes no difference
    onThemeFixed?(fixed: boolean): void;
    // Whether the story plays music or sounds, so a mute button is worth showing
    onUsesSound?(usesSound: boolean): void;
    // The reader chose light or dark, or muted or unmuted, with the preview's own buttons (see
    // setControls). The host is told so it can remember the choice: the preview already shows it.
    onThemeChosen?(theme: PreviewTheme): void;
    onMutedChosen?(muted: boolean): void;
    // The reader clicked the edit button (see setControls)
    onEditRequested?(): void;
    onRuntimeError?(message: string, stack?: string): void;
    // A hot update was shown. restartNeeded says if the story is still out of date until it starts
    // again: its scripts have changed, or a section the player has left has new links (#720).
    onUpdated?(restartNeeded?: RestartReason): void;
}

export interface PreviewHost {
    // Resolves when the page has loaded. Messages sent before that are queued.
    readonly ready: Promise<void>;
    // Starts a story, replacing any that's running. showUnsetNames shows a bare {{name}} that
    // isn't set as a faint {{name}}, in place of nothing: for the author, not a reader (#712).
    load(story: PreviewStory, options?: { startAt?: StartAt; showUnsetNames?: boolean }): void;
    // Hot-updates the running story, keeping its state. css, if given, replaces the story's own
    // stylesheets; its scripts only change with load(), but if they're given, onUpdated says
    // when they've changed.
    update(js: string, css?: string[], scripts?: string[]): void;
    restart(): void;
    back(): void;
    // Sets the assets the story can use. Send these before load().
    setAssets(assets: PreviewAssets): void;
    // Shows the story in light or dark mode. It's kept if the page reloads.
    setTheme(theme: PreviewTheme): void;
    // Mutes the story's music and sounds. It's kept for the next story loaded, and if the page reloads.
    setMuted(muted: boolean): void;
    // Shows the published page's buttons in the preview's header, for a reader rather than an
    // author. It's kept if the page reloads.
    setControls(controls: PreviewControls): void;
    dispose(): void;
}

// Sandboxes an iframe and loads the preview page into it. The sandbox allows scripts, so the
// story runs with an opaque origin: it can't reach the host page, its storage or its cookies, or
// navigate the host's tab. It also allows new tabs, which a browser only opens after a click, for
// the story's links to other sites (see openOtherSitesInNewTab in preview.ts). They escape the
// sandbox, so the site opens as it would from any other page.
export function setUpPreviewFrame(iframe: HTMLIFrameElement, previewHtml: string) {
    iframe.setAttribute("sandbox", "allow-scripts allow-popups allow-popups-to-escape-sandbox");
    // So a story's music can start when the author starts it from the host page (#444)
    iframe.setAttribute("allow", "autoplay");
    iframe.srcdoc = previewHtml;
}

// A channel to a preview page in an iframe
export function iframeChannel(iframe: HTMLIFrameElement): PreviewChannel {
    return {
        // The page has an opaque origin, so there's no origin to target
        send: message => iframe.contentWindow?.postMessage(message, "*"),
        onMessage(handler) {
            const listener = (event: MessageEvent) => {
                if (event.source === iframe.contentWindow) handler(event.data);
            };
            window.addEventListener("message", listener);
            return () => window.removeEventListener("message", listener);
        },
    };
}

// A copy of where to start that postMessage can send. The host's own may be a proxy, such as a
// Svelte $state object, which the structured clone that postMessage makes can't copy.
const plainStartAt = (startAt: StartAt): StartAt => ({
    section: startAt.section,
    ...(startAt.passage !== undefined ? { passage: startAt.passage } : {}),
    ...(startAt.set ? { set: [...startAt.set] } : {}),
});

export function createPreviewHost(channel: PreviewChannel, handlers: PreviewHandlers = {}): PreviewHost {
    let isReady = false;
    let queue: HostMessage[] = [];
    let theme: PreviewTheme | undefined;
    let muted = false;
    let controls: PreviewControls | undefined;
    // The assets last sent, to send again after the host has reloaded the page
    let assets: PreviewAssets | undefined;
    // Whether the story last loaded had scripts of its own, so the page needs reloading before
    // the next one: what they did, such as listening for squiffy:ready, can't be undone (#528)
    let hadScripts = false;
    // Whether the host is waiting for the page to reload, which it asked for
    let reloading = false;
    let resolveReady: () => void;
    const ready = new Promise<void>(resolve => { resolveReady = resolve; });

    const send = (message: HostMessage) => {
        if (isReady) channel.send({ channel: PREVIEW_CHANNEL, ...message });
        else queue.push(message);
    };

    const stop = channel.onMessage(data => {
        if (!isEnvelope<PreviewMessage>(data)) return;
        const message = data as Envelope<PreviewMessage>;
        switch (message.type) {
            case "ready": {
                // Sent again if the page reloads, which loses its story, so onReady is
                // where a host can load it again. A reload the host asked for, to load a
                // story, already has the story to send, with the assets that the page lost.
                const requested = reloading;
                reloading = false;
                isReady = true;
                if (theme) send({ type: "theme", theme });
                if (muted) send({ type: "muted", muted });
                if (controls) send({ type: "controls", controls });
                let queued = queue;
                queue = [];
                if (requested && assets) {
                    queued = queued.filter(m => m.type != "assets");
                    send({ type: "assets", assets });
                }
                // The page is new, so only a story about to be loaded can have left anything behind
                hadScripts = queued.some(m => m.type == "load" && !!m.story.scripts?.length);
                for (const m of queued) send(m);
                resolveReady();
                if (!requested) handlers.onReady?.();
                break;
            }
            case "loaded":
                handlers.onLoaded?.();
                break;
            case "attributeSet":
                handlers.onAttributeSet?.(message.name, message.value);
                break;
            case "canGoBackChanged":
                handlers.onCanGoBackChanged?.(message.canGoBack);
                break;
            case "navigated":
                handlers.onNavigated?.(message.section, message.passage);
                break;
            case "themeFixed":
                handlers.onThemeFixed?.(message.fixed);
                break;
            case "usesSound":
                handlers.onUsesSound?.(message.usesSound);
                break;
            case "themeChosen":
                theme = message.theme;
                handlers.onThemeChosen?.(message.theme);
                break;
            case "mutedChosen":
                muted = message.muted;
                handlers.onMutedChosen?.(message.muted);
                break;
            case "editRequested":
                handlers.onEditRequested?.();
                break;
            case "runtimeError":
                handlers.onRuntimeError?.(message.message, message.stack);
                break;
            case "updated":
                handlers.onUpdated?.(message.restartNeeded);
                break;
        }
    });

    return {
        ready,
        load: (story, options = {}) => {
            if (!isReady) {
                // A load that hasn't been sent yet is replaced by this one, and the page it goes to is new
                queue = queue.filter(m => m.type != "load");
            }
            else if (hadScripts) {
                channel.send({ channel: PREVIEW_CHANNEL, type: "reload" });
                isReady = false;
                reloading = true;
            }
            hadScripts = !!story.scripts?.length;
            send({
                type: "load",
                story,
                ...(options.startAt ? { startAt: plainStartAt(options.startAt) } : {}),
                ...(options.showUnsetNames ? { showUnsetNames: true } : {}),
            });
        },
        update: (js, css, scripts) => send({ type: "update", js, ...(css ? { css } : {}), ...(scripts ? { scripts } : {}) }),
        restart: () => send({ type: "restart" }),
        back: () => send({ type: "back" }),
        setAssets: value => {
            assets = value;
            send({ type: "assets", assets });
        },
        setTheme: value => {
            theme = value;
            // Sent when the page is ready, and again if it reloads
            if (isReady) send({ type: "theme", theme });
        },
        setMuted: value => {
            muted = value;
            if (isReady) send({ type: "muted", muted });
        },
        setControls: value => {
            controls = value;
            if (isReady) send({ type: "controls", controls });
        },
        dispose: () => {
            stop();
            queue = [];
        },
    };
}

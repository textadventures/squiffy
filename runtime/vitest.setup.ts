import cssEscape from "css.escape";

declare global {
    interface CSS {
        escape(value: string): string;
    }
}

const g = globalThis as any;

if (!g.CSS) g.CSS = {};
if (typeof g.CSS.escape !== "function") {
    g.CSS.escape = cssEscape;
}

// Node 26 has its own localStorage, which is undefined unless Node is given a file to keep it in, and
// sessionStorage. global-jsdom leaves alone any global that's already there, so without this the
// tests would get Node's instead of jsdom's. Node 24 has neither, and this does nothing there.
delete g.localStorage;
delete g.sessionStorage;

export {};

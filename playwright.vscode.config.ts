import { defineConfig, devices } from "@playwright/test";

// The VS Code extension, as it's built in vscode/dist, in VS Code for the web on the story in
// e2e/vscode/story: `npm run test:vscode`, after building the compiler, runtime and extension. A
// config of its own, so it starts only VS Code, not the other e2e tests' servers. It runs in CI
// (the vscode job in .github/workflows/ci.yaml), to catch a dependency update, such as
// vscode-languageclient's, that stops the extension starting.
export default defineConfig({
    testDir: "./e2e/vscode",
    forbidOnly: !!process.env.CI,
    retries: process.env.CI ? 2 : 0,
    // One at a time, as they share VS Code's server
    workers: 1,
    reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
    timeout: 120_000,
    use: {
        ...devices["Desktop Chrome"],
        baseURL: "http://localhost:3125",
        viewport: { width: 1400, height: 850 },
        trace: "on-first-retry",
    },
    webServer: {
        // It downloads VS Code the first time, into the cache folder
        command: "npx vscode-test-web --browser none --quality stable --port 3125 --extensionDevelopmentPath=vscode"
            + " --testRunnerDataDir=node_modules/.cache/vscode-test-web e2e/vscode/story",
        url: "http://localhost:3125",
        reuseExistingServer: !process.env.CI,
        timeout: 180_000,
        stdout: "pipe",
        stderr: "pipe",
    },
});

import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

const dashboardUrl = "http://localhost:5173";
const backendHealthUrl = "http://127.0.0.1:8000/api/health";

const children = [];

function start(command, args, name) {
  const child = spawn(command, args, {
    stdio: ["ignore", "pipe", "pipe"],
    shell: process.platform === "win32",
  });
  child.stdout.on("data", (chunk) => {
    process.stdout.write(`[${name}] ${chunk}`);
  });
  child.stderr.on("data", (chunk) => {
    process.stderr.write(`[${name}] ${chunk}`);
  });
  child.on("exit", (code) => {
    if (name === "agent") {
      console.log(`[agent] exited with code ${code ?? 0}`);
      return;
    }
    console.log(`[${name}] exited with code ${code ?? 0}`);
  });
  children.push(child);
  return child;
}

async function waitFor(url, attempts = 60) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const response = await fetch(url);
      if (response.ok) return true;
    } catch {
      // Server not ready yet.
    }
    await delay(1000);
  }
  return false;
}

function openBrowser(url) {
  if (process.platform === "win32") {
    const child = spawn("cmd", ["/c", "start", "", url], {
      detached: true,
      stdio: "ignore",
      shell: false,
    });
    child.unref();
    return;
  }
  const command = process.platform === "darwin" ? "open" : "xdg-open";
  const child = spawn(command, [url], { detached: true, stdio: "ignore" });
  child.unref();
}

async function main() {
  start(
    "uv",
    [
      "run",
      "-m",
      "uvicorn",
      "backend.main:app",
      "--reload",
      "--reload-dir",
      "backend",
    ],
    "backend",
  );
  start(
    "npx",
    ["vite", "dashboard", "--port", "5173", "--strictPort"],
    "dashboard",
  );

  const [backendReady, dashboardReady] = await Promise.all([
    waitFor(backendHealthUrl),
    waitFor(dashboardUrl),
  ]);

  if (!backendReady || !dashboardReady) {
    console.error(
      "Backend or dashboard did not become ready; agent was not started.",
    );
    return;
  }

  openBrowser(dashboardUrl);
  start("uv", ["run", "-m", "agent"], "agent");
}

function shutdown() {
  for (const child of children) {
    if (!child.killed) {
      if (process.platform === "win32") {
        spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
          stdio: "ignore",
          shell: false,
        });
      } else {
        child.kill("SIGTERM");
      }
    }
  }
}

process.on("SIGINT", () => {
  shutdown();
  process.exit(0);
});
process.on("SIGTERM", () => {
  shutdown();
  process.exit(0);
});

void main();

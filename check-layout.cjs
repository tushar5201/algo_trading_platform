#!/usr/bin/env node
/* check-layout.cjs
 * Run from the repo root (works in agent_platform and algo_trading_platform).
 *   node check-layout.cjs        report only
 *   node check-layout.cjs --fix  apply the safe renames (never touches file contents)
 * Exit code 1 if any ERROR remains.
 */
const fs = require("fs");
const path = require("path");

const root = process.cwd();
const FIX = process.argv.includes("--fix");
const SKIP = new Set(["node_modules", ".git", ".venv", "venv", "dist", "build", "__pycache__", ".pytest_cache", ".ruff_cache"]);
const results = [];
const add = (level, msg) => results.push({ level, msg });
const p = (...a) => path.join(root, ...a);
const exists = (f) => fs.existsSync(f);
const isDir = (f) => exists(f) && fs.statSync(f).isDirectory();
const isFile = (f) => exists(f) && fs.statSync(f).isFile();
const rel = (f) => path.relative(root, f).split(path.sep).join("/");

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

const isTrading = isDir(p("mcp-trading")) && isDir(p("backend"));
const isAgent = isDir(p("core", "agent_platform"));
if (!isTrading && !isAgent) {
  console.error("Not a known repo root. Run this inside agent_platform or algo_trading_platform.");
  process.exit(2);
}

function emptyDir(d) {
  return fs.readdirSync(d).length === 0;
}

function fixRename(from, to) {
  if (!FIX) return false;
  fs.renameSync(from, to);
  return true;
}

// Generic: hyphenated python files (cannot be imported, tests/scripts break)
const pyRoots = ["scripts", "packs", "core", "mcp-trading", "python-engine"].map((d) => p(d)).filter(isDir);
for (const r of pyRoots) {
  for (const f of walk(r)) {
    if (f.endsWith(".py") && path.basename(f).includes("-")) {
      const to = path.join(path.dirname(f), path.basename(f).replace(/-/g, "_"));
      if (exists(to)) { add("ERROR", `${rel(f)} has a hyphen and ${rel(to)} also exists`); continue; }
      if (fixRename(f, to)) add("FIXED", `renamed ${rel(f)} -> ${rel(to)}`);
      else add("ERROR", `${rel(f)} must use underscores -> ${rel(to)}`);
    }
  }
}

// Generic: real secrets next to the code
if (isFile(p(".env"))) add("WARN", ".env exists at repo root. Remove it from any zip you upload or share, and keep it gitignored.");
if (isFile(p("backend", ".env"))) add("WARN", "backend/.env exists. Same rule: never zip or upload it.");
const gi = isFile(p(".gitignore")) ? fs.readFileSync(p(".gitignore"), "utf8") : "";
if (!/^\.env\s*$/m.test(gi) && !/^\*\*\/\.env\s*$/m.test(gi)) add("WARN", ".gitignore does not list .env");

if (isAgent) {
  for (const f of ["core/agent_platform/api.py", "core/agent_platform/service.py", "core/agent_platform/middleware.py",
    "core/agent_platform/guardrails.py", "core/agent_platform/mcp_config.py", "core/agent_platform/store.py",
    "core/agent_platform/config.py", "scripts/serve_scripted.py", "scripts/check_model.py", "scripts/chat_cli.py", "scripts/mcp_check.py"]) {
    if (!isFile(p(...f.split("/")))) add("ERROR", `missing ${f}`);
  }
}

if (isTrading) {
  // 1. agent/mcp_servers.json: compose mounts the underscore name, it must be a FILE
  const wanted = p("agent", "mcp_servers.json");
  const hyphen = p("agent", "mcp-servers.json");
  if (isDir(wanted)) {
    if (isFile(hyphen) && emptyDir(wanted)) {
      if (FIX) {
        fs.rmdirSync(wanted);
        fs.renameSync(hyphen, wanted);
        add("FIXED", "removed empty folder agent/mcp_servers.json and renamed mcp-servers.json to mcp_servers.json");
      } else add("ERROR", "agent/mcp_servers.json is a FOLDER (Docker made it). Remove it, then rename agent/mcp-servers.json to mcp_servers.json");
    } else if (!emptyDir(wanted)) {
      add("ERROR", "agent/mcp_servers.json is a folder and it is NOT empty. Check it by hand, not auto-fixed.");
    } else {
      add("ERROR", "agent/mcp_servers.json is a folder and agent/mcp-servers.json is missing");
    }
  } else if (isFile(wanted)) {
    if (isFile(hyphen)) add("WARN", "agent/mcp-servers.json (hyphen) is a leftover duplicate, delete it");
    try {
      const raw = fs.readFileSync(wanted);
      if (raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf) add("ERROR", "agent/mcp_servers.json has a BOM. Save as plain ASCII/UTF-8 without BOM.");
      const j = JSON.parse(raw.toString("utf8").replace(/^\uFEFF/, ""));
      if (!j.servers || !j.servers.trading) add("ERROR", 'agent/mcp_servers.json needs servers.trading');
    } catch (e) { add("ERROR", "agent/mcp_servers.json is not valid JSON: " + e.message); }
  } else if (isFile(hyphen)) {
    if (fixRename(hyphen, wanted)) add("FIXED", "renamed agent/mcp-servers.json -> agent/mcp_servers.json");
    else add("ERROR", "agent/mcp-servers.json must be named agent/mcp_servers.json (compose mounts the underscore name)");
  } else add("ERROR", "agent/mcp_servers.json is missing");

  // compose still points at the underscore name
  if (isFile(p("docker-compose.yml"))) {
    const c = fs.readFileSync(p("docker-compose.yml"), "utf8");
    if (!c.includes("./agent/mcp_servers.json:")) add("ERROR", "docker-compose.yml does not mount ./agent/mcp_servers.json");
    if (!c.includes('AGENT_REQUIRE_MCP_SERVERS: "true"')) add("WARN", "compose is missing AGENT_REQUIRE_MCP_SERVERS: \"true\"");
  }

  // 3. test file case
  const tdir = p("frontend", "src", "features", "chat", "__tests__");
  const bad = path.join(tdir, "Chatpage.test.tsx");
  const good = path.join(tdir, "ChatPage.test.tsx");
  const names = isDir(tdir) ? fs.readdirSync(tdir) : [];
  if (names.includes("Chatpage.test.tsx")) {
    if (FIX) {
      // two-step rename so it also works on case-insensitive Windows
      fs.renameSync(bad, bad + ".tmp");
      fs.renameSync(bad + ".tmp", good);
      add("FIXED", "renamed Chatpage.test.tsx -> ChatPage.test.tsx");
    } else add("ERROR", "Chatpage.test.tsx should be ChatPage.test.tsx");
  }

  // 4. stream timeout (report only, user may have raised it on purpose)
  const svc = p("backend", "src", "services", "agent.service.ts");
  if (isFile(svc)) {
    const m = fs.readFileSync(svc, "utf8").match(/STREAM_TIMEOUT_MS\s*=\s*([0-9_]+)/);
    if (m && m[1] !== "120_000") add("WARN", `STREAM_TIMEOUT_MS = ${m[1]} (designed value is 120_000 = 2 min). Not auto-fixed, you decide.`);
  }

  // data files that may hold real data
  for (const f of fs.readdirSync(root)) {
    if (/^(baseline|diag)-.*\.json$/.test(f)) add("WARN", `${f} may hold real data. Gitignore or delete before any public push.`);
  }
}

const order = { FIXED: 0, ERROR: 1, WARN: 2 };
results.sort((a, b) => order[a.level] - order[b.level]);
for (const r of results) console.log(`[${r.level}] ${r.msg}`);
const errors = results.filter((r) => r.level === "ERROR").length;
console.log(`\n${isTrading ? "trading" : "agent"} repo: ${errors} error(s), ${results.filter((r) => r.level === "WARN").length} warning(s), ${results.filter((r) => r.level === "FIXED").length} fixed`);
process.exit(errors ? 1 : 0);
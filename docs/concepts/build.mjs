// Builds index.html: every page of this directory in one file that opens from disk, with no server and no network.
// The Markdown is inlined and rendered in the page by `marked`, inlined from node_modules (a dependency of @arcgis/core).
// Run after editing a page: node docs/concepts/build.mjs; `pnpm concepts` builds it and opens it in the browser (--open).

import { spawn } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const store = join(here, "../../node_modules/.pnpm");

/** The navigation, in reading order: a group's title and its pages by path. */
const GROUPS = [
  { title: "", pages: ["README.zh.md"] },
  { title: "产品", pages: ["product/01-overview.zh.md", "product/02-conversation-and-workspace.zh.md", "product/03-builder.zh.md"] },
  {
    title: "技术",
    pages: [
      "tech/01-architecture.zh.md", "tech/02-agents.zh.md", "tech/03-map-session.zh.md", "tech/04-surface-data-model.zh.md",
      "tech/05-panels-and-layout.zh.md", "tech/06-surface-kernel.zh.md",
    ],
  },
  { title: "设计讨论", pages: ["decided-design.zh.md", "faq.zh.md", "open-issues.zh.md"] },
];

const markedDir = readdirSync(store).find((name) => /^marked@\d/.test(name));
if (!markedDir) throw new Error("marked is not in node_modules/.pnpm: run pnpm install first");
const marked = readFileSync(join(store, markedDir, "node_modules/marked/lib/marked.umd.js"), "utf8");

const pages = Object.fromEntries(GROUPS.flatMap((group) => group.pages).map((path) => [path, readFileSync(join(here, path), "utf8")]));
const nav = GROUPS.map((group) => ({ title: group.title, pages: group.pages.map((path) => ({ path, title: pages[path].match(/^# (.+)$/m)?.[1] ?? path })) }));

/** JSON safe inside a <script>. */
const inline = (value) => JSON.stringify(value).replaceAll("<", "\\u003c");

const html = `<!doctype html>
<html lang="zh">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>核心概念</title>
<style>
  :root { color-scheme: light dark; --fg: #1f2328; --muted: #59636e; --line: #d1d9e0; --soft: #f6f8fa; --accent: #0969da; }
  @media (prefers-color-scheme: dark) { :root { --fg: #e6edf3; --muted: #9198a1; --line: #3d444d; --soft: #151b23; --accent: #4493f8; } }
  * { box-sizing: border-box; }
  body { margin: 0; display: flex; font: 15px/1.65 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; color: var(--fg); background: Canvas; }
  nav { position: sticky; top: 0; height: 100vh; overflow-y: auto; flex: 0 0 260px; padding: 24px 16px; border-right: 1px solid var(--line); background: var(--soft); }
  nav h2 { margin: 20px 8px 6px; font-size: 12px; font-weight: 600; color: var(--muted); letter-spacing: .04em; }
  nav a { display: block; padding: 5px 8px; border-radius: 6px; color: var(--fg); text-decoration: none; font-size: 14px; }
  nav a:hover { background: var(--line); }
  nav a.current { background: var(--accent); color: #fff; }
  main { flex: 1; min-width: 0; padding: 32px 48px 96px; }
  article { max-width: 960px; }
  h1 { font-size: 28px; border-bottom: 1px solid var(--line); padding-bottom: 8px; }
  h2 { font-size: 21px; margin-top: 36px; border-bottom: 1px solid var(--line); padding-bottom: 6px; }
  h3 { font-size: 17px; margin-top: 28px; }
  a { color: var(--accent); }
  code { font: 13px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; background: var(--soft); border: 1px solid var(--line); border-radius: 4px; padding: 0 4px; }
  pre { background: var(--soft); border: 1px solid var(--line); border-radius: 8px; padding: 12px 16px; overflow-x: auto; }
  pre code { border: 0; padding: 0; background: none; }
  table { border-collapse: collapse; display: block; overflow-x: auto; margin: 12px 0; }
  th, td { border: 1px solid var(--line); padding: 6px 12px; vertical-align: top; text-align: left; }
  th { background: var(--soft); }
  @media (max-width: 800px) { body { display: block; } nav { position: static; height: auto; border-right: 0; border-bottom: 1px solid var(--line); } main { padding: 24px 16px; } }
</style>
</head>
<body>
<nav id="nav"></nav>
<main><article id="page"></article></main>
<script>${marked}</script>
<script>
  const pages = ${inline(pages)};
  const nav = ${inline(nav)};
  const first = nav[0].pages[0].path;

  /** A link between pages, relative to the page it is on, as the path of the page it opens. */
  function resolve(from, href) {
    const parts = from.split("/").slice(0, -1);
    for (const part of href.split("/")) {
      if (part === "..") parts.pop();
      else if (part !== ".") parts.push(part);
    }
    return parts.join("/");
  }

  document.getElementById("nav").innerHTML = nav.map((group) =>
    (group.title ? "<h2>" + group.title + "</h2>" : "") + group.pages.map((page) =>
      '<a href="#' + page.path + '" data-path="' + page.path + '">' + page.title + "</a>").join("")).join("");

  function show() {
    const path = pages[location.hash.slice(1)] !== undefined ? location.hash.slice(1) : first;
    const page = document.getElementById("page");
    page.innerHTML = marked.parse(pages[path]);
    for (const link of page.querySelectorAll("a[href]")) {
      const href = link.getAttribute("href");
      if (/^[a-z]+:/i.test(href) || href.startsWith("#")) continue;
      const target = resolve(path, href);
      if (pages[target] !== undefined) link.setAttribute("href", "#" + target);
    }
    for (const link of document.querySelectorAll("nav a")) link.classList.toggle("current", link.dataset.path === path);
    document.title = (pages[path].match(/^# (.+)$/m)?.[1] ?? "") + " · 核心概念";
    window.scrollTo(0, 0);
  }

  addEventListener("hashchange", show);
  show();
</script>
</body>
</html>
`;

const out = join(here, "index.html");
writeFileSync(out, html);
console.log(`docs/concepts/index.html: ${Object.keys(pages).length} pages`);

/** The command that opens a file in the default browser, on this platform. */
const OPENER = { darwin: ["open", [out]], win32: ["cmd", ["/c", "start", "", out]] }[process.platform] ?? ["xdg-open", [out]];

if (process.argv.includes("--open")) {
  const [command, args] = OPENER;
  spawn(command, args, { detached: true, stdio: "ignore" })
    .on("error", () => console.log(`Could not open a browser: open ${out} by hand.`))
    .unref();
}

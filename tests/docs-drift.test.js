// scripts/docs-drift.js: which commits since an area's check it lists, which it marks as touching the
// area, which it leaves out, when it refuses an area's commit, and its command line. Runs on a small
// repository of its own.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MARKERS, driftOf, lastChangeOf, readAreas, recordCheck, report, run, unusable } from "../scripts/docs-drift.js";
import { tempDir } from "./temp-dir.js";

const dir = tempDir("docs-drift");
const cwd = pathToFileURL(`${dir}/`);
// no signing, hooks or identity from the machine's git configuration
const git = (...args) => execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd: dir, encoding: "utf8" }).trim();
const commit = (message, files) => {
    for (const [path, text] of Object.entries(files)) {
        mkdirSync(dirname(join(dir, path)), { recursive: true });
        writeFileSync(join(dir, path), text);
    }
    git("add", "-A");
    git("commit", "-q", "-m", message);
    return git("rev-parse", "HEAD");
};
const area = (checked) => ({ checked, watch: [":(glob)packages/*/src/**"], covers: ["docs/"], how: "read the docs" });

git("init", "-q", "-b", "main");
const base = commit("base", { "packages/a/src/a.js": "1", "docs/a.md": "a", [MARKERS]: `${JSON.stringify({ areas: { docs: area("") } })}\n` });
const codeOnly = commit("code only", { "packages/a/src/a.js": "2" });
const both = commit("code and docs", { "packages/b/src/b.js": "1", "docs/a.md": "b" });
commit("tests only", { "packages/a/test/a.test.js": "1" });
const docsOnly = commit("docs only", { "docs/b.md": "b" });
// a squash merge that records a check and changes code: its code is still listed
const recordAndCode = commit("record a check and change code", { "packages/a/src/a.js": "3", [MARKERS]: "{}\n" });

test("lists the commits that changed a watched path, oldest first, and marks those that touched the area", () => {
    assert.deepEqual(driftOf(area(base), cwd).map(({ sha, covered }) => [sha, covered]), [[codeOnly, false], [both, true], [recordAndCode, false]]);
});

test("names the last change to the area, also one that changed no watched path", () => {
    assert.equal(lastChangeOf(area(base), cwd)?.sha, docsOnly);
    assert.equal(lastChangeOf(area(base), cwd, codeOnly), null);
});

test("stops at the given head", () => {
    assert.deepEqual(driftOf(area(base), cwd, codeOnly).map(({ sha }) => sha), [codeOnly]);
});

test("the report counts the commits that also changed the area and says how to check it", () => {
    const lines = report("docs", area(base), driftOf(area(base), cwd, both));
    assert.match(lines[0], /^docs: 2 commits changed a watched path since \w{8}; 1 of them \(\+\) also changed the area\.$/);
    assert.match(lines[1], /^ {4}\w{8} \d{4}-\d\d-\d\d code only$/);
    assert.match(lines[2], /^ {2}\+ \w{8} \d{4}-\d\d-\d\d code and docs$/);
    assert.match(lines[3], /read the docs\. Then: node scripts\/docs-drift\.js --checked docs$/);
    const withLast = report("docs", area(base), driftOf(area(base), cwd, both), lastChangeOf(area(base), cwd));
    assert.match(withLast[3], /^ {2}Last change to the area: \w{8} \d{4}-\d\d-\d\d docs only$/);
    assert.deepEqual(report("docs", area(both), []), [`docs: no watched path changed since ${both.slice(0, 8)}.`]);
});

test("refuses a commit that is not in the clone or not an ancestor of HEAD", () => {
    assert.equal(unusable(base, cwd), null);
    assert.match(unusable("0".repeat(40), cwd), /not in this clone/);
    git("checkout", "-q", "-b", "side", base);
    const side = commit("side", { "packages/a/src/a.js": "side" });
    git("checkout", "-q", "main");
    assert.match(unusable(side, cwd), /not an ancestor of HEAD/);
});

test("--checked records the commit and keeps the rest of the area", () => {
    writeFileSync(join(dir, MARKERS), `${JSON.stringify({ areas: { docs: area(base) } })}\n`);
    assert.equal(recordCheck("docs", codeOnly, cwd), codeOnly);
    assert.deepEqual(readAreas(cwd).docs, area(codeOnly));
    assert.throws(() => recordCheck("nope", codeOnly, cwd), /no area "nope"/);
    assert.equal(readFileSync(join(dir, MARKERS), "utf8"), `${JSON.stringify({ areas: { docs: area(codeOnly) } }, null, 4)}\n`);
});

test("--checked without a commit takes the merge base with origin/main, and says what to do without one", () => {
    writeFileSync(join(dir, MARKERS), `${JSON.stringify({ areas: { docs: area(base) } })}\n`);
    assert.throws(() => recordCheck("docs", undefined, cwd), /no merge base of HEAD and origin\/main: name the commit/);
    git("update-ref", "refs/remotes/origin/main", both);
    assert.equal(recordCheck("docs", undefined, cwd), both);
    assert.throws(() => recordCheck("docs", "no-such-rev", cwd), /no-such-rev is no commit/);
});

test("the command line reports every area, refuses unknown areas and flags, and records a check", () => {
    writeFileSync(join(dir, MARKERS), `${JSON.stringify({ areas: { docs: area(base) } })}\n`);
    assert.match(run([], cwd)[0], /^docs: 3 commits changed a watched path/);
    assert.throws(() => run(["nope"], cwd), /no area "nope"/);
    assert.throws(() => run(["--help"], cwd), /^Error: usage:/);
    assert.throws(() => run(["--checked"], cwd), /^Error: usage:/);
    assert.deepEqual(run(["--checked", "docs", codeOnly], cwd), [`docs: checked at ${codeOnly}.`]);
});

test("the script exits 2 with the message on an error", () => {
    const script = new URL("../scripts/docs-drift.js", import.meta.url);
    const result = spawnSync(process.execPath, [fileURLToPath(script), "--help"], { encoding: "utf8" });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /^usage: node scripts\/docs-drift\.js/);
});

test("every area of the repository names a full commit, what it watches, what it covers and how to check it", () => {
    const root = new URL("../", import.meta.url);
    for (const [name, { checked, watch, covers, how }] of Object.entries(readAreas(root))) {
        assert.match(checked, /^[0-9a-f]{40}$/, name);
        assert.ok(watch.length && covers.length && how, name);
    }
});

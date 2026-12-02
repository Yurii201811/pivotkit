// Docs drift: which commits changed what the docs show since someone last checked the docs against
// the code. The per-pull-request checks (whole-change-check.js, the docs tests) ask each change to
// update its own pages; this one looks back over many changes, for what slips through all of them:
// screenshots taken before ten UI changes, a page nobody re-read since the last release walk.
//
// scripts/docs-checked.json holds one entry per area: the commit on main at which the area was last
// checked ("checked"), the paths whose change can make it wrong ("watch") and the paths it consists
// of ("covers"), all as git pathspecs, and how to check it again ("how"). Nothing else is stored: the
// list of commits is computed from git each time, so it never needs to be kept or pruned.
//
//   node scripts/docs-drift.js [area...]                 the commits since each area's check
//   node scripts/docs-drift.js --checked <area> [<rev>]  record a check at <rev>, default the merge
//                                                        base of HEAD and origin/main
//
// It reports and exits 0; it exits 2 when an area's commit is not in this clone (a shallow clone:
// fetch with full history) or not an ancestor of HEAD. A commit that changed docs-checked.json is
// left out: that is the commit that recorded a check. Record a check at a commit on main, never at a
// pull request's own commit: a squash merge makes that one unreachable.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { isMain } from "./is-main.js";

/** The file with the areas, relative to the repository root. */
export const MARKERS = "scripts/docs-checked.json";

const root = new URL("../", import.meta.url);

/**
 * Runs git in `cwd` and returns its output without the trailing newline.
 * @param {string[]} args
 * @param {string | URL} cwd
 */
const git = (args, cwd) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trimEnd();

/**
 * Why `rev` cannot be an area's checked commit in the clone at `cwd`, or null when it can.
 * @param {string} rev
 * @param {string | URL} cwd
 */
export function unusable(rev, cwd) {
    try {
        git(["cat-file", "-e", `${rev}^{commit}`], cwd);
    } catch {
        return `commit ${rev} is not in this clone (a shallow clone? fetch the full history)`;
    }
    try {
        git(["merge-base", "--is-ancestor", rev, "HEAD"], cwd);
    } catch {
        return `commit ${rev} is not an ancestor of HEAD`;
    }
    return null;
}

/**
 * The commits after `checked` up to `head` that changed a `watch` path, oldest first, each with
 * whether it also changed a `covers` path. Commits that changed the markers file are left out.
 * @param {{ checked: string, watch: string[], covers: string[] }} area
 * @param {string | URL} cwd
 * @param {string} [head]  the last commit to look at
 * @returns {{ sha: string, date: string, subject: string, covered: boolean }[]}
 */
export function driftOf({ checked, watch, covers }, cwd, head = "HEAD") {
    const recorded = new Set(commitsOf(checked, head, [MARKERS], cwd).map(({ sha }) => sha));
    const covered = new Set(commitsOf(checked, head, covers, cwd).map(({ sha }) => sha));
    return commitsOf(checked, head, watch, cwd).filter(({ sha }) => !recorded.has(sha)).map((c) => ({ ...c, covered: covered.has(c.sha) }));
}

/**
 * The last commit after `checked` up to `head` that changed a `covers` path, or null: a refresh of
 * the area alone, such as screenshots taken again, changes no watched path and is not in driftOf().
 * @param {{ checked: string, covers: string[] }} area
 * @param {string | URL} cwd
 * @param {string} [head]
 */
export const lastChangeOf = ({ checked, covers }, cwd, head = "HEAD") => commitsOf(checked, head, covers, cwd).at(-1) ?? null;

/**
 * The commits after `from` up to `to` that changed one of `paths`, oldest first.
 * @param {string} from
 * @param {string} to
 * @param {string[]} paths  git pathspecs
 * @param {string | URL} cwd
 * @returns {{ sha: string, date: string, subject: string }[]}
 */
function commitsOf(from, to, paths, cwd) {
    return git(["log", "--reverse", "--format=%H%x09%cs%x09%s", `${from}..${to}`, "--", ...paths], cwd)
        .split("\n").filter(Boolean).map((line) => {
            const [sha, date, subject] = line.split("\t");
            return { sha, date, subject };
        });
}

/**
 * The report of one area, as lines.
 * @param {string} name
 * @param {{ checked: string, how: string }} area
 * @param {ReturnType<typeof driftOf>} commits
 * @param {ReturnType<typeof lastChangeOf>} [last]  the last change to the area itself
 */
export function report(name, { checked, how }, commits, last = null) {
    const short = checked.slice(0, 8);
    if (commits.length === 0) return [`${name}: nothing changed since ${short}.`];
    const open = commits.filter((c) => !c.covered).length;
    return [
        `${name}: ${commits.length} commits since ${short} changed what it shows; ${open} of them did not touch it.`,
        ...commits.map((c) => `  ${c.covered ? "+" : " "} ${c.sha.slice(0, 8)} ${c.date} ${c.subject}`),
        ...(last ? [`  Last change to it: ${last.sha.slice(0, 8)} ${last.date} ${last.subject}`] : []),
        `  To check: ${how}. Then: node scripts/docs-drift.js --checked ${name}`,
    ];
}

/**
 * Reads the areas from the markers file.
 * @param {string | URL} cwd
 * @returns {Record<string, { checked: string, watch: string[], covers: string[], how: string }>}
 */
export const readAreas = (cwd) => JSON.parse(readFileSync(new URL(MARKERS, cwd), "utf8")).areas;

/**
 * Records a check of `name` at `rev` in the markers file.
 * @param {string} name
 * @param {string | undefined} rev
 * @param {string | URL} cwd
 */
export function recordCheck(name, rev, cwd) {
    const file = JSON.parse(readFileSync(new URL(MARKERS, cwd), "utf8"));
    if (!file.areas[name]) throw new Error(`docs-drift: no area "${name}" in ${MARKERS}`);
    const sha = git(["rev-parse", "--verify", rev ? `${rev}^{commit}` : git(["merge-base", "HEAD", "origin/main"], cwd)], cwd);
    const why = unusable(sha, cwd);
    if (why) throw new Error(`docs-drift: ${why}`);
    file.areas[name].checked = sha;
    writeFileSync(new URL(MARKERS, cwd), `${JSON.stringify(file, null, 4)}\n`);
    return sha;
}

if (isMain(import.meta.url)) {
    const args = process.argv.slice(2);
    try {
        if (args[0] === "--checked") {
            console.log(`${args[1]}: checked at ${recordCheck(args[1], args[2], root)}.`);
        } else {
            const areas = readAreas(root);
            for (const name of args.length ? args : Object.keys(areas)) {
                const area = areas[name];
                if (!area) throw new Error(`docs-drift: no area "${name}" in ${MARKERS}`);
                const why = unusable(area.checked, root);
                if (why) throw new Error(`docs-drift: ${name}: ${why}`);
                console.log(report(name, area, driftOf(area, root), lastChangeOf(area, root)).join("\n"));
            }
        }
    } catch (error) {
        console.error(error instanceof Error ? error.message : error);
        process.exitCode = 2;
    }
}

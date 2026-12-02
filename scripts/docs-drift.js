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
//   npm run docs:drift [-- area...]                      the commits since each area's check
//   node scripts/docs-drift.js --checked <area> [<rev>]  record a check at <rev>, default the merge
//                                                        base of HEAD and origin/main
//
// The list is a set of candidates for a person to read: a watched path is a guess at what can make
// the area wrong, and many commits that touch it change nothing the area shows. "+" marks a commit
// that also changed the area itself, which says it was touched, not that it was checked whole.
// "Last change to it" is the newest change to the area, such as screenshots taken again.
//
// It reports and exits 0; it exits 2 on a wrong argument, and when an area's commit is not in this
// clone or not an ancestor of HEAD (often a shallow clone: fetch the full history). Record a check at
// a commit on main, never at a pull request's own commit: a squash merge makes that one unreachable.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { isMain } from "./is-main.js";

/** The file with the areas, relative to the repository root. */
export const MARKERS = "scripts/docs-checked.json";

const USAGE = "usage: node scripts/docs-drift.js [area...] | --checked <area> [<rev>]";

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
    const shallow = git(["rev-parse", "--is-shallow-repository"], cwd) === "true" ? " (a shallow clone: fetch the full history)" : "";
    try {
        git(["cat-file", "-e", `${rev}^{commit}`], cwd);
    } catch {
        return `commit ${rev} is not in this clone${shallow}`;
    }
    try {
        git(["merge-base", "--is-ancestor", rev, "HEAD"], cwd);
    } catch {
        return `commit ${rev} is not an ancestor of HEAD${shallow}`;
    }
    return null;
}

/**
 * The commits after `checked` up to `head` that changed a `watch` path, oldest first, each with
 * whether it also changed a `covers` path.
 * @param {{ checked: string, watch: string[], covers: string[] }} area
 * @param {string | URL} cwd
 * @param {string} [head]  the last commit to look at
 * @returns {{ sha: string, date: string, subject: string, covered: boolean }[]}
 */
export function driftOf({ checked, watch, covers }, cwd, head = "HEAD") {
    const covered = new Set(commitsOf(checked, head, covers, cwd).map(({ sha }) => sha));
    return commitsOf(checked, head, watch, cwd).map((c) => ({ ...c, covered: covered.has(c.sha) }));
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
            const [sha, date, ...subject] = line.split("\t");
            return { sha, date, subject: subject.join("\t") };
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
    if (commits.length === 0) return [`${name}: no watched path changed since ${short}.`];
    const touched = commits.filter((c) => c.covered).length;
    return [
        `${name}: ${commits.length} commits changed a watched path since ${short}; ${touched} of them (+) also changed the area.`,
        ...commits.map((c) => `  ${c.covered ? "+" : " "} ${c.sha.slice(0, 8)} ${c.date} ${c.subject}`),
        ...(last ? [`  Last change to the area: ${last.sha.slice(0, 8)} ${last.date} ${last.subject}`] : []),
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
 * The commit a check is recorded at: `rev`, or the merge base of HEAD and origin/main.
 * @param {string | undefined} rev
 * @param {string | URL} cwd
 */
function checkedCommit(rev, cwd) {
    try {
        return git(["rev-parse", "--verify", `${rev ?? git(["merge-base", "HEAD", "origin/main"], cwd)}^{commit}`], cwd);
    } catch {
        throw new Error(rev ? `docs-drift: ${rev} is no commit` : "docs-drift: no merge base of HEAD and origin/main: name the commit, --checked <area> <rev>");
    }
}

/**
 * Records a check of `name` at `rev` in the markers file.
 * @param {string} name
 * @param {string | undefined} rev
 * @param {string | URL} cwd
 */
export function recordCheck(name, rev, cwd) {
    const file = JSON.parse(readFileSync(new URL(MARKERS, cwd), "utf8"));
    if (!Object.hasOwn(file.areas, name)) throw new Error(`docs-drift: no area "${name}" in ${MARKERS}`);
    const sha = checkedCommit(rev, cwd);
    const why = unusable(sha, cwd);
    if (why) throw new Error(`docs-drift: ${why}`);
    file.areas[name].checked = sha;
    writeFileSync(new URL(MARKERS, cwd), `${JSON.stringify(file, null, 4)}\n`);
    return sha;
}

/**
 * Runs the command line in the clone at `cwd`; returns the lines to print, throws on an error.
 * @param {string[]} args
 * @param {string | URL} cwd
 */
export function run(args, cwd) {
    if (args[0] === "--checked") {
        if (args.length < 2 || args.length > 3) throw new Error(USAGE);
        return [`${args[1]}: checked at ${recordCheck(args[1], args[2], cwd)}.`];
    }
    if (args.some((arg) => arg.startsWith("-"))) throw new Error(USAGE);
    const areas = readAreas(cwd);
    return (args.length ? args : Object.keys(areas)).flatMap((name) => {
        if (!Object.hasOwn(areas, name)) throw new Error(`docs-drift: no area "${name}" in ${MARKERS}`);
        const area = areas[name];
        const why = unusable(area.checked, cwd);
        if (why) throw new Error(`docs-drift: ${name}: ${why}`);
        return report(name, area, driftOf(area, cwd), lastChangeOf(area, cwd));
    });
}

if (isMain(import.meta.url)) {
    try {
        console.log(run(process.argv.slice(2), root).join("\n"));
    } catch (error) {
        console.error(error instanceof Error ? error.message : error);
        process.exitCode = 2;
    }
}

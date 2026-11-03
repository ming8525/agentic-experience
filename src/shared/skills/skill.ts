/**
 * Guidance a model reads only if it decides to.
 *
 * Three places a rule can live, and the deciding question is *what happens if
 * the model never reads it?* Code holds everything enforceable. The system
 * prompt holds what a builder cannot design without — the job, the submission
 * protocol, the capability catalogue. A skill holds reference: long,
 * situational, and loaded on demand.
 *
 * So a skill is explicitly the weakest of the three. `deepagents` injects only
 * a skill's name and description into the prompt and leaves the body behind a
 * `read_file`, which is the point — it keeps the prompt small — and also the
 * cost: a constraint expressed as a skill is a suggestion. Nothing that must
 * hold belongs here.
 *
 * What does belong here is **guidance shipped by whoever implements a
 * capability**. The same line is already drawn for declarations: a provider
 * declares its own interface because it is the only thing that knows. Advice is
 * the same claim one step further — the map knows that `focusPlace` is a camera
 * move and so a poor last turn, and the builder's prompt must not hard-code
 * knowledge about providers it has never heard of.
 *
 * The body is a `SKILL.md` per the Agent Skills format, read from a real file
 * rather than a template literal, so the person who maintains a provider
 * maintains its guidance in the form everything else reads it in.
 */

const FRONT_MATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;
/** The Agent Skills name rule, which is also the directory name. */
const SKILL_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export interface AgentSkill {
  readonly name: string;
  readonly description: string;
  /** The whole `SKILL.md`, front matter included — what `read_file` returns. */
  readonly body: string;
}

/** Where the skills middleware is pointed. One directory, scanned. */
export const SKILL_SOURCES: readonly string[] = ["/skills/"];

/**
 * Reads one `SKILL.md`.
 *
 * The front matter is validated here rather than trusted, because a skill whose
 * name does not match its directory is silently dropped by the middleware — a
 * failure that looks exactly like a model choosing not to read it.
 */
export function readSkill(source: string, at: string): AgentSkill {
  const match = FRONT_MATTER.exec(source);
  if (!match) throw new Error(`${at} has no YAML front matter, so it is not a SKILL.md`);
  const fields = new Map<string, string>();
  for (const line of match[1]!.split(/\r?\n/)) {
    const separator = line.indexOf(":");
    if (separator > 0) fields.set(line.slice(0, separator).trim(), line.slice(separator + 1).trim());
  }
  const name = fields.get("name") ?? "";
  const description = fields.get("description") ?? "";
  if (!SKILL_NAME.test(name)) {
    throw new Error(`${at} declares name "${name}", which is not lowercase-and-hyphens`);
  }
  if (description.length < 1 || description.length > 1024) {
    throw new Error(`${at} needs a description of 1–1024 characters saying what it is for and when to read it`);
  }
  return { name, description, body: source };
}

/**
 * One file entry, in the shape `StateBackend` reads out of `invoke`'s state.
 *
 * Mutably typed on purpose: the harness's own `FileData` is, and a readonly
 * version of it is not assignable to the state update `invoke` accepts.
 */
export interface SeededFile {
  content: string[];
  created_at: string;
  modified_at: string;
}

/**
 * The files to seed on `invoke`, keyed by the path the prompt will cite.
 *
 * `timestamp` is an argument rather than `new Date()` so that two invocations
 * with the same skills produce byte-identical state, which keeps a turn
 * reproducible in a test.
 */
export function skillFiles(
  skills: readonly AgentSkill[],
  timestamp = "1970-01-01T00:00:00.000Z",
): Record<string, SeededFile> {
  const files: Record<string, SeededFile> = {};
  for (const skill of skills) {
    files[`/skills/${skill.name}/SKILL.md`] = {
      content: skill.body.split(/\r?\n/),
      created_at: timestamp,
      modified_at: timestamp,
    };
  }
  return files;
}

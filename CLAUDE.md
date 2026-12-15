# Collection Monitoring

Project notes live in the Obsidian vault `C:\Users\Justine\Desktop\obs_vault\projects`
(add it with `/add-dir C:\Users\Justine\Desktop\obs_vault\projects` if it is not already available):

- `Projects/collection-monitoring/Overview.md` — purpose, stack, code location, commands, local Laragon setup
- `Projects/collection-monitoring/Progress.md` — current state, known issues, next tasks
- `Projects/collection-monitoring/Decisions.md` — important decisions and their reasons

- Read Overview and Progress before substantial work; check Decisions before changing an earlier choice.
- After a meaningful task, update Progress (current state, known issues, next tasks) and its `updated` property.
- Record significant decisions in Decisions (newest first, with date and reason).
- Keep notes concise. Never store secrets (keys, passwords, tokens, `.env` values) or unnecessary personal data.
- Change only `Projects/collection-monitoring/`; use path-qualified wikilinks such as `[[Projects/collection-monitoring/Progress|Progress]]`.
- Follow the format of the existing notes: YAML properties (`title`, `project`, `type`, `updated`, `tags`), then Markdown.
  The vault has no shared `Guides/` or `.claude/skills/` yet.
- Obsidian CLI (`obsidian`, Obsidian must be running): read with
  `obsidian vault=projects read path=Projects/collection-monitoring/Progress.md`; check links with
  `obsidian vault=projects unresolved`. Never use its delete, plugin, theme, sync, eval or dev commands.

## Local environment (Laragon)

- Node, npm and Git come from Laragon (`C:\laragon\bin\nodejs\node-v22`, `C:\laragon\bin\git\cmd`) on the user PATH.
- MySQL 8.4.3: `C:\laragon\bin\mysql\mysql-8.4.3-winx64`, started from the Laragon window; `root`, no password, port 3306,
  database `collection_monitoring`.
- Configuration: `.env.local` at the repository root (ignored by Git).

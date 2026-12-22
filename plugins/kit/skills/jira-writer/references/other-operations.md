# Commenting, reading and editing an existing issue

## Commenting on an existing issue

Use when the user asks to leave a comment on a Jira issue («оставь комментарий в ABC-123», «напиши в тикет»). Session check: step 1 of «Creating the issue in Jira».

1. Write the comment in Russian, Jira Wiki Markup (same formatting rules as the issue body; no `h2.`, no headings unless needed). Keep it short.
2. Save it to `tmp/drafts/<issue-key>.comment.txt` and run `node <base>/../../tools/jira/cli/main.mts draft lint tmp/drafts/<issue-key>.comment.txt --kind markup`. Exit code `1` — fix the listed errors and repeat.
3. Show the text in chat and ask «Добавить комментарий в <KEY>?». Run the command only after an explicit yes — a comment is visible to other people and the CLI cannot take it back.
4. `node <base>/../../tools/jira/cli/main.mts comment <KEY> --body-file tmp/drafts/<issue-key>.comment.txt` (add `--no-dry-run` when `jira.dryRun` is on and the user said yes). stdout: `{"key","url","result"}` — tell the user the link.
5. Exit code `5` — the comment may or may not have been added: **do not retry** yet, run `get <KEY> --with-comments` and look for your text in `comments[].body`. Found — tell the user it was published and give the link. Not found, `commentsTruncated: true` or the read failed — do not resend on your own: say what the check showed and ask the user. Other codes — as in «Creating the issue in Jira». Delete the temporary file after a successful run.

## Reading an issue

`node <base>/../../tools/jira/cli/main.mts get <KEY> --with-description --with-attachments` returns the card, the raw description and `attachments`. Images are saved to `tmp/jira/<KEY>/` of the project (`attachments[].path`): open them, the description refers to them as `!<filename>!`. Other files are only listed. `--with-comments` adds `comments` (`author`, `created`, raw `body`); `commentsTruncated: true` means Jira returned only part of them.

For the subtasks of an issue add `--with-subtasks`: `subtasks[]` holds `key`, `title`, `issueStatus` and `issueType`; an empty list means there are none.

## Editing an existing issue (title and description)

Use when the user asks to change the title or description of an existing Jira issue («поправь описание ABC-123», «переименуй задачу»). Only these two fields; nothing else is editable through the CLI.

1. Read the current state: `node <base>/../../tools/jira/cli/main.mts get <KEY> --with-description` → `title`, `description` (raw Wiki Markup).
2. Write the new version into `tmp/drafts/<KEY>-edit.md` in the same two-fenced-blocks format as a new issue (title, then body), changing only what the user asked for; keep the rest of the text as it was. Run `draft lint` on it (as in «After output» step 2) and approve it in Plannotator (`--gate`, version history on). If the user asked to change only one field, still show both blocks, but pass only that field to the CLI.
3. After `approved`, ask «Записать изменения в <KEY>?»; run `edit` only after an explicit yes.
4. `draft split tmp/drafts/<KEY>-edit.md`, then `node <base>/../../tools/jira/cli/main.mts edit <KEY> [--title-file <title.txt>] [--body-file <body.txt>]` — pass only the files of the fields that changed. stdout: `{"key","url","result","changed"}`; `unchanged` means Jira already had these values.
5. Exit code `5` — do not retry, ask the user to check the issue. Delete the temporary files after a successful run.

Both commands accept `--dry-run` (visible window, nothing saved) and honour `jira.dryRun` exactly like `create`.

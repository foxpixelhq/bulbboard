---
name: bulbboard-park-finding
description: Use when a session notices a bug, UX problem, security lead, missing test or tech debt outside its current task. Parks it in Bulbboard's findings inbox with its evidence instead of fixing it on the current branch.
---

# Park a finding

You noticed something that is not part of the task you were given. Do not fix it on this branch and
do not drop it. Park it, then continue your task.

## 1. Check you have evidence

A finding needs at least one of:

- a failing test, with its name and the failing output
- a command and its output, or a request and its response
- the code itself, quoted with `file:line`
- a CI run URL

No evidence, no finding. Bulbboard refuses findings without it.

## 2. Write one JSON file

Write a new file to the findings folder: the one your Bulbboard brief names, else the `findingsDir` in `~/.config/bulbboard/settings.json`, else `~/.claude/findings/`
(create the folder if it is missing). Name it
`<UTC time as YYYYMMDD-HHMMSS>-<short-slug>.json`, for example `20261027-141502-login-race.json`.
Never edit or overwrite a file that is already there; one finding is one file.

```json
{
  "type": "bug",
  "title": "Login form submits twice on a slow network",
  "repo": "web-app",
  "place": "src/login/LoginForm.tsx:88",
  "evidence": [
    "npx playwright test login.spec.ts:41 fails 3 of 10 runs: 'expected 1 request, got 2'",
    "onSubmit is attached to both the form and the button (LoginForm.tsx:88 and :112)"
  ],
  "foundBy": { "session": "<your session name>", "task": "<the task you were working on>" },
  "status": "new",
  "createdAt": "<UTC time, ISO 8601>"
}
```

- `type`: one of `bug`, `ux`, `security`, `test-gap`, `tech-debt`
- `repo`: the repo folder name; `place`: `file:line` when there is one
- `evidence`: a string or a list of strings, as in step 1
- never put secrets, tokens, passwords or personal data in the file; describe where they are instead

## 3. Security findings

Park them like any other finding and say nothing about them anywhere else: no comment, no message,
no issue. They stay on this machine until the user decides.

## 4. Go back to your task

Mention in one line of your reply that you parked a finding and its file name. Then carry on.

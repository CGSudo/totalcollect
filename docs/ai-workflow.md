# How AI was used here

CG Sudo decided what to build, chose between options and tested in Premiere. AI coding assistants wrote most of the code and docs. Private projects were used for the first tests and stay private. The public tests use invented ones.

## The way of working

1. **Write the request as a numbered list.** Each item ends as done, blocked with a reason, or skipped by the owner. Nothing disappears quietly.
2. **One assistant plans and checks, others do bounded tasks.** Each task names its files, its limits and what done looks like.
3. **A second model reviews big decisions** without seeing the first one's answer.
4. **JavaScript first, Rust second.** The parity check compares every file, so "looks the same" is never the test.
5. **Proof before "done".** Run the tests, read the output, and render the After Effects comps where it matters.
6. **Write down decisions with the reason** in [decisions.md](decisions.md), so the next assistant does not undo them.

## What we learned

- Ask for the smallest change that fully works. Assistants tend to add options nobody asked for.
- Name what must not change. "Originals are never modified" and "keep the `ascendcount_*` keys" prevented real mistakes.
- Save facts about file formats as soon as they are proven. They cost the most to find again.
- Mark guesses in the code. Search for `unverified:` to see what still needs a real test.
- Keep a short entry file. An assistant that reads [AGENTS.md](../AGENTS.md) finds the right file without reading the whole project.

## Skills

A skill is a set of written instructions an AI assistant loads for one kind of task. None is needed to work on TotalCollect, and none is copied into this repository. These are the main ones from the owner's setup that fit this project. Each has its own author and licence, so read them before you install.

| Skill | What it is for | Where to get it |
| --- | --- | --- |
| ponytail | The smallest change that fully solves the task | [DietrichGebert/ponytail](https://github.com/DietrichGebert/ponytail) |
| unlazy | A checklist to finish every part of a long task | [Leonxlnx/unlazy](https://github.com/Leonxlnx/unlazy) |
| tdd, diagnosing-bugs, codebase-design | Test first, find the cause of a bug, shape modules | [mattpocock/skills](https://github.com/mattpocock/skills) |
| context7 | Current documentation for libraries and Adobe's APIs | [upstash/context7](https://github.com/upstash/context7) |
| caveman | Short replies, to save reading and cost | [JuliusBrussee/caveman](https://github.com/JuliusBrussee/caveman) |
| humanizer, stop-slop | Remove AI habits from written text | [blader/humanizer](https://github.com/blader/humanizer), [hardikpandya/stop-slop](https://github.com/hardikpandya/stop-slop) |
| unslop | Find and fix a generic, AI-made look in a screen | [heydamir/unslop](https://github.com/heydamir/unslop) |
| hyperframes, lemo-opuscar, brag | Films made from code, for the intro film | [heygen-com/hyperframes](https://github.com/heygen-com/hyperframes), [lemomo-ai/lemo-opuscar](https://github.com/lemomo-ai/lemo-opuscar), [latent-spaces/brag](https://github.com/latent-spaces/brag) |

Follow the install steps in each repository. In Claude Code, a skill is a folder with a `SKILL.md` file in `~/.claude/skills`.

## Start an assistant on this project

Open the repository folder and give it a prompt like this:

```text
Read AGENTS.md, then docs/architecture.md. I want to <your change>.
List the files you will touch and the tests you will add before you edit.
Follow "Add a feature, step by step" in docs/development.md.
Use only the invented projects in fixtures/.
```

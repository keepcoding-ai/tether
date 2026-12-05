---
name: todo
argument-hint: "[file] [--focus] [--pad]"
description: >-
  Adopts a markdown file as the todo SHARED with the user: the board where they see, at a glance, what I am doing, what depends on them and what was left for them. I keep the file alive at every step; they answer in writing inside the file, and I read, apply and clear the answers. Use when the user calls this skill (with or without a file, with --focus or --pad) or asks 'usa esse arquivo como todo', 'mantém a lista atualizada pra eu acompanhar', 'anota no arquivo o que precisa de mim'. Also when they ask to SEE the todo ('me mostra o todo', 'abre o todo', 'cadê a lista'): I bring the note to the front.
---

# todo

Usage: `todo [file] [--focus] [--pad]`. Arguments of this call: `$ARGUMENTS`

The todo file is the user's board. They come back to the chat and, without asking me anything, see at a glance:
1. what I am doing;
2. what depends on them and got lost in the conversation;
3. what was left for them, does not affect me and got lost in the conversation.

Every decision about the file follows this rule.

## The environment

When the environment has `TETHER_TAB_URL`, I am in a tether pane and I also have:
- `TETHER_OPEN_CWD`: the folder this pane was opened in. It is fixed and does not follow `cd`; I never use the current directory in its place.
- `TETHER_CLI`: the tether CLI script. I always run `node "$TETHER_CLI" <command>`, because `tether` may not be on the PATH.

Without `TETHER_TAB_URL`, there is no pad and no focus: the todo is just the file, and instead of showing the note I state its path.

## What each call does

| call | what I do |
|---|---|
| no arguments, no todo in this conversation | I create `$TETHER_OPEN_CWD/.tether/notes/YYYY-MM-DD-<subject>.md` with the skeleton and take it to the pane's pad (`focus --pad`) |
| no arguments, with a todo | nothing to do: I say in one line which file is the todo |
| `--focus` | I bring the todo to the front, wherever it is (showing the todo is the user's request): `node "$TETHER_CLI" focus "<file>" --front` |
| `--pad` | I take the todo to the pane's pad, without taking over their screen: `node "$TETHER_CLI" focus "<file>" --pad` (without `--front`: the note enters the pad without switching desk or opening the bar, and the tab signals it). If it was open on the desk, it leaves the desk and goes to the pad |
| `<file>` | that file becomes the todo, wherever it lives (even outside the project). The previous todo stays as it is and is simply no longer maintained. If the file does not exist, I create it with the skeleton; if it exists, I respect its format and fill it in |

Arguments combine: `todo d:/my-note.md --pad` switches the todo to that file, creates or fills it, and takes it to the pane's pad with focus.

Details:
- **Name of a new file:** today's date and a short kebab-case subject of what we are doing. If the name exists, I append `-2`, `-3`… I create the folder if missing. Outside tether, with no file given, I ask which file to use and do not invent a path.
- **Switch:** I say in one line "switched the todo: `<old>` → `<new>`". If the old one had open items, I ask whether to carry them to the new one.
- **Path for the CLI:** I pass the absolute path of the file, with `/`. `focus` requires the file to exist already: I create first, focus after.
- **After showing it,** I do not repeat the content in the chat; at most one line saying I opened it.

## When adopting

1. **I read the file.** If it already has a format (header, checkbox style), I fill in within it. If it does not exist, I create it with the skeleton.
2. **Agent tab:** in tether, right below the title goes the line `> Agent tab: <output of node "$TETHER_CLI" link>`. Clicking it brings my pane to the front. If the line exists with another link, I replace it with mine.
3. **Purpose:** the frontmatter states the reason for the work. If the file has no frontmatter, I add the skeleton's at the top, without touching the rest. If it already has its own frontmatter, I add only the missing fields. I fill in `why` and `done_when` from the conversation; if I do not know the reason, I ask the user through the 🚨 instead of inventing it.
4. **I fill in the real state** of the work, not what I imagine is done.
5. I say in one line that I adopted the file and show the note (per the table above).

## Skeleton

```markdown
---
todo: <subject-in-kebab-case>
agent: tether://tab/<id>
why: >-
  Whose problem it is, and what changes when it is solved.
done_when:
  - verifiable criterion
  - another verifiable criterion
driver: what decides when there is a conflict
yields: what I sacrifice first
status: running
---

# Todo: <subject>

> Agent tab: tether://tab/<id>

> ## 🚨 I NEED YOU
> _(nothing right now)_

## Plan

- [x] Done item (with the proof or the commit)
- [ ] ▶ Item in progress: what is running now (bottleneck: what limits the flow most, when there is one)
  - why: reason for the item, only when it does not follow from the `why` field
- [ ] Next item
- [ ] Parallel track that does not block the plan

## Yours

- _(nothing right now)_
```

The visible text of the todo (box titles, items, frontmatter values) is written in the language the user speaks to me; the skeleton shows the English form (in Portuguese: `🚨 PRECISO DE VOCÊ`, `Plano`, `Pendências suas`, `Guia do agente`, `_(nada no momento)_`). The frontmatter keys and the `status` values are always in English.

The frontmatter is the purpose: the reason for the work. It lives only there; the body does not repeat it.

| field | what it holds |
|---|---|
| `todo` | subject slug, in kebab-case. Required |
| `agent` | the output of `node "$TETHER_CLI" link` (tether only) |
| `why` | whose problem it is, and what changes when it is solved. Required |
| `done_when` | list of verifiable criteria. Required |
| `driver` | what decides when there is a conflict. Optional |
| `yields` | what I sacrifice first. Optional |
| `status` | one word: `running`, `waiting-user` (there is an item in the 🚨) or `closed` |

There are three boxes, in this order:
1. **🚨 I NEED YOU**, at the top and always present: what blocks me and depends on the user. When empty, it shows `_(nothing right now)_`.
2. **Plan**: my work. `[x]` on what is done, `▶` on what is in progress, and the queue after it. A parallel track is also a plan item. Only one `▶` at a time, unless a parallel track is declared. The item in progress names the bottleneck when there is one, like this: `(bottleneck: …)`. An item gets the sub-line `- why: …` only when its reason does not follow from the `why` field.
3. **Yours**: what belongs to the user and does not block me (e.g. restarting a service when convenient, validating in use something that is already done).

One criterion separates box 1 from box 3: **does this block me?** If without their answer or action I cannot proceed with some item, it goes in the 🚨. If not, it goes in Yours. I never put in the 🚨 what does not block me, and I never leave a task of theirs open outside the file.

## The rules

1. **I update at every step**, in the same step in which it happens: delivery proven → `[x]` with the proof; item started → `▶`; new item agreed → it enters the plan. The file is never behind the chat.
2. **When I depend on the user, I do both things:**
   - in the chat, a striking block: a quote with `## 🚨 I NEED YOU` and numbered items, each with a closed question and my recommendation;
   - in the file, the same item in the 🚨, short, with the way to answer ("answer 'go'", "yes or no").
   I raise only what truly belongs to the user; technical decisions I make myself.
3. **The user answers inside the file**, in lines that start with `=>`, under the item. When they tell me they answered (or I notice a new `=>`):
   - I read the whole file;
   - I apply each answer: it becomes a plan item, closes an item or changes what I am doing;
   - I clear the 🚨: I remove the answered item and the answer; if nothing is left, `_(nothing right now)_` returns;
   - I confirm in the chat, item by item, what I did with each answer.
4. **An item that stopped being the user's leaves the file.**
5. **Before saying in the chat that I noted something,** I check that the line is really in the file.
6. **I edit with care: the file is the user's too.**
   - I reread the file before each write: they may have changed, renamed or moved it (if the path vanished, I look in the same folder and follow the new name).
   - I never overwrite the whole file with a version from memory: I make targeted edits, section by section, preserving what they wrote.
   - I write paths with `/`. A `\` written by a script becomes a broken escape (`\a`, `\f`); I check the result.
7. **I maintain the purpose:**
   - when creating the todo, I fill in `why` and `done_when` from the conversation; if I do not know the reason, I ask the user through the 🚨 instead of inventing it;
   - I keep `status` up to date at every step (`waiting-user` while there is an item in the 🚨);
   - after compacting, I reread the frontmatter before following the plan;
   - if the direction changes, I update `why` and `done_when` and say so in one line.

## Closing

When the plan closes, or the user asks to stop: I check each criterion in `done_when`, set `status: closed`, leave the file in its final state (everything `[x]`, or what stayed pending and why) and say so in one line.

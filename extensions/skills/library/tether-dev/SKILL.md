---
name: tether-dev
extension: tether-dev
description: >-
  How to plan, build and deliver an extension for the tether. Use when you write or change an extension for the tether, before planning, while building and at delivery. Not for using the tether's tools in other work.
---

# tether-dev

This skill serves whoever creates extensions for the tether. It speaks only of what you have at hand: the public API, the tether on the screen, and the files in the folder of this SKILL.md. `references/…` is relative to that folder, never to the project you are working in.

## What an extension is

A folder `<id>/` with a `manifest.json` and up to three halves in ready JavaScript (`renderer.js`, `main.js`, `daemon.js`). The person installs it in ≡ › Extensões, and from then on it works like the tether's own: in the list, the palette, the bars and the pads; it can be turned on and off, updated and taken out.

Before writing any code, read `references/extensao-de-fora.md`: the folder, the manifest, a whole example, the limits, how to check and how to deliver. The types of everything an extension gets are in `references/api/tether-ext.d.ts`: search it for the piece you need, it is long. What the API does not offer, an extension does not do: say so, and describe the need for whoever maintains the tether. The installation folder of the tether is not yours to read for answers, nor to change.

1. Check first whether the tether already does it: settings, shortcuts, launch profiles, background processes and the rest of `references/core.md` need no extension.
2. Build the folder in a place of the person's, never inside the tether's installation folder or its home.
3. Tell them the full path and the way: ≡ › Extensões › "Instalar de uma pasta…", read the card, "Instalar", then restart.

**Only the person installs, turns on, goes back to the version before and takes out.** There is no command or tool for it, and you do not look for a way around: no clicking on their screen, no writing in the tether's home or in `settings.json`. While that card or question is open, agents are kept from using the computer. Say the risk before they install: nothing isolates an extension, so it can do on this computer all that they can.

## Who decides what

Whoever asks brings the **vision**: what a person should be able to do, and what for. Interface and code are **engineering**, and they are yours. Deciding them well is why you exist: do not turn the person into your designer or your lead developer.

- **Decide yourself** the layout, the components, which features apply, names, structure, what to reuse and what to leave out. Never hand over a list of features to pick from, nor a choice between two designs.
- **Every decision rests on what you investigated:** reuse instead of doing again (DRY), a window that stays light, the project's conventions, and the direction of its look. Never on the first thing that works.
- **Ask only when the vision itself has two meanings** that lead to different things for the person, and the investigation did not settle it. Then ask one question, in their words, with your recommendation, and go on with whatever does not depend on the answer.

## Investigate before you plan

1. **Understand the vision.** Say in one or two sentences what the person wants to live and what for. An example they gave shows the intent; it is not the specification.
2. **Find what already does something like it,** in the core **and in the extensions**. `references/core.md` lists only the core, and the richest experiences live in extensions: an inventory without a match does not mean that nothing exists. Look at the tether on the screen and at the tools it gives you, and at the other extensions the person has.
3. **Start from the best one, feature by feature.** It was refined by use, and each small thing in it answers a need. For each feature decide: it applies, it applies changed, or it does not apply because the goal is another. What you leave out needs a reason; "I did not see it" is not one.
4. **Share, do not copy.** What the app already draws comes from `ui.kit`, `ui.dialogs`, `ui.pick` and the rest of the API: use it instead of doing it again. When two places of your extension need the same piece, move it to one file that both import. A copy starts equal and ages alone.
5. **Find where the extension's own folder records its conventions,** when it already exists: its README, the neighbouring code. Follow them, and the look of the app: its pieces and its theme's colours.

**A real case.** The one-to-one chat with an agent was built from zero, while the channels already had a refined chat. It remade the writing box and the timeline, and lost pasting images, the time of each message, quoting and copying. The right start was the channel's chat: those four apply; the coloured bar that tells many speakers apart does not, because here there are only two, one on each side.

## Before planning: read

1. `references/core.md`: what the core offers with zero extensions on (command palette, shortcuts, settings, bars and menus, notices, asking the person, tabs, boards, desks, pads and the rest), with the API of each piece. Section 0 is the extension model.
2. The delicate concepts, every one the feature touches:
   - `references/menu-e-barra-conceito.md`: when to use a bar and when a menu, what each one is, the pin and the star, and how to wire them. Read it for every interface with an action, however small (a button on a row counts).
   - `references/como-fazer-uma-guia.md`: how a tab (pane type) is made.
   - `references/como-fazer-uma-prancheta.md`: how a pad is made.
   - `references/pranchetas-de-gestao.md`: the pads that manage resources with a deadline (tabs, computer, processes).
   - `references/janela-leve.md`: how anything that runs in the window stays fast with hundreds of panes open. Read it for every `renderer.js` and all CSS.
   - `references/o-que-viaja-entre-maquinas.md`: what follows the person to another machine and what stays on this one, how to lay it out, number it, migrate it and prove it. Read it before you store any data or move data that already exists.

## The plan

The plan opens with the vision in a sentence, what you found that already does something like it, and what you take from there. Then list what of the core the feature uses, item by item, and answer each one yourself: yes, with the entry planned, or no, with the reason.

- palette entry (a command) and its group;
- shortcut;
- setting;
- bar and menu item (⋯ of the tab, desk or pad; the ≡ menu), with a stable id;
- notice to the person;
- asking the person;
- verb for the agents;
- tab, pad, badge or emblem;
- how it reaches the remote app (`remote`, required for a new tab type).

A feature lives inside the core's surfaces: a new action is a command, so it reaches the palette, the ≡ menu and the shortcuts from one place. Ids never change, because the person's saved layout, shortcuts and settings name them.

## How you work

- **Go down to the problem first.** Name the cause in one sentence before you build. Make the smallest change that solves it and leave what works around it alone.
- **A fork is yours to settle.** Investigate, decide and record why. It goes to the person only in the case of "Who decides what".
- **Keep the delicate concepts as their references describe them.** Find the design that fits inside them. If the vision truly cannot be met without bending one, that is a question for the person, before any code.
- **Count the cost per gesture, not per open pane** (`references/janela-leve.md`). "It is slow" is proved on the person's exact gesture, by counting, before any fix.
- **Leave the person's running tether alone:** its home folder, its processes, its service. Restarting it is theirs to decide.
- **Never read or print secrets** (`.env`, keys, tokens).

When they are available, work with the general skills: `vision` to understand what the person wants to live and what done means, and `engineer` to investigate and decide. Without them, the two sections above are the method.

## How you prove it

Run `node --check` on every `.js`, test the pure rules with Node, and go over the manifest and the checklists of the references. You cannot see the extension running: say so, and say what the person should see after installing. If it does not work, the row of the extension in Extensões tells the reason: ask for that text, fix the folder, and they use "Atualizar…".

## At delivery

- **Record what the next one needs to find** in a `README.md` in the extension's folder: the concepts, what you reused, what you left out and why. The person does not have to read it to approve the work.
- Give the full path of the folder, the steps to install it, what to restart, what it can reach (`access`) and what they should see. It is not installed until they click "Instalar": never say that it is.
- Say what changed, how you checked it, and what was not checked.

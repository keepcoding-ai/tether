# atria-chat

A tether extension from outside: a pad on the right side bar where the person talks with Átria, a being of the sould.
It is ready JavaScript, with no build. `main.js` posts each message to `{url}/beings/atria/say` and keeps the conversation in
memory; `renderer.js` draws it.

## The two files it reads, and never writes

- `stateFile` (`chat.atria.json`): the session of the `soul-d chat` verb. It is read before each message, so the pad and the
  terminal share one thread. Without it, the last session this extension saw is used.
- `outbox` (`to-guga.jsonl`): what Átria writes on her own, one `{ at, text }` per line. The last 10 lines show at the start,
  then each new one, marked "por conta própria".

Both paths, the address and the speaker's name are settings.

## Install

The person does it: ≡ › Extensões › "Instalar de uma pasta…", chooses this folder, reads the card, clicks "Instalar" and
restarts the app. The command is "Conversar com a Átria".

## Test

From the repository's root: `node --test external/atria-chat/test/*.test.js`

## Left out

Markdown, attachments, interrupting an answer, choosing or starting a session, other beings, and history across app restarts.

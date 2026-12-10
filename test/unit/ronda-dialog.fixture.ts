// The start dialog of `claude --dangerously-load-development-channels server:tether-ronda` as Claude Code 2.1.322 drew it in
// a 140x40 PTY (raw bytes, captured): words placed by cursor moves, option 1 selected. `CHANNEL_DIALOG_OTHER` is the same
// dialog with the cursor on "Exit": an Enter there would quit, so the daemon must not answer it.
export const CHANNEL_DIALOG = '\u001b[?9001h\u001b[?1004h\u001b[?25l\u001b[2J\u001b[m\u001b[H\u001b]0;claude\u0007\u001b[?25h\u001b[?25l\u001b[?2004h\u001b[?2031h\u001b[?1004h\u001b[>0q\u001b[?u\u001b]7501;?\u0007\u001b[38;2;255;107;128m\r\n────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────\u001b[1m\u001b[3;3HWARNING:\u001b[1CLoading\u001b[1Cdevelopment\u001b[1Cchannels\u001b[m\u001b[5;3H--dangerously-load-development-channels\u001b[1Cis\u001b[1Cfor\u001b[1Clocal\u001b[1Cchannel\u001b[1Cdevelopment\u001b[1Conly.\u001b[1CDo\u001b[1Cnot\u001b[1Cuse\u001b[1Cthis\u001b[1Coption\u001b[1Cto\u001b[1Crun\u001b[1Cchannels\u001b[1Cyou\u001b[1Chave\u001b[6;3Hdownloaded\u001b[1Coff\u001b[1Cthe\u001b[1Cinternet.\u001b[8;3HPlease\u001b[1Cuse\u001b[1C--channels\u001b[1Cto\u001b[1Crun\u001b[1Ca\u001b[1Clist\u001b[1Cof\u001b[1Capproved\u001b[1Cchannels.\u001b[38;2;153;153;153m\u001b[10;3HChannels:\u001b[1Cserver:tether-ronda\u001b[38;2;177;185;249m\u001b[12;3H❯\u001b[38;2;153;153;153m\u001b[1C1.\u001b[38;2;177;185;249m\u001b[1CI\u001b[1Cam\u001b[1Cusing\u001b[1Cthis\u001b[1Cfor\u001b[1Clocal\u001b[1Cdevelopment\u001b[38;2;153;153;153m\u001b[13;5H2.\u001b[m\u001b[1CExit\u001b[38;2;153;153;153m\u001b[3m\u001b[15;3HEnter\u001b[1Cto\u001b[1Cconfirm\u001b[1C·\u001b[1CEsc\u001b[1Cto\u001b[1Ccancel\u001b[>4m'

export const CHANNEL_DIALOG_OTHER = CHANNEL_DIALOG
  .replace('\u001b[12;3H❯\u001b[38;2;153;153;153m\u001b[1C1.', '\u001b[12;5H1.')
  .replace('\u001b[13;5H2.', '\u001b[13;3H❯\u001b[1C2.')

// The same dialog as Claude Code 2.1.341 draws it (screen of the e2e run of 2026-12-09, claude.scenarios C11): the footer went
// lower case ("enter to confirm · esc to cancel") and both of the daemon's channels are listed.
export const CHANNEL_DIALOG_2_1_341 = CHANNEL_DIALOG
  .replace('Channels:\u001b[1Cserver:tether-ronda', 'Channels:\u001b[1Cserver:tether-ronda,\u001b[1Cserver:tether')
  .replace('Enter\u001b[1Cto\u001b[1Cconfirm\u001b[1C·\u001b[1CEsc\u001b[1Cto\u001b[1Ccancel', 'enter\u001b[1Cto\u001b[1Cconfirm\u001b[1C·\u001b[1Cesc\u001b[1Cto\u001b[1Ccancel')

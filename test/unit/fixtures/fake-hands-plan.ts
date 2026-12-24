// What the fake hands (fake-hands.mjs) answers in the proof of "Seus agentes" (test/e2e/app.your-agents.test.ts), kept apart so a
// unit test reads it with the real readers (src/agents/hands-account.ts) without opening the app.
export interface Step { out?: string; err?: string | string[]; code?: number; wait?: string }

export const ORG = 'https://agentes.exemplo.com'
export const CODE = 'KTRP-4821'
export const AGENTS = [{ id: 'ag-sara', name: 'Sara' }, { id: 'ag-bento', name: 'Bento do Suporte' }, { id: 'ag-caio', name: 'Caio' }]

/** A sign-in that says its code and ends only when the file `go` exists. It says a browser opened; none does. */
export const signIn = (go: string): Step => ({
  err: [
    `using ${ORG}\nasking this host for a login code…\n\nyour code\n  ${CODE}\n\nopen ${ORG}/device?user_code=${CODE}\n(tried to open your browser too)\n\nwaiting for approval (the code is valid for 10 minutes)…\n`,
    'signed in as eu@exemplo.com · house 0b1c — the key is stored in there\n',
  ],
  wait: go,
})
export const signOut: Step = { err: 'signed out\n' }
export const list = (agents = AGENTS): Step => ({ out: JSON.stringify(agents.map(a => ({ id: a.id, persona_name: a.name }))) })
export const unreachable: Step = { err: 'fetch failed: connect ECONNREFUSED\n', code: 1 }
export const expired: Step = { err: `${ORG} answered 401 unauthorized\n`, code: 1 }

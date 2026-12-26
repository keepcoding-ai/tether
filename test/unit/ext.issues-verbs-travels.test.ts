// The suites of the verbs, the operations and the clock of the impediments, the same ones, over the record that travels (issues-record.ts).
process.env.ISSUES_RECORD = 'travels'
for (const suite of ['verbs', 'ops', 'desk', 'pause', 'discuss', 'person-lines', 'door-acts', 'not-proven', 'vision-verbs', 'vision-change', 'used-verb', 'used-end-verb', 'hold-clock']) await import(`./ext.issues-${suite}.test.ts`)
export {}

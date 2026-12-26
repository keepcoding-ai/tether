// The suites of the verbs and the operations, the same ones, over the record that travels (issues-record.ts).
process.env.ISSUES_RECORD = 'travels'
for (const suite of ['verbs', 'ops', 'desk', 'pause', 'discuss', 'person-lines', 'door-acts', 'not-proven', 'vision-verbs', 'vision-change', 'used-verb', 'used-end-verb']) await import(`./ext.issues-${suite}.test.ts`)
export {}

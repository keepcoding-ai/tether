// The suites of the blocks, the attachments, the workflows and the cleaning, the same ones, over the record that travels (issues-record.ts).
process.env.ISSUES_RECORD = 'travels'
for (const suite of ['blocks', 'attachments', 'attachment-block', 'delivery-file', 'workflow', 'clean-verb']) await import(`./ext.issues-${suite}.test.ts`)
export {}

// Size baseline: the CodeMirror 6 stack every candidate shares (no live-preview code). Candidate sizes are reported minus this.
import { mount, type Variant } from './shell.ts'
import sample from '../sample.md'

const variant: Variant = { base: [], mode: () => [] }
mount(variant, sample)

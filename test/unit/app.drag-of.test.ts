// The drag of a pane that may not exist yet (TetherUi `panes.beginDragOf`): the rules (pane-drag-rules.ts), then the real
// Desk, the real drag and main.ts's own code over a made-up dockview (support/drag-of-rig.ts says what is not proven here).
import { afterEach, before, beforeEach, describe, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { draggedPane, dropOnDeskName, type PaneLookup } from '../../app/renderer/pane-drag-rules.ts'
import { padHolding } from '../../app/renderer/panel-frames.ts'
import { broken, listening, loadDrag, onPage, saved, Window, type Options } from './support/drag-of-rig.ts'

describe('which pane the drag is of', () => {
  /** What was asked, in order, and the answer. */
  function ask(id: string | undefined, facts: { live?: boolean; saved?: boolean; mounts?: boolean; known?: boolean }): [string, string[]] {
    const asked: string[] = []
    let live = facts.live ?? false
    const look: PaneLookup = {
      live: () => { asked.push('live'); return live },
      saved: () => { asked.push('saved'); return facts.saved ?? false },
      mount: () => { asked.push('mount'); live = facts.mounts ?? false },
      known: () => { asked.push('known'); return facts.known ?? false },
    }
    return [draggedPane(id, look), asked]
  }

  test('a live pane first; then a saved one, mounted; only then one to be born', () => {
    assert.deepEqual(ask('a', { live: true, saved: true, known: true }), ['live', ['live']])
    assert.deepEqual(ask('a', { saved: true, mounts: true, known: true }), ['live', ['live', 'saved', 'mount', 'live']])
    assert.deepEqual(ask('a', { known: true }), ['unborn', ['live', 'saved', 'known']])
  })

  test('refused: no id, an unknown type, and a saved pane whose pad does not mount (never a second one)', () => {
    assert.deepEqual(ask(undefined, { known: true }), ['refused', []])
    assert.deepEqual(ask('', { known: true }), ['refused', []])
    assert.equal(ask('a', {})[0], 'refused')
    assert.equal(ask('a', { saved: true, mounts: false, known: true })[0], 'refused')
  })

  test('on a desk\'s name: what exists asks, what does not is born', () => {
    assert.deepEqual((['live', 'unborn', 'refused'] as const).map(dropOnDeskName), ['ask', 'birth', 'nothing'])
  })

  test('the saved pad that names a pane', () => {
    const pads = [{ scope: 'pad:x', state: undefined }, { scope: 'pad:y@1', state: saved('a', 'b') }, { scope: 'pad:z', state: saved('b') }]
    assert.equal(padHolding('b', pads), 'pad:y@1')
    assert.equal(padHolding('c', pads), undefined)
  })
})

describe('the drag', () => {
  let win: Window
  let errors: ReturnType<typeof mock.method>
  const paper = (id: string, more: Partial<Options> = {}): Options => ({ id, component: 'paper', title: id, ...more })
  const add = (desk: string, id: string): void => { win.places.get(desk)!.desk.addPanel({ id, component: id.startsWith('blank') ? 'blank' : 'paper' }) }
  /** The end of a drag as the browser tells it. */
  const release = (): void => { onPage('dragend'); mock.timers.tick(200) }
  let idle: string[]

  before(loadDrag)
  beforeEach(() => {
    mock.timers.enable({ apis: ['setTimeout'] })
    errors = mock.method(console, 'error', () => {})
    win = new Window('desk-1', 'desk-2')
    add('desk-1', 'a')
    add('desk-2', 'b')
    idle = listening()
  })
  afterEach(() => { win.end(); mock.timers.reset(); mock.restoreAll() })
  const complaints = (): number => errors.mock.callCount()

  describe('of a pane that exists', () => {
    test('is the one its tab starts: the same transfer, the same data', () => {
      assert.ok(win.startTab('a'))
      const own = { ...win.transfer()! }
      release()
      assert.equal(win.transfer(), undefined)
      assert.ok(win.start(paper('a')))
      assert.deepEqual({ ...win.transfer()! }, own)
      assert.equal(own.viewId, win.dock('desk-1').id)
      assert.equal(win.unborn(), false)
      assert.deepEqual(win.data, ['a', 'a'])
    })

    test('moves it, through what keeps its work', () => {
      win.start(paper('a'))
      assert.ok(win.drop('desk-2', 'b'))
      release()
      assert.deepEqual(win.where('a'), ['desk-2'])
      assert.deepEqual(win.story, ['carry a', 'dropped a on desk-2'])
    })

    test('on a desk\'s name opens "Mover…"', () => {
      win.start(paper('a'))
      win.dropOnName('desk-2')
      release()
      assert.deepEqual(win.story, ['Mover… a desk-2'])
      assert.deepEqual(win.where('a'), ['desk-1'])
    })
  })

  describe('of a pane kept in a closed pad', () => {
    const pads: Array<[string, () => void, string]> = [
      ['a panel\'s', () => { win.layout.sidebars.pads['panel-pad@p1'] = saved('x', 'kept') }, 'panel-pad@p1'],
      ['a desk\'s', () => { win.layout.desks.push({ id: 'desk-1' }, { id: 'desk-2', pads: { 'desk-pad': saved('kept') } }) }, 'desk-pad@desk-2'],
      ['the global one', () => { win.layout.sidebars.pads['all-pad'] = saved('kept') }, 'all-pad'],
    ]
    for (const [name, keep, mounted] of pads) test(`${name}: the pad is mounted and that pane is the one that goes`, () => {
      keep()
      assert.ok(win.start(paper('kept')))
      const pad = `pad:${mounted.split('@')[0]}`
      assert.deepEqual(win.story, [`mount ${mounted}`])
      assert.equal(win.unborn(), false)
      assert.equal(win.transfer()?.viewId, win.dock(pad).id, 'the drag of its own tab')
      assert.ok(win.drop('desk-1', 'a'))
      release()
      assert.deepEqual(win.where('kept'), ['desk-1'], 'one pane, moved')
      assert.deepEqual(win.story.slice(1), ['carry kept', 'dropped kept on desk-1'])
    })

    test('whose pad cannot be mounted: no drag, and no second pane', () => {
      win.layout.sidebars.pads['all-pad'] = saved('kept')
      win.unregistered.add('all-pad')
      assert.equal(win.start(paper('kept')), false)
      assert.equal(win.transfer(), undefined)
      assert.deepEqual(listening(), idle)
    })
  })

  describe('of a pane that does not exist', () => {
    test('starting and passing over build nothing', () => {
      const before = win.count()
      assert.ok(win.start(paper('new')))
      assert.equal(win.dragged(), 'new')
      assert.equal(win.count(), before)
      assert.deepEqual(win.story, [])
    })

    test('no id or an unknown component: false, and nothing is left', () => {
      assert.equal(win.start(paper('')), false)
      assert.equal(win.start(paper('new', { component: 'unheard' })), false)
      assert.equal(win.transfer(), undefined)
      assert.deepEqual(listening(), idle)
    })

    const spots: Array<[string, string, number | undefined, string[][]]> = [
      ['the centre: a tab of the group', 'center', undefined, [['b', 'new']]],
      ['the tab bar: a tab at that place', 'center', 0, [['new', 'b']]],
      ['a side: a group there', 'left', undefined, [['new'], ['b']]],
      ['the other side', 'bottom', undefined, [['b'], ['new']]],
    ]
    for (const [name, position, index, groups] of spots) test(`is born where it is dropped, on ${name}, like a moved one`, () => {
      win.start(paper('new', { position: { referencePanel: 'gone', direction: 'right' } }))
      assert.ok(win.drop('desk-2', 'b', position, index))
      release()
      assert.deepEqual(win.shape('desk-2'), [groups])
      assert.deepEqual(win.where('new'), ['desk-2'], 'the desk of the drop, not the one on screen')
      assert.deepEqual(win.story, ['dropped new on desk-2'], 'not through the questions of a pane that leaves')
      assert.equal(win.places.get('desk-2')!.desk.activePanel?.id, 'new')

      // The same drop of a pane that exists gives the same shape.
      add('desk-1', 'old')
      win.dock('desk-2').removePanel(win.dock('desk-2').getPanel('new')!)
      win.start(paper('old'))
      win.drop('desk-2', 'b', position, index)
      release()
      assert.deepEqual(win.shape('desk-2'), [groups.map(g => g.map(id => (id === 'new' ? 'old' : id)))])
    })

    test('on the outer edge of a desk: a frame there', () => {
      win.start(paper('new'))
      assert.equal(win.dropAt('desk-2', 795, 300), 'right')
      release()
      assert.deepEqual(win.shape('desk-2'), [[['b']], [['new']]])
    })

    test('on an empty frame: its first pane', () => {
      win.place('desk-3').desk.fromEmpty()
      win.start(paper('new'))
      assert.equal(win.dropAt('desk-3', 400, 300), 'empty')
      release()
      assert.deepEqual(win.shape('desk-3'), [[['new']]])
    })

    test('in a pad: a tab of it, and on its edge a group, never a second frame', () => {
      win.place('pad', { single: true }).desk.fromEmpty()
      add('pad', 'c')
      win.start(paper('new'))
      assert.equal(win.dropAt('pad', 795, 300), 'right')
      release()
      assert.deepEqual(win.shape('pad'), [[['c'], ['new']]])
    })

    test('beside a blank view: it takes its place', () => {
      win.place('desk-3').desk.fromEmpty()
      add('desk-3', 'blank-1')
      win.start(paper('new'))
      win.drop('desk-3', 'blank-1')
      release()
      assert.deepEqual(win.shape('desk-3'), [[['new']]])
    })

    test('a place that refuses the pane shows no target and takes no drop', () => {
      win.place('pad', { single: true, panel: 'new' }).desk.fromEmpty()
      add('pad', 'c')
      win.start(paper('new'))
      assert.equal(win.drop('pad', 'c'), false)
      assert.equal(win.dropAt('pad', 795, 300), undefined)
      release()
      assert.deepEqual(win.where('new'), [])
    })

    test('on the name of any desk: born in that desk, in the place of a blank view', () => {
      win.place('browser.desk').desk.fromEmpty()
      add('browser.desk', 'blank-1')
      win.start(paper('new'))
      win.dropOnName('browser.desk')
      release()
      assert.deepEqual(win.shape('browser.desk'), [[['new']]])
      assert.deepEqual(win.story, ['saved'], 'no "Mover…", and the keyboard stays where it was')
    })

    test('dragged again, the one that was born is the one that goes', () => {
      win.start(paper('new'))
      win.drop('desk-2', 'b')
      release()
      win.start(paper('new'))
      assert.equal(win.unborn(), false)
      win.drop('desk-1', 'a')
      release()
      assert.deepEqual(win.where('new'), ['desk-1'])
    })

    test('born somewhere during the drag: that one goes to the drop', () => {
      win.start(paper('new'))
      add('desk-1', 'new')
      assert.ok(win.drop('desk-2', 'b'))
      release()
      assert.deepEqual(win.where('new'), ['desk-2'])
      assert.deepEqual(win.story, ['carry new', 'dropped new on desk-2'])
    })

    test('born during the drag, and dropped on a desk\'s name: "Mover…", as any pane that exists', () => {
      win.start(paper('new'))
      add('desk-1', 'new')
      win.dropOnName('desk-2')
      release()
      assert.deepEqual(win.story, ['Mover… new desk-2'])
      assert.deepEqual(win.where('new'), ['desk-1'])
    })

    test('shown in the quick view with no tab: the card closes, then the one tab is born', () => {
      win.card.screenId = 'new'
      win.start(paper('new'))
      assert.equal(win.card.screenId, 'new', 'it stays until the drop')
      win.drop('desk-2', 'b')
      release()
      assert.deepEqual(win.story, ['card closes new', 'dropped new on desk-2'])
      win.card.screenId = 'other'
      win.start(paper('second'))
      win.dropOnName('desk-2')
      release()
      assert.equal(win.card.screenId, 'other', 'another pane\'s card is left alone')
    })

    test('that cannot be built: nothing is left, not even the frame made for it', async () => {
      win.start(paper('new'))
      broken.add('paper')
      win.dropAt('desk-2', 795, 300)
      release()
      await Promise.resolve()
      assert.deepEqual(win.shape('desk-2'), [[['b']]])
      assert.equal(complaints(), 1)
    })
  })

  describe('cancelled', () => {
    /** Nothing was built, and nothing of the drag is left for the next one. */
    function nothingLeft(before: number): void {
      assert.equal(win.count(), before)
      assert.deepEqual(win.where('new'), [])
      assert.equal(win.transfer(), undefined)
      assert.equal(win.unborn(), false)
      assert.deepEqual(listening(), idle)
      assert.equal(win.drop('desk-2', 'b'), false, 'a later drag of something else is not taken for it')
      assert.deepEqual(win.story, [])
    }

    test('Esc, or a drop outside', () => {
      const before = win.count()
      win.start(paper('new'))
      onPage('dragend')
      nothingLeft(before)
    })

    test('the row it started on left the page, so no dragend arrives: the next mouse move ends it', () => {
      const before = win.count()
      win.start(paper('new'))
      onPage('mousemove', { buttons: 1 })
      assert.equal(win.unborn(), true, 'a button is down: still dragging')
      onPage('mousemove', { buttons: 0 })
      nothingLeft(before)
    })

    test('no dragend, and a drop nobody took: ended', () => {
      const before = win.count()
      win.start(paper('new'))
      onPage('drop')
      assert.equal(win.unborn(), true, 'the place that takes it reads it first')
      mock.timers.tick(0)
      nothingLeft(before)
    })

    test('no dragend, and the drop was taken: the pane is born all the same', () => {
      win.start(paper('new'))
      win.drop('desk-2', 'b')
      mock.timers.tick(200)
      assert.deepEqual(win.where('new'), ['desk-2'])
      assert.equal(win.unborn(), false)
      assert.deepEqual(listening(), idle)
    })

    test('a new dragstart never inherits it, nor does its end touch the new drag', () => {
      const before = win.count()
      win.start(paper('new'))
      onPage('dragstart')
      assert.equal(win.unborn(), false)
      assert.equal(win.transfer(), undefined)
      win.start(paper('other'))
      win.takeOver('tab')
      assert.equal(win.unborn(), false, 'another transfer is another drag')
      onPage('dragend')
      assert.equal(win.dragged(), 'tab')
      assert.equal(win.count(), before)
    })
  })
})

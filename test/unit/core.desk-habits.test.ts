// The one rule of "what a new pane is suggested": the folder, the profile and the merged recents, by the desk's habits then the overall ones.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { isNoteDestination, mergeFolders, mergeProfiles, NO_HABITS, suggestFolder, suggestNoteDestination, suggestProfile, type HabitSet, type ProfileInfo } from '../../src/core/desk-habits.ts'

const habits = (desk: { folders?: string[]; profiles?: string[] }, global: { folders?: string[]; profiles?: string[] } = {}): HabitSet => ({
  desk: { folders: desk.folders ?? [], profiles: desk.profiles ?? [] },
  global: { folders: global.folders ?? [], profiles: global.profiles ?? [] },
})

describe('suggestFolder', () => {
  test('the pointed folder wins over every habit', () => {
    assert.equal(suggestFolder({ pointed: 'P', habits: habits({ folders: ['D'] }, { folders: ['G'] }), profileCwd: 'X' }), 'P')
  })
  test('only the desk habit', () => assert.equal(suggestFolder({ habits: habits({ folders: ['D', 'D2'] }) }), 'D'))
  test('only the overall habit', () => assert.equal(suggestFolder({ habits: habits({}, { folders: ['G'] }) }), 'G'))
  test('the desk habit comes before the overall one', () => assert.equal(suggestFolder({ habits: habits({ folders: ['D'] }, { folders: ['G'] }) }), 'D'))
  test('only the profile folder: after the habits', () => {
    assert.equal(suggestFolder({ habits: NO_HABITS, profileCwd: 'X' }), 'X')
    assert.equal(suggestFolder({ habits: habits({}, { folders: ['G'] }), profileCwd: 'X' }), 'G')
  })
  test('nothing: undefined; blank values count as nothing', () => {
    assert.equal(suggestFolder({ habits: NO_HABITS }), undefined)
    assert.equal(suggestFolder({ pointed: '  ', habits: habits({ folders: [''] }), profileCwd: '' }), undefined)
  })
})

describe('suggestProfile', () => {
  const profiles: ProfileInfo[] = [
    { id: 'c1', agent: 'claude' }, { id: 'c2', agent: 'claude', default: true }, { id: 's1', agent: 'soul' }, { id: 'b1', agent: 'shell' },
  ]
  test('the desk habit of the engine', () => {
    assert.equal(suggestProfile({ habits: habits({ profiles: ['s1', 'c1'] }, { profiles: ['c2'] }), profiles, engine: 'claude' }), 'c1')
  })
  test('the overall habit when the desk has none of the engine', () => {
    assert.equal(suggestProfile({ habits: habits({ profiles: ['s1'] }, { profiles: ['c1'] }), profiles, engine: 'claude' }), 'c1')
  })
  test('no engine: the newest of the desk, then the overall', () => {
    assert.equal(suggestProfile({ habits: habits({ profiles: ['s1'] }, { profiles: ['c1'] }), profiles }), 's1')
    assert.equal(suggestProfile({ habits: habits({}, { profiles: ['c1'] }), profiles }), 'c1')
    assert.equal(suggestProfile({ habits: NO_HABITS, profiles }), undefined)
  })
  test('the engine default, then its first profile', () => {
    assert.equal(suggestProfile({ habits: NO_HABITS, profiles, engine: 'claude' }), 'c2')
    assert.equal(suggestProfile({ habits: NO_HABITS, profiles, engine: 'soul' }), 's1')
  })
  test('a remembered profile that no longer exists is skipped', () => {
    assert.equal(suggestProfile({ habits: habits({ profiles: ['gone'] }, { profiles: ['c1'] }), profiles, engine: 'claude' }), 'c1')
  })
  test('an engine with no profile: undefined', () => assert.equal(suggestProfile({ habits: NO_HABITS, profiles, engine: 'codex' }), undefined))
})

describe('merged recents', () => {
  test('folders: the desk first, then the overall, once each ignoring case', () => {
    assert.deepEqual(mergeFolders(habits({ folders: ['C:/a', 'C:/b'] }, { folders: ['c:/A', 'C:/c', 'C:/b'] })), ['C:/a', 'C:/b', 'C:/c'])
  })
  test('profiles: the desk first, no repeat, at most 3', () => {
    assert.deepEqual(mergeProfiles(habits({ profiles: ['b', 'a'] }, { profiles: ['a', 'c', 'd'] })), ['b', 'a', 'c'])
  })
})

describe('suggestNoteDestination', () => {
  const none = { folders: [], profiles: [] }
  test('the desk\'s last destination, then the overall one, then nothing (the caller falls to the project)', () => {
    assert.deepEqual(suggestNoteDestination({ desk: { ...none, note: { id: 'home' } }, global: { ...none, note: { id: 'other', folder: 'C:/x' } } }), { id: 'home' })
    assert.deepEqual(suggestNoteDestination({ desk: none, global: { ...none, note: { id: 'other', folder: 'C:/x' } } }), { id: 'other', folder: 'C:/x' })
    assert.equal(suggestNoteDestination(NO_HABITS), undefined)
  })
  test('the shape check', () => {
    assert.equal(isNoteDestination({ id: 'other', folder: 'C:/x' }), true)
    assert.equal(isNoteDestination({ id: 'project' }), true)
    for (const bad of [null, 'home', { id: 'x' }, { id: 'other', folder: '' }, { id: 'home', folder: 4 }]) assert.equal(isNoteDestination(bad), false)
  })
})

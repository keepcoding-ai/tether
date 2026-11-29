// The filter bar's tier rules (extensions/efforts/renderer/filter-rules.ts): the count on the mobile "Filtros" button and how many
// pinned chips fit before "+N".
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { activeFilters, pinsFit } from '../../extensions/efforts/renderer/filter-rules.ts'
import { emptyFilter } from '../../extensions/efforts/renderer/workbench-rules.ts'

describe('activeFilters', () => {
  test('counts owner, status and each label; the decisions pill is not one', () => {
    assert.equal(activeFilters(emptyFilter()), 0)
    assert.equal(activeFilters({ ...emptyFilter(), owner: 'a1' }), 1)
    assert.equal(activeFilters({ ...emptyFilter(), owner: 'a1', status: 'doing', labels: ['l1', 'l2'] }), 4)
    assert.equal(activeFilters({ ...emptyFilter(), decisions: true }), 0)
  })
})

describe('pinsFit', () => {
  test('all of them when they fit whole, with no room kept for "+N"', () => {
    assert.equal(pinsFit([40, 40, 40], 130, 5, 30), 3)
    assert.equal(pinsFit([], 0, 5, 30), 0)
  })
  test('the most that fit together with the "+N" button', () => {
    // 4 chips of 40 need 175; in 120 px: 30 (+N) + 5 + 40 + 5 + 40 = 120 holds two.
    assert.equal(pinsFit([40, 40, 40, 40], 120, 5, 30), 2)
    assert.equal(pinsFit([40, 40, 40, 40], 119, 5, 30), 1)
  })
  test('never negative: a room smaller than "+N" shows none', () => {
    assert.equal(pinsFit([40, 40], 20, 5, 30), 0)
  })
})

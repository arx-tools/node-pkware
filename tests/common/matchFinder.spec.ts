import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { describe, it } from 'node:test'
import {
  findRepetitions,
  initializeMatchFinder,
  rememberPosition,
  shouldDeferRepetition,
  type MatchFinderState,
} from '../../src/common/matchFinder.ts'

void describe('common/matchFinder', () => {
  void it('prefers a longer repetition that starts one byte later', () => {
    const view = Buffer.from('ARROCKFORTAROCKFORT')
    const state: MatchFinderState = {
      lastOccurrences: new Int32Array(0),
      previousOccurrences: new Int32Array(0),
      lastOccurrenceKeys: [],
    }

    initializeMatchFinder(state, 0x10_00)

    for (let position = 0; position < 10; position++) {
      rememberPosition(state, view, position)
    }

    const repetition = findRepetitions(state, view, 10)

    assert.deepEqual(repetition, { distance: 9, size: 2 })
    assert.equal(shouldDeferRepetition(state, view, 10, repetition), true)
  })
})

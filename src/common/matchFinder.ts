import { LONGEST_ALLOWED_REPETITION } from '../constants.ts'
import { getSizeOfMatching } from './repetitions.ts'

/**
 * The state of the match finder: the latest position of every 16 bit pair and the chain of the
 * earlier positions of the same pair. The caller resets it when it drops the processed part of the
 * input.
 */
export type MatchFinderState = {
  lastOccurrences: Record<number, number>
  previousOccurrences: number[]
}

/**
 * The number of the candidates the finder looks at in the chain of a pair. More candidates find
 * longer repetitions, but cost more time.
 */
const MAXIMUM_CANDIDATES = 0x1_00

/**
 * Reads the 16 bit value at the given position of the input.
 *
 * @param view The bytes of the input.
 * @param at The position of the high byte.
 * @returns The 16 bit value.
 */
function readUint16(view: Uint8Array, at: number): number {
  const highByte = view[at]
  const lowByte = view[at + 1]

  return (highByte << 8) | lowByte
}

/**
 * Remembers the pair at the given position and links it to its previous occurrence.
 *
 * @param state The state of the match finder.
 * @param view The bytes of the input.
 * @param position The position to remember.
 */
export function rememberPosition(state: MatchFinderState, view: Uint8Array, position: number): void {
  if (position + 2 > view.length) {
    return
  }

  const needle = readUint16(view, position)

  state.previousOccurrences[position] = state.lastOccurrences[needle] ?? -1
  state.lastOccurrences[needle] = position
}

/**
 * Finds the longest repetition which starts at the cursor. The finder walks the chain of the earlier
 * positions of the same 16 bit pair, and on an equal length it keeps the closer position.
 *
 * @param state The state of the match finder.
 * @param view The bytes of the input.
 * @param cursor The position to find a repetition at.
 * @returns The length and the distance of the repetition, both zero when there is none.
 */
export function findRepetitions(
  state: MatchFinderState,
  view: Uint8Array,
  cursor: number,
): { size: number; distance: number } {
  const notEnoughBytes = cursor + 2 > view.length
  const tooClose = cursor < 2

  if (notEnoughBytes || tooClose) {
    return { size: 0, distance: 0 }
  }

  const needle = readUint16(view, cursor)
  let matchedAt = state.lastOccurrences[needle] ?? -1
  let bestSize = 0
  let bestDistance = 0
  let searched = 0

  while (matchedAt >= 0 && matchedAt < cursor && searched < MAXIMUM_CANDIDATES) {
    const distance = cursor - matchedAt - 1
    const size = getSizeOfMatching(view, matchedAt, cursor)

    if (size > bestSize || (size === bestSize && distance < bestDistance)) {
      bestSize = size
      bestDistance = distance
    }

    if (bestSize === LONGEST_ALLOWED_REPETITION) {
      break
    }

    matchedAt = state.previousOccurrences[matchedAt] ?? -1
    searched = searched + 1
  }

  rememberPosition(state, view, cursor)

  return {
    distance: bestDistance,
    size: bestSize,
  }
}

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
 * A repetition: the number of matching bytes and the distance to its source.
 */
export type Repetition = {
  size: number
  distance: number
}

/**
 * The number of the candidates the finder looks at in the chain of a pair. More candidates find
 * longer repetitions, but cost more time.
 */
const MAXIMUM_CANDIDATES = 0x1_00

/**
 * The distance limit at which a one-byte longer match is still preferred over a shorter, nearer
 * one. It mirrors the StormLib encoder.
 */
const MAXIMUM_DISTANCE_FOR_DEFERRED_REPETITION = 0x80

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
 * Searches the longest repetition which starts at the cursor without remembering the position.
 *
 * @param state The state of the match finder.
 * @param view The bytes of the input.
 * @param cursor The position to find a repetition at.
 * @returns The length and the distance of the repetition, both zero when there is none.
 */
function searchRepetitions(state: MatchFinderState, view: Uint8Array, cursor: number): Repetition {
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

  return {
    distance: bestDistance,
    size: bestSize,
  }
}

/**
 * Finds the longest repetition which starts at the cursor. The finder walks the chain of the earlier
 * positions of the same 16 bit pair, and on an equal length it keeps the closer position. It also
 * remembers the current position for later searches.
 *
 * @param state The state of the match finder.
 * @param view The bytes of the input.
 * @param cursor The position to find a repetition at.
 * @returns The length and the distance of the repetition, both zero when there is none.
 */
export function findRepetitions(state: MatchFinderState, view: Uint8Array, cursor: number): Repetition {
  const result = searchRepetitions(state, view, cursor)

  if (cursor >= 2 && cursor + 2 <= view.length) {
    rememberPosition(state, view, cursor)
  }

  return result
}

/**
 * Tells whether the current repetition should be deferred to a repetition that starts one byte
 * later. This is the lazy matching step of the StormLib encoder: a longer match one byte later is
 * used when it is at least two bytes longer or the current match is farther than the distance
 * threshold.
 *
 * @param state The state of the match finder.
 * @param view The bytes of the input.
 * @param cursor The current position.
 * @param repetition The repetition found at the current position.
 * @returns True when the current byte should be emitted as a literal and the lookup repeated one
 * byte later.
 */
export function shouldDeferRepetition(
  state: MatchFinderState,
  view: Uint8Array,
  cursor: number,
  repetition: Repetition,
): boolean {
  const next = searchRepetitions(state, view, cursor + 1)

  return (
    next.size > repetition.size &&
    (next.size > repetition.size + 1 || repetition.distance > MAXIMUM_DISTANCE_FOR_DEFERRED_REPETITION)
  )
}

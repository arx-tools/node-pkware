import { asByteView } from '../common/byteView.ts'
import { generateAsciiTables, generateDecodeTables } from '../common/decodeTables.ts'
import { decodeDistance, decodeNextLiteral, parseHeader, wasteBits } from '../common/explode.ts'
import { FixedInputBuffer } from '../common/inputBuffer.ts'
import { GrowingOutputBuffer } from '../common/outputBuffer.ts'
import { DistBits, DistCode, ExLenBits, LITERAL_END_STREAM, LenBase, LenBits, LenCode } from '../constants.ts'
import { AbortedError, InvalidCompressionTypeError, InvalidDictionarySizeError } from '../errors.ts'
import type { CompressionType, DictionarySize } from '../types.ts'

const HEADER_SIZE_IN_BYTES = 3
/**
 * The binary game streams commonly expand by around this factor. Starting the output buffer with
 * some extra room avoids an immediate reallocation for the common case.
 */
const INITIAL_OUTPUT_SIZE_FACTOR = 2.25

export class Explode {
  /**
   * The compressed data, the shared decoder reads it through the `InputBuffer` interface.
   */
  inputBuffer: FixedInputBuffer
  /**
   * The number of the bits that are buffered but not consumed yet.
   */
  extraBits: number
  /**
   * The buffered bits, the shared decoder consumes them from the lower bits.
   */
  bitBuffer: number
  /**
   * The compression type of the stream, it selects the literal decoder of the shared decoder.
   */
  compressionType: CompressionType | 'unknown'
  /**
   * The number of the bits that describe the distance of a repetition.
   */
  dictionarySizeBits: number
  /**
   * The mask of the bits that describe the distance of a repetition.
   */
  dictionarySizeMask: number
  /**
   * The decoder table which maps an 8-bit prefix to a repetition length class.
   */
  readonly lengthCodes: number[]
  /**
   * The decoder table which maps an 8-bit prefix to a repetition distance class.
   */
  readonly distPosCodes: number[]
  /**
   * The dictionary size of the stream, it comes from the header.
   */
  dictionarySize: DictionarySize | 'unknown'
  /**
   * The number of bits in the ASCII literal character code for every literal byte.
   */
  chBitsAsc: number[] = []
  /**
   * The StormLib name comes from the table's position in its work structure. This table decodes
   * ASCII literal codes that fit in the first eight bits; 0xff marks an escaped character.
   */
  asciiTable2C34: number[] = []
  /**
   * StormLib's ASCII literal table for an escaped character whose marker was not followed by six
   * zero bits.
   */
  asciiTable2D34: number[] = []
  /**
   * StormLib's ASCII literal table for an escaped character whose marker was followed by six zero
   * bits.
   */
  asciiTable2E34: number[] = []
  /**
   * StormLib's ASCII literal table for a literal whose first byte was zero.
   */
  asciiTable2EB4: number[] = []

  private readonly outputBuffer: GrowingOutputBuffer
  /**
   * The compressed input as a byte view, used by the specialized binary decoder.
   */
  private readonly inputView: Uint8Array
  private needMoreInput: boolean

  constructor(input: ArrayBufferLike | Uint8Array) {
    this.needMoreInput = true
    this.extraBits = 0
    this.bitBuffer = 0
    this.lengthCodes = generateDecodeTables(LenCode, LenBits)
    this.distPosCodes = generateDecodeTables(DistCode, DistBits)

    this.inputBuffer = new FixedInputBuffer(input)
    this.inputView = asByteView(input)

    this.outputBuffer = new GrowingOutputBuffer(this.inputBuffer.size() * INITIAL_OUTPUT_SIZE_FACTOR)

    this.compressionType = 'unknown'
    this.dictionarySize = 'unknown'
    this.dictionarySizeMask = 0
    this.dictionarySizeBits = 0

    this.processInput()

    if (this.needMoreInput) {
      throw new AbortedError()
    }
  }

  getResult(): ArrayBuffer {
    return this.outputBuffer.takeArrayBuffer()
  }

  /**
   * Generates the ascii tables from the constants.
   */
  private setupAsciiTables(): void {
    const tables = generateAsciiTables()

    this.chBitsAsc = tables.chBitsAsc
    this.asciiTable2C34 = tables.asciiTable2C34
    this.asciiTable2D34 = tables.asciiTable2D34
    this.asciiTable2E34 = tables.asciiTable2E34
    this.asciiTable2EB4 = tables.asciiTable2EB4
  }

  /**
   * Skips the given number of bits of the input.
   *
   * @throws `AbortedError` when there isn't enough data to be wasted.
   */
  private wasteBits(numberOfBits: number): void {
    wasteBits(this, numberOfBits)
  }

  /**
   * Decodes the next literal from the input.
   *
   * @throws `AbortedError`.
   */
  private decodeNextLiteral(): number {
    return decodeNextLiteral(this)
  }

  /**
   * Decodes the distance of a repetition.
   *
   * @throws `AbortedError`.
   */
  private decodeDistance(repeatLength: number): number {
    return decodeDistance(this, repeatLength)
  }

  /**
   * Decompresses the whole input buffer.
   *
   * @throws `InvalidCompressionTypeError` when the compression type is not a known value.
   * @throws `InvalidDictionarySizeError` when the dictionary size is not a known value.
   * @throws `AbortedError` when the input is malformed.
   */
  private processInput(): void {
    const headerParsedSuccessfully = this.parseInitialData()
    if (!headerParsedSuccessfully || this.inputBuffer.isEmpty()) {
      return
    }

    this.needMoreInput = false

    try {
      if (this.compressionType === 'binary') {
        this.processBinaryInput()
        return
      }

      let nextLiteral = this.decodeNextLiteral()

      while (nextLiteral !== LITERAL_END_STREAM) {
        if (nextLiteral < 0x1_00) {
          this.outputBuffer.appendByte(nextLiteral)
          nextLiteral = this.decodeNextLiteral()
          continue
        }

        const repeatLength = nextLiteral - 0xfe
        const distance = this.decodeDistance(repeatLength)

        this.outputBuffer.appendRepetition(distance, repeatLength)
        nextLiteral = this.decodeNextLiteral()
      }
    } catch {
      this.needMoreInput = true
    }
  }

  /**
   * Decompresses a binary stream with a bit reader specialized for the whole input.
   *
   * @throws `AbortedError` when the input ends in the middle of a symbol.
   */
  private processBinaryInput(): void {
    const {
      inputView: input,
      outputBuffer: output,
      lengthCodes,
      distPosCodes,
      dictionarySizeBits,
      dictionarySizeMask,
    } = this
    let inputIndex = HEADER_SIZE_IN_BYTES
    let { bitBuffer, extraBits } = this

    function wasteBitsForBinary(numberOfBits: number): void {
      if (numberOfBits > extraBits && inputIndex >= input.length) {
        throw new AbortedError()
      }

      if (numberOfBits <= extraBits) {
        bitBuffer = bitBuffer >> numberOfBits
        extraBits = extraBits - numberOfBits
        return
      }

      const nextByte = input[inputIndex]

      inputIndex = inputIndex + 1
      bitBuffer = ((bitBuffer >> extraBits) | (nextByte << 8)) >> (numberOfBits - extraBits)
      extraBits = extraBits + 8 - numberOfBits
    }

    function decodeNextLiteralForBinary(): number {
      const lastBit = bitBuffer & 1

      wasteBitsForBinary(1)

      if (lastBit !== 0) {
        let lengthCode = lengthCodes[bitBuffer & 0xff]

        wasteBitsForBinary(LenBits[lengthCode])

        const extraLengthBits = ExLenBits[lengthCode]
        if (extraLengthBits !== 0) {
          const extraLength = bitBuffer & ((1 << extraLengthBits) - 1)

          try {
            wasteBitsForBinary(extraLengthBits)
          } catch {
            if (lengthCode + extraLength !== 0x1_0e) {
              throw new AbortedError()
            }
          }

          lengthCode = LenBase[lengthCode] + extraLength
        }

        return lengthCode + 0x1_00
      }

      const lastByte = bitBuffer & 0xff

      wasteBitsForBinary(8)

      return lastByte
    }

    function decodeDistanceForBinary(repeatLength: number): number {
      const distPosCode = distPosCodes[bitBuffer & 0xff]

      wasteBitsForBinary(DistBits[distPosCode])

      let distance: number
      let bitsToWaste: number

      if (repeatLength === 2) {
        distance = (distPosCode << 2) | (bitBuffer & 3)
        bitsToWaste = 2
      } else {
        distance = (distPosCode << dictionarySizeBits) | (bitBuffer & dictionarySizeMask)
        bitsToWaste = dictionarySizeBits
      }

      wasteBitsForBinary(bitsToWaste)

      return distance + 1
    }

    let nextLiteral = decodeNextLiteralForBinary()

    while (nextLiteral !== LITERAL_END_STREAM) {
      if (nextLiteral < 0x1_00) {
        output.appendByte(nextLiteral)
      } else {
        const repeatLength = nextLiteral - 0xfe
        const distance = decodeDistanceForBinary(repeatLength)

        output.appendRepetition(distance, repeatLength)
      }

      nextLiteral = decodeNextLiteralForBinary()
    }
  }

  /**
   * Parses the header and the first bit of the input.
   *
   * @returns True when the header is parsed, false when there is not enough data yet.
   * @throws `InvalidCompressionTypeError` when the compression type is not a known value.
   * @throws `InvalidDictionarySizeError` when the dictionary size is not a known value.
   */
  private parseInitialData(): boolean {
    if (!parseHeader(this)) {
      return false
    }

    if (this.compressionType === 'ascii') {
      this.setupAsciiTables()
    }

    return true
  }
}

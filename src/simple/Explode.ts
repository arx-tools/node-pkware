import { generateAsciiTables, generateDecodeTables } from '../common/decodeTables.ts'
import { decodeDistance, decodeNextLiteral, parseHeader, wasteBits } from '../common/explode.ts'
import { FixedInputBuffer } from '../common/inputBuffer.ts'
import { GrowingOutputBuffer } from '../common/outputBuffer.ts'
import { DistBits, DistCode, LITERAL_END_STREAM, LenBits, LenCode } from '../constants.ts'
import { AbortedError, InvalidCompressionTypeError, InvalidDictionarySizeError } from '../errors.ts'
import type { CompressionType, DictionarySize } from '../types.ts'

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
  readonly lengthCodes: number[]
  readonly distPosCodes: number[]
  /**
   * The dictionary size of the stream, it comes from the header.
   */
  dictionarySize: DictionarySize | 'unknown'
  chBitsAsc: number[] = []
  /**
   * The naming comes from stormlib, the 2C34 refers to the table's position in memory.
   */
  asciiTable2C34: number[] = []
  /**
   * The naming comes from stormlib, the 2D34 refers to the table's position in memory.
   */
  asciiTable2D34: number[] = []
  /**
   * The naming comes from stormlib, the 2E34 refers to the table's position in memory.
   */
  asciiTable2E34: number[] = []
  /**
   * The naming comes from stormlib, the 2EB4 refers to the table's position in memory.
   */
  asciiTable2EB4: number[] = []

  private readonly outputBuffer: GrowingOutputBuffer
  private needMoreInput: boolean

  constructor(input: ArrayBufferLike | Uint8Array) {
    this.needMoreInput = true
    this.extraBits = 0
    this.bitBuffer = 0
    this.lengthCodes = generateDecodeTables(LenCode, LenBits)
    this.distPosCodes = generateDecodeTables(DistCode, DistBits)

    this.inputBuffer = new FixedInputBuffer(input)

    this.outputBuffer = new GrowingOutputBuffer(this.inputBuffer.size() * 2)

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
    return this.outputBuffer.getWrittenBytes().buffer as ArrayBuffer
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

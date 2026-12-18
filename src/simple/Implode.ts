import {
  COMPRESSION_CODES,
  ChBitsAsc,
  ChCodeAsc,
  DICTIONARY_CODES,
  DICTIONARY_SIZES,
  DistBits,
  DistCode,
  ExLenBits,
  LenBits,
  LenCode,
} from '../constants.ts'
import { getLowestNBitsOf, nBitsOfOnes, repeat } from '../functions.ts'
import { asByteView } from '../common/byteView.ts'
import {
  findRepetitions,
  initializeMatchFinder,
  rememberPosition,
  resetMatchFinderState,
  shouldDeferRepetition,
  type Repetition,
} from '../common/matchFinder.ts'
import { GrowingOutputBuffer } from '../common/outputBuffer.ts'
import { outputBits } from '../common/outputBits.ts'
import { isRepetitionFlushable } from '../common/repetitions.ts'
import { InvalidCompressionTypeError, InvalidDictionarySizeError } from '../errors.ts'
import type { CompressionType, DictionarySize } from '../types.ts'

const HEADER_SIZE_IN_BYTES = 3

const TERMINATION_LITERAL_MAX_SIZE_IN_BYTES = 2

export class Implode {
  /**
   * The lookup table of the match finder: the key is the 16 bit combination of two bytes, the value is
   * the latest occurrence of it within the buffer.
   */
  lastOccurrences: Int32Array = new Int32Array(0)
  /**
   * The previous occurrence of the same pair for every remembered position of the buffer.
   */
  previousOccurrences: Int32Array = new Int32Array(0)
  /**
   * The pair keys that the match finder set since the last reset.
   */
  lastOccurrenceKeys: number[] = []
  /**
   * The bytes of the compressed data, the shared encoder writes them through the `OutputBuffer`
   * interface.
   */
  outputBuffer: GrowingOutputBuffer
  /**
   * The number of the bits in the last, not yet complete byte of the output.
   */
  outBits: number

  private inputBuffer: ArrayBufferLike | Uint8Array
  /**
   * Used for accessing the data within inputBuffer.
   */
  private inputBufferView: Uint8Array
  /**
   * Used for caching inputBuffer.byteLength as that getter is doing some uncached computation to measure the length of
   * inputBuffer.
   */
  private inputBufferSize: number
  /**
   * The implode algorithm works by trimming off the beginning of inputBuffer byte by byte. Instead of actually
   * adjusting the inputBuffer every time a byte is handled we store the beginning of the unhandled section and use it
   * when indexing data that is being read.
   */
  private inputBufferStartIndex: number

  /**
   * The mask of the low distance bits of the selected dictionary size.
   */
  private dictionarySizeMask: number
  /**
   * The codewords of the 64 distance classes.
   */
  private readonly distCodes: number[]
  /**
   * The number of bits in each distance class codeword.
   */
  private readonly distBits: number[]
  /**
   * The number of bits in the code of each output symbol.
   */
  private readonly nChBits: number[]
  /**
   * The codewords of each output symbol.
   */
  private readonly nChCodes: number[]

  constructor(input: ArrayBufferLike | Uint8Array, compressionType: CompressionType, dictionarySize: DictionarySize) {
    if (!Object.hasOwn(COMPRESSION_CODES, compressionType)) {
      throw new InvalidCompressionTypeError()
    }

    if (!Object.hasOwn(DICTIONARY_CODES, dictionarySize)) {
      throw new InvalidDictionarySizeError()
    }

    initializeMatchFinder(this, DICTIONARY_SIZES[dictionarySize])

    this.dictionarySizeMask = 0
    this.distCodes = structuredClone(DistCode)
    this.distBits = structuredClone(DistBits)
    this.outBits = 0
    this.nChBits = repeat(0, 0x3_06)
    this.nChCodes = repeat(0, 0x3_06)

    this.setupTables(compressionType, dictionarySize)

    this.inputBuffer = input
    this.inputBufferView = asByteView(this.inputBuffer)
    this.inputBufferSize = this.inputBuffer.byteLength
    this.inputBufferStartIndex = 0

    this.outputBuffer = new GrowingOutputBuffer(
      this.inputBufferSize + HEADER_SIZE_IN_BYTES + TERMINATION_LITERAL_MAX_SIZE_IN_BYTES,
    )

    this.outputHeader(compressionType, dictionarySize)
    this.processInput(dictionarySize)

    this.writeTerminationLiteral()
  }

  public getResult(): ArrayBuffer {
    return this.outputBuffer.getWrittenBytes().buffer as ArrayBuffer
  }

  private setupTables(compressionType: CompressionType, dictionarySize: DictionarySize): void {
    switch (compressionType) {
      case 'ascii': {
        for (let nCount = 0; nCount < 0x1_00; nCount++) {
          this.nChBits[nCount] = ChBitsAsc[nCount] + 1
          this.nChCodes[nCount] = ChCodeAsc[nCount] * 2
        }

        break
      }

      case 'binary': {
        let nChCode = 0
        for (let nCount = 0; nCount < 0x1_00; nCount++) {
          this.nChBits[nCount] = 9
          this.nChCodes[nCount] = nChCode
          nChCode = getLowestNBitsOf(nChCode, 16) + 2
        }

        break
      }
    }

    switch (dictionarySize) {
      case 'small': {
        this.dictionarySizeMask = nBitsOfOnes(4)
        break
      }

      case 'medium': {
        this.dictionarySizeMask = nBitsOfOnes(5)
        break
      }

      case 'large': {
        this.dictionarySizeMask = nBitsOfOnes(6)
        break
      }
    }

    let nCount = 0x1_00

    for (let i = 0; i < 0x10; i++) {
      for (let nCount2 = 0; nCount2 < 1 << ExLenBits[i]; nCount2++) {
        this.nChBits[nCount] = ExLenBits[i] + LenBits[i] + 1
        this.nChCodes[nCount] = (nCount2 << (LenBits[i] + 1)) | (LenCode[i] * 2) | 1
        nCount = nCount + 1
      }
    }
  }

  private outputHeader(compressionType: CompressionType, dictionarySize: DictionarySize): void {
    this.outputBuffer.appendByte(COMPRESSION_CODES[compressionType])
    this.outputBuffer.appendByte(DICTIONARY_CODES[dictionarySize])
    this.outputBuffer.appendByte(0)
  }

  private processInput(dictionarySize: DictionarySize): void {
    const blockSizeInBytes = DICTIONARY_SIZES[dictionarySize]

    if (this.inputBufferSize === 0) {
      return
    }

    if (this.inputBufferSize <= 2) {
      this.skipFirstTwoBytes()
      return
    }

    this.skipFirstTwoBytes()
    rememberPosition(this, this.inputBufferView, 0)
    rememberPosition(this, this.inputBufferView, 1)

    while (this.inputBufferSize > this.inputBufferStartIndex) {
      const repetition = findRepetitions(this, this.inputBufferView, this.inputBufferStartIndex)

      if (this.shouldUseRepetition(repetition, this.inputBufferView, this.inputBufferStartIndex)) {
        const { size, distance } = repetition
        const lengthByte = size + 0xfe
        this.outputBits(this.nChBits[lengthByte], this.nChCodes[lengthByte])

        if (size === 2) {
          const distanceByte = distance >> 2
          this.outputBits(this.distBits[distanceByte], this.distCodes[distanceByte])
          this.outputBits(2, distance & 3)
        } else {
          switch (dictionarySize) {
            case 'small': {
              const distanceByte = distance >> 4
              this.outputBits(this.distBits[distanceByte], this.distCodes[distanceByte])
              this.outputBits(4, this.dictionarySizeMask & distance)
              break
            }

            case 'medium': {
              const distanceByte = distance >> 5
              this.outputBits(this.distBits[distanceByte], this.distCodes[distanceByte])
              this.outputBits(5, this.dictionarySizeMask & distance)
              break
            }

            case 'large': {
              const distanceByte = distance >> 6
              this.outputBits(this.distBits[distanceByte], this.distCodes[distanceByte])
              this.outputBits(6, this.dictionarySizeMask & distance)
              break
            }
          }
        }

        for (
          let position = this.inputBufferStartIndex + 1;
          position < this.inputBufferStartIndex + size;
          position = position + 1
        ) {
          rememberPosition(this, this.inputBufferView, position)
        }

        this.inputBufferStartIndex = this.inputBufferStartIndex + size
      } else {
        const literalByte = this.inputBufferView[this.inputBufferStartIndex]
        this.outputBits(this.nChBits[literalByte], this.nChCodes[literalByte])
        this.inputBufferStartIndex = this.inputBufferStartIndex + 1
      }

      if (this.inputBufferStartIndex >= blockSizeInBytes) {
        this.inputBuffer = this.inputBuffer.slice(blockSizeInBytes)
        this.inputBufferView = asByteView(this.inputBuffer)
        this.inputBufferSize = this.inputBufferSize - blockSizeInBytes
        this.inputBufferStartIndex = this.inputBufferStartIndex - blockSizeInBytes
        resetMatchFinderState(this)
      }
    }
  }

  private writeTerminationLiteral(): void {
    this.outputBits(this.nChBits.at(-1) as number, this.nChCodes.at(-1) as number)
  }

  /**
   * Tells whether the repetition at the current position should be emitted. A short repetition that
   * could still be flushed is checked against a repetition that starts one byte later first.
   *
   * @param repetition The repetition found at the current position.
   * @param view The bytes of the input.
   * @param cursor The current position.
   * @returns True when the repetition should be emitted, false when the current byte becomes a literal.
   */
  private shouldUseRepetition(repetition: Repetition, view: Uint8Array, cursor: number): boolean {
    const isFlushable = isRepetitionFlushable(
      repetition.size,
      repetition.distance,
      this.inputBufferSize - this.inputBufferStartIndex,
    )

    if (isFlushable === false) {
      return false
    }

    if (isFlushable === null) {
      return !shouldDeferRepetition(this, view, cursor, repetition)
    }

    return true
  }

  /**
   * Repetitions are at least 2 bytes long,
   * so the initial 2 bytes can be moved to the output as is.
   */
  private skipFirstTwoBytes(): void {
    const availableBytes = Math.min(2, this.inputBufferSize - this.inputBufferStartIndex)

    for (let index = 0; index < availableBytes; index++) {
      const byte = this.inputBufferView[this.inputBufferStartIndex + index]

      this.outputBits(this.nChBits[byte], this.nChCodes[byte])
    }

    this.inputBufferStartIndex = this.inputBufferStartIndex + availableBytes
  }

  private outputBits(numberOfBits: number, bitBuffer: number): void {
    outputBits(this, numberOfBits, bitBuffer)
  }
}

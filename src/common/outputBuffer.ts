/**
 * The bytes of the compressed data, the encoder writes them through this interface. The implementations
 * differ: the simple api grows one buffer from the beginning, the stream api has the chunk oriented
 * `ExpandingBuffer`, so the shared encoder can not depend on a concrete buffer.
 */
export type OutputBuffer = {
  /**
   * The number of the bytes that are written so far.
   */
  size(): number
  /**
   * Reads a byte at the given offset, a negative offset counts back from the end.
   */
  readByte(offset: number): number
  /**
   * Writes a byte at the given offset, a negative offset counts back from the end.
   */
  setByte(offset: number, value: number): void
  /**
   * Appends a byte to the end of the written data.
   */
  appendByte(value: number): void
}

/**
 * The smallest size of the growing output buffer, so an empty input does not start with a zero sized
 * allocation that has to grow on the first byte.
 */
const MINIMUM_OUTPUT_SIZE_IN_BYTES = 0x1_00

/**
 * An output buffer that grows as bytes are written into it. The simple api has no chunks, only one
 * growing buffer and the result at the end.
 */
export class GrowingOutputBuffer implements OutputBuffer {
  private bytes: Uint8Array
  private length: number = 0

  constructor(initialSize: number = 0) {
    this.bytes = new Uint8Array(Math.max(initialSize, MINIMUM_OUTPUT_SIZE_IN_BYTES))
    this.length = 0
  }

  size(): number {
    return this.length
  }

  readByte(offset: number): number {
    return this.bytes[this.resolveIndex(offset)]
  }

  setByte(offset: number, value: number): void {
    const index = this.resolveIndex(offset)

    if (index < 0 || index >= this.length) {
      return
    }

    this.bytes[index] = value
  }

  appendByte(value: number): void {
    if (this.length === this.bytes.length) {
      this.growToFit(1)
    }

    this.bytes[this.length] = value
    this.length = this.length + 1
  }

  /**
   * Appends the given bytes to the end of the written data.
   *
   * @param bytes The bytes to append.
   */
  appendBytes(bytes: Uint8Array): void {
    if (bytes.length === 0) {
      return
    }

    if (this.length + bytes.length > this.bytes.length) {
      this.growToFit(bytes.length)
    }

    this.bytes.set(bytes, this.length)
    this.length = this.length + bytes.length
  }

  /**
   * Appends bytes copied from the already written data, starting `distance` bytes before its end.
   *
   * @remarks
   * The source is repeated when `numberOfBytes` is longer than `distance`, which is how the decoder
   * writes an overlapping repetition.
   *
   * @param distance The distance of the repetition, counted from the end of the written data.
   * @param numberOfBytes The number of bytes to append.
   * @throws `RangeError` when the distance is not within the written bytes.
   */
  appendRepetition(distance: number, numberOfBytes: number): void {
    if (numberOfBytes <= 0) {
      return
    }

    if (distance <= 0 || distance > this.length) {
      throw new RangeError('The repetition distance is outside the written bytes.')
    }

    if (this.length + numberOfBytes > this.bytes.length) {
      this.growToFit(numberOfBytes)
    }

    const destination = this.length
    for (let index = 0; index < numberOfBytes; index++) {
      this.bytes[destination + index] = this.bytes[destination + index - distance]
    }

    this.length = this.length + numberOfBytes
  }

  /**
   * Returns the bytes that are written so far.
   *
   * @returns A copy of the written bytes, so the encoder can keep writing.
   */
  getWrittenBytes(): Uint8Array {
    return this.bytes.slice(0, this.length)
  }

  /**
   * Returns the written bytes as an ArrayBuffer and detaches the internal buffer.
   *
   * @returns The bytes that are written so far.
   */
  takeArrayBuffer(): ArrayBuffer {
    const buffer = this.bytes.buffer as ArrayBuffer & {
      transferToFixedLength?: (length: number) => ArrayBuffer
    }

    if (typeof buffer.transferToFixedLength === 'function') {
      return buffer.transferToFixedLength(this.length)
    }

    return this.getWrittenBytes().buffer as ArrayBuffer
  }

  /**
   * Turns the offset into an index, a negative offset counts back from the written data.
   *
   * @param offset The offset to resolve.
   * @returns The index of the byte.
   */
  private resolveIndex(offset: number): number {
    if (offset < 0) {
      return this.length + offset
    }

    return offset
  }

  /**
   * Makes sure the buffer can hold the already written bytes and the additional bytes.
   *
   * @param numberOfAdditionalBytes The number of bytes to append after the written data.
   */
  private growToFit(numberOfAdditionalBytes: number): void {
    const requiredSize = this.length + numberOfAdditionalBytes
    if (requiredSize <= this.bytes.length) {
      return
    }

    let grownSize = Math.max(this.bytes.length * 2, MINIMUM_OUTPUT_SIZE_IN_BYTES)
    while (grownSize < requiredSize) {
      grownSize = grownSize * 2
    }

    const grown = new Uint8Array(grownSize)
    grown.set(this.bytes)
    this.bytes = grown
  }
}

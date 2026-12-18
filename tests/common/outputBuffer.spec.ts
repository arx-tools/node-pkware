import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { describe, it } from 'node:test'
import { GrowingOutputBuffer } from '../../src/common/outputBuffer.ts'

void describe('common/GrowingOutputBuffer', () => {
  void it('appends bytes after the written data', () => {
    const buffer = new GrowingOutputBuffer()

    buffer.appendByte(0x61)
    buffer.appendByte(0x62)
    buffer.appendByte(0x63)

    assert.equal(buffer.size(), 3)
    assert.deepEqual(Buffer.from(buffer.getWrittenBytes()), Buffer.from('abc'))
  })

  void it('appends a repetition that does not overlap the source', () => {
    const buffer = new GrowingOutputBuffer()

    for (const byte of [0x61, 0x62, 0x63, 0x64]) {
      buffer.appendByte(byte)
    }

    buffer.appendRepetition(4, 4)

    assert.equal(buffer.size(), 8)
    assert.deepEqual(Buffer.from(buffer.getWrittenBytes()), Buffer.from('abcdabcd'))
  })

  void it('appends an overlapping repetition', () => {
    const buffer = new GrowingOutputBuffer()

    for (const byte of [0x61, 0x62, 0x63]) {
      buffer.appendByte(byte)
    }

    buffer.appendRepetition(2, 5)

    assert.equal(buffer.size(), 8)
    assert.deepEqual(Buffer.from(buffer.getWrittenBytes()), Buffer.from('abcbcbcb'))
  })

  void it('grows the buffer for a repetition that does not fit', () => {
    const buffer = new GrowingOutputBuffer()

    for (let index = 0; index < 0x1_00; index++) {
      buffer.appendByte(index)
    }

    buffer.appendRepetition(0x1_00, 0x1_00)

    assert.equal(buffer.size(), 0x2_00)
    assert.deepEqual(
      Buffer.from(buffer.getWrittenBytes().subarray(0x1_00)),
      Buffer.from(
        Array.from({ length: 0x1_00 }, (_, index) => {
          return index
        }),
      ),
    )
  })

  void it('takes the written bytes as an array buffer', () => {
    const buffer = new GrowingOutputBuffer()

    buffer.appendByte(0x61)
    buffer.appendByte(0x62)
    buffer.appendByte(0x63)

    assert.deepEqual(Buffer.from(buffer.takeArrayBuffer()), Buffer.from('abc'))
  })

  void it('refuses a repetition distance outside the written data', () => {
    const buffer = new GrowingOutputBuffer()

    buffer.appendByte(0x61)

    assert.throws(() => {
      buffer.appendRepetition(0, 1)
    }, RangeError)
    assert.throws(() => {
      buffer.appendRepetition(2, 1)
    }, RangeError)
  })
})

void describe('common/GrowingOutputBuffer appendBytes', () => {
  void it('appends a byte array to the written data', () => {
    const buffer = new GrowingOutputBuffer()

    buffer.appendBytes(Uint8Array.from([0x61, 0x62]))
    buffer.appendBytes(Uint8Array.from([0x63]))

    assert.deepEqual(Buffer.from(buffer.getWrittenBytes()), Buffer.from('abc'))
  })
})

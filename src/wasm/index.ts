import { asByteView } from '../common/byteView.ts'
import { GrowingOutputBuffer } from '../common/outputBuffer.ts'
import { AbortedError, InvalidCompressionTypeError, InvalidDictionarySizeError } from '../errors.ts'
import { wasmBase64 } from './pkwareWasm.ts'

const base64Alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/**
 * Decodes the base64 encoded Wasm module.
 *
 * @param value The base64 string.
 * @returns The Wasm bytes.
 * @throws `AbortedError` when the base64 string is invalid.
 */
function decodeBase64(value: string): Uint8Array {
  let padding = 0

  if (value.endsWith('==')) {
    padding = 2
  } else if (value.endsWith('=')) {
    padding = 1
  }

  const groups = value.length / 4
  const baseLength = groups * 3
  const result = new Uint8Array(baseLength - padding)
  let resultIndex = 0

  for (let index = 0; index < value.length; index = index + 4) {
    const first = base64Alphabet.indexOf(value.charAt(index))
    const second = base64Alphabet.indexOf(value.charAt(index + 1))
    let third = 0
    let fourth = 0
    let hasThird = false
    let hasFourth = false

    if (first === -1 || second === -1) {
      throw new AbortedError()
    }

    if (value.charAt(index + 2) !== '=') {
      third = base64Alphabet.indexOf(value.charAt(index + 2))
      hasThird = true

      if (third === -1) {
        throw new AbortedError()
      }
    }

    if (value.charAt(index + 3) !== '=') {
      fourth = base64Alphabet.indexOf(value.charAt(index + 3))
      hasFourth = true

      if (fourth === -1) {
        throw new AbortedError()
      }
    }

    const combined = (first << 18) | (second << 12) | (third << 6) | fourth

    result[resultIndex] = (combined >> 16) & 0xff
    resultIndex = resultIndex + 1

    if (hasThird) {
      result[resultIndex] = (combined >> 8) & 0xff
      resultIndex = resultIndex + 1
    }

    if (hasFourth) {
      result[resultIndex] = combined & 0xff
      resultIndex = resultIndex + 1
    }
  }

  return result
}

const wasmBytes = decodeBase64(wasmBase64)
const wasmModule = new WebAssembly.Module(wasmBytes)

let memoryView: Uint8Array = new Uint8Array(0)
let memoryDataView: DataView = new DataView(new ArrayBuffer(0))
let currentInput: Uint8Array = new Uint8Array(0)
let currentInputPosition = 0
const emptyOutputBuffer = new GrowingOutputBuffer()
let currentOutput = emptyOutputBuffer

/**
 * Copies input bytes from JavaScript into the Wasm memory.
 *
 * @param bufferPointer The destination address in the Wasm memory.
 * @param sizePointer The address of the requested number of bytes.
 * @returns The number of bytes that were read.
 */
function readBuffer(bufferPointer: number, sizePointer: number): number {
  const requested = memoryDataView.getUint32(sizePointer, true)
  const remaining = currentInput.length - currentInputPosition
  const count = Math.min(requested, remaining)

  memoryView.set(currentInput.subarray(currentInputPosition, currentInputPosition + count), bufferPointer)
  currentInputPosition = currentInputPosition + count

  return count
}

/**
 * Copies output bytes from the Wasm memory into the JavaScript result buffer.
 *
 * @param bufferPointer The source address in the Wasm memory.
 * @param sizePointer The address of the number of bytes.
 */
function writeBuffer(bufferPointer: number, sizePointer: number): void {
  const count = memoryDataView.getUint32(sizePointer, true)

  currentOutput.appendBytes(memoryView.subarray(bufferPointer, bufferPointer + count))
}

const instance = new WebAssembly.Instance(wasmModule, {
  env: {
    readBuffer,
    writeBuffer,
  },
})
const wasmMemory = instance.exports.memory as WebAssembly.Memory
const decode = instance.exports.decode as () => number

memoryView = new Uint8Array(wasmMemory.buffer)
memoryDataView = new DataView(wasmMemory.buffer)

/**
 * Decompresses a PKWARE blast stream with the WebAssembly decoder.
 *
 * @param input The compressed bytes.
 * @returns The decompressed bytes.
 * @throws `AbortedError` when the input is malformed.
 * @throws `InvalidCompressionTypeError` when the compression type is not a known value.
 * @throws `InvalidDictionarySizeError` when the dictionary size is not a known value.
 */
export function explode(input: ArrayBufferLike | Uint8Array): ArrayBuffer {
  const inputBytes = asByteView(input)
  const output = new GrowingOutputBuffer(inputBytes.length * 2.25)

  currentInput = inputBytes
  currentInputPosition = 0
  currentOutput = output

  let result: number

  try {
    result = decode()
  } finally {
    currentInput = new Uint8Array(0)
    currentOutput = emptyOutputBuffer
  }

  if (result === 0) {
    return output.takeArrayBuffer()
  }

  if (result === 1) {
    throw new InvalidDictionarySizeError()
  }

  if (result === 2) {
    throw new InvalidCompressionTypeError()
  }

  throw new AbortedError()
}

export { explode as decompress }

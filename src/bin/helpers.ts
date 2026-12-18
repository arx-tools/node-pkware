import * as fs from 'node:fs'
import * as path from 'node:path'
import * as process from 'node:process'
import { fileURLToPath } from 'node:url'

function isDecimalString(input: string): boolean {
  return /^\d+$/.test(input)
}

function isFullHexString(input: string): boolean {
  return /^\s*0x[\da-f]+\s*$/.test(input)
}

export function parseNumberString(n?: string, defaultValue: number = 0): number {
  if (n === undefined) {
    return defaultValue
  }

  if (isDecimalString(n)) {
    return Number.parseInt(n, 10)
  }

  if (isFullHexString(n)) {
    return Number.parseInt(n.replace(/^0x/, ''), 16)
  }

  return defaultValue
}

export function pathToRepoRoot(): string {
  const filename = fileURLToPath(import.meta.url)
  const dirname = path.dirname(filename)

  return path.resolve(dirname, '../../')
}

function pathToPackageJson(): string {
  return path.resolve(pathToRepoRoot(), './package.json')
}

export async function getPackageVersion(): Promise<string> {
  try {
    const rawIn = await fs.promises.readFile(pathToPackageJson(), 'utf8')
    const { version } = JSON.parse(rawIn) as { version: string }
    return version
  } catch {
    return 'unknown'
  }
}

export async function fileExists(filename: string): Promise<boolean> {
  try {
    await fs.promises.access(filename, fs.constants.R_OK)
    return true
  } catch {
    return false
  }
}

export async function getInputStream(filename?: string): Promise<NodeJS.ReadableStream> {
  if (filename === undefined) {
    process.stdin.resume()
    return process.stdin
  }

  if (await fileExists(filename)) {
    return fs.createReadStream(filename)
  }

  throw new Error('input file does not exist')
}

export function getOutputStream(filename?: string): NodeJS.WritableStream {
  if (filename === undefined) {
    return process.stdout
  }

  return fs.createWriteStream(filename)
}

/**
 * Prints the command line help of one of the codec commands.
 *
 * @param command The command to describe.
 */
export function showHelp(command: 'explode' | 'implode'): void {
  let compressionOptions = ''
  let description = 'Decompress a pkware stream.'

  if (command === 'implode') {
    compressionOptions = `  -a, --ascii             Compress as ASCII text
  -b, --binary            Compress as binary data
  -s, --small             Use the 1 KiB dictionary
  -m, --medium            Use the 2 KiB dictionary
  -l, --large             Use the 4 KiB dictionary
`
    description =
      'Compress a pkware stream. Exactly one of --ascii or --binary and one of --small, --medium or --large is required.'
  }

  console.log(`Usage: ${command} [options] [input]

${description} Reads standard input when no input file is given and writes standard output when no output file is given.

Options:
${compressionOptions}  -h, --help              Show this help and exit
  -v, --version           Show the version and exit
      --output <file>     Write to a file instead of standard output
      --offset <number>   Start at a byte offset (decimal or 0x hex)
      --drop-before-offset
                          Drop the bytes before the offset instead of keeping them
      --verbose           Print progress information`)
}

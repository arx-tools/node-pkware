#!/usr/bin/env -S node --enable-source-maps

import * as process from 'node:process'
import minimist from 'minimist-lite'
import { explode } from '../stream/index.ts'
import {
  transformEmpty,
  transformIdentity,
  transformSplitBy,
  splitAt,
  through,
  type StreamHandler,
} from '../stream/stream.ts'
import type { Config } from '../stream/types.ts'
import { getPackageVersion, parseNumberString, getInputStream, getOutputStream, showHelp } from './helpers.ts'

type AppArgs = {
  _: string[]
  output?: string
  offset?: string
  version: boolean
  help: boolean
  'drop-before-offset': boolean
  verbose: boolean
  v: boolean
  h: boolean
}

const unknownOptions: string[] = []
const args: AppArgs = minimist(process.argv.slice(2), {
  string: ['output', 'offset'],
  boolean: ['version', 'help', 'drop-before-offset', 'verbose'],
  alias: {
    v: 'version',
    h: 'help',
  },
  unknown: (argument) => {
    if (argument.startsWith('-')) {
      unknownOptions.push(argument)
    }

    return true
  },
})

// eslint-disable-next-line max-params -- can't really compress the params further without ruining readability
async function decompress(
  input: NodeJS.ReadableStream,
  output: NodeJS.WritableStream,
  offset: number,
  keepHeader: boolean,
  config: Config,
): Promise<void> {
  let leftHandler: StreamHandler
  if (keepHeader) {
    leftHandler = transformIdentity()
  } else {
    leftHandler = transformEmpty()
  }

  const rightHandler = explode(config)

  const handler = transformSplitBy(splitAt(offset), leftHandler, rightHandler)

  await new Promise<void>((resolve, reject) => {
    input.pipe(through(handler).on('error', reject)).pipe(output).on('finish', resolve).on('error', reject)
  })
}

if (args.help) {
  showHelp('explode')
  process.exit(0)
}

if (args.version) {
  const version = await getPackageVersion()
  console.log(`node-pkware - version ${version}`)
  process.exit(0)
}

let input: NodeJS.ReadableStream
let output: NodeJS.WritableStream
try {
  if (unknownOptions.length > 0) {
    throw new Error(`unknown option(s): ${unknownOptions.join(', ')}`)
  }

  if (args._.length > 1) {
    throw new Error('only one input file can be specified')
  }

  input = await getInputStream(args._[0])
  output = getOutputStream(args.output)
} catch (error: unknown) {
  console.error('error:', (error as Error).message)
  process.exit(1)
}

const offset = parseNumberString(args.offset, 0)
const keepHeader = !args['drop-before-offset']
const config: Config = {
  verbose: args.verbose,
}

try {
  await decompress(input, output, offset, keepHeader, config)
  process.exit(0)
} catch (error: unknown) {
  console.error('error:', (error as Error).message)
  process.exit(1)
}

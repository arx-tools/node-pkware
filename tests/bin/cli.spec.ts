import assert from 'node:assert/strict'
import { spawnSync, type SpawnSyncReturns } from 'node:child_process'
import * as process from 'node:process'
import { describe, it } from 'node:test'
import { pathToRepoRoot } from '../../src/bin/helpers.ts'

/**
 * Runs one of the codec commands from the source tree.
 *
 * @param command The command to run.
 * @param args The command line arguments.
 * @returns The result of the child process.
 */
function runCommand(command: 'explode' | 'implode', args: string[]): SpawnSyncReturns<string> {
  // eslint-disable-next-line n/no-sync -- these two short CLI checks do not need asynchronous handling
  return spawnSync(process.execPath, [`src/bin/${command}.ts`, ...args], {
    cwd: pathToRepoRoot(),
    encoding: 'utf8',
  })
}

void describe('bin', () => {
  for (const command of ['explode', 'implode'] as const) {
    void it(`${command} shows help without requiring the compression options`, () => {
      const result = runCommand(command, ['--help'])

      assert.equal(result.status, 0)
      assert.match(result.stdout, new RegExp(`Usage: ${command} \\[options\\] \\[input\\]`))
    })
  }

  void it('rejects unknown options', () => {
    const result = runCommand('explode', ['--unknown-option'])

    assert.equal(result.status, 1)
    assert.match(result.stderr, /unknown option\(s\): --unknown-option/)
  })

  void it('rejects more than one input file', () => {
    const result = runCommand('explode', ['first.llf', 'second.llf'])

    assert.equal(result.status, 1)
    assert.match(result.stderr, /only one input file can be specified/)
  })
})

import { describe, expect, it } from 'vitest'
import { buildCheckProgram, CHECK_MARKER, parseCheckOutput, parseTests } from './pythonExercise'

describe('python exercise tests', () => {
  it('splits «# test:» blocks and names loose code', () => {
    const tests = parseTests('assert f(1) == 1\n# test: due\nassert f(2) == 4\nassert f(3) == 9\n\n# TEST:   \nassert True\n')
    expect(tests).toEqual([
      { name: 'Test 1', code: 'assert f(1) == 1' },
      { name: 'due', code: 'assert f(2) == 4\nassert f(3) == 9' },
      { name: 'Test 3', code: 'assert True' },
    ])
    expect(parseTests('')).toEqual([])
  })

  it('reads the marker line of a check', () => {
    const text = `ciao\n${CHECK_MARKER}{"error": null, "output": "ciao", "results": [{"name": "a", "ok": true}]}\n`
    expect(parseCheckOutput(text)).toEqual({ error: null, output: 'ciao', results: [{ name: 'a', ok: true }] })
    expect(parseCheckOutput('nothing')).toBeNull()
  })

  it('encodes the code so quotes and backslashes cannot break the program', () => {
    const program = buildCheckProgram('print("zzq\\"""\\n")\nimport math', [{ name: 'x', code: 'assert 1' }], true)
    expect(program).toContain('try:\n    import math\n')
    expect(program).not.toContain('zzq')
  })
})

import { describe, expect, it } from 'vitest'
import { appendStream, buildSandboxDocument, JS_EXERCISE_TEMPLATE, JS_RUNTIME, JS_WEB_EXERCISE_TEMPLATE, parseJsTests } from './jsExercise'

describe('JavaScript exercises', () => {
  it('splits tests on // test: lines', () => {
    expect(parseJsTests('assert(true)\n// test: somma\nassertEqual(f(1), 2)\n\n//test:\nassert(OUTPUT)')).toEqual([
      { name: 'Test 1', code: 'assert(true)' },
      { name: 'somma', code: 'assertEqual(f(1), 2)' },
      { name: 'Test 3', code: 'assert(OUTPUT)' },
    ])
  })

  it('merges console chunks per stream and marks stderr red', () => {
    let outputs = appendStream([], 'stdout', 'a\n')
    outputs = appendStream(outputs, 'stdout', 'b\n')
    outputs = appendStream(outputs, 'stderr', 'x\n')
    expect(outputs).toEqual([{ output_type: 'stream', text: 'a\nb\n' }, { output_type: 'stream', text: '\x1b[31mx\n' }])
  })

  it('embeds code that contains </script> without breaking the sandbox page', () => {
    const doc = buildSandboxDocument({ code: 'console.log("</script><b>") ', tests: null, mode: 'console', html: '' })
    expect(doc.match(/<\/script>/g)).toHaveLength(1)
    expect(doc).not.toContain(' ')
  })

  it('puts the teacher page in the body only for web exercises', () => {
    expect(buildSandboxDocument({ code: '', tests: null, mode: 'web', html: '<p id="x">0</p>' })).toContain('<body><p id="x">0</p><script>')
    expect(buildSandboxDocument({ code: '', tests: null, mode: 'console', html: '<p id="x">0</p>' })).not.toContain('<p id="x">')
  })

  it('keeps the runtime plain ASCII and free of template placeholders', () => {
    expect(/[^\x00-\x7f]/.test(JS_RUNTIME)).toBe(false)
    expect(JS_RUNTIME).not.toContain('${')
  })

  it('templates are JavaScript cells', () => {
    expect(JS_EXERCISE_TEMPLATE(2)).toContain('data-lang="javascript" data-mode="console"')
    expect(JS_WEB_EXERCISE_TEMPLATE(3)).toContain('data-mode="web"><pre data-part="html">')
  })
})

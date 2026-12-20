import { generatePoContent, parsePoFile } from '../src/lib/po-parser'

describe('PO preservation (obsolete blocks and comment order)', () => {
  it('preserves obsolete #~ blocks in ordered output but excludes them from workflow entries', () => {
    const po = `msgid ""\nmsgstr ""\n"Language: my\\n"\n\n# Translator note\n#: src/a.c:1\n#, fuzzy\n#| msgid "Old"\nmsgid "Hello"\nmsgstr ""\n\n#~ msgid "Old removed"\n#~ msgstr "ဟောင်း"\n\nmsgid "Bye"\nmsgstr "နှုတ်ဆက်"\n`

    const parsed = parsePoFile(po, 'sample.po')
    expect(parsed.all_entries.map(e => e.msgid)).toEqual(['Hello', 'Bye'])
    expect(parsed.ordered_blocks?.some(b => b.kind === 'obsolete' && b.raw.includes('#~ msgid "Old removed"'))).toBe(true)

    const out = generatePoContent(parsed.all_entries, parsed.po_headers, { orderedBlocks: parsed.ordered_blocks })
    expect(out).toContain('#~ msgid "Old removed"')
    expect(out).toContain('#~ msgstr "ဟောင်း"')

    // obsolete block should appear between Hello and Bye (original order)
    const helloPos = out.indexOf('msgid "Hello"')
    const obsoletePos = out.indexOf('#~ msgid "Old removed"')
    const byePos = out.indexOf('msgid "Bye"')
    expect(helloPos).toBeGreaterThan(-1)
    expect(obsoletePos).toBeGreaterThan(helloPos)
    expect(byePos).toBeGreaterThan(obsoletePos)
  })

  it('preserves original comment order semantically', () => {
    const po = `msgid ""\nmsgstr ""\n\n#: src/ref.c:9\n# translator before extracted\n#. extracted note\n#, fuzzy\n#| msgid "Prev"\nmsgid "Thing"\nmsgstr ""\n`
    const parsed = parsePoFile(po, 'c.po')
    const out = generatePoContent(parsed.all_entries, parsed.po_headers, { orderedBlocks: parsed.ordered_blocks })

    const ref = out.indexOf('#: src/ref.c:9')
    const translator = out.indexOf('# translator before extracted')
    const extracted = out.indexOf('#. extracted note')
    const flag = out.indexOf('#, fuzzy')
    const prev = out.indexOf('#| msgid "Prev"')
    expect([ref, translator, extracted, flag, prev].every(i => i > -1)).toBe(true)
    expect(ref).toBeLessThan(translator)
    expect(translator).toBeLessThan(extracted)
    expect(extracted).toBeLessThan(flag)
    expect(flag).toBeLessThan(prev)
  })
})

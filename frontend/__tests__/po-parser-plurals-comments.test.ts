import { generatePoContent, parsePoFile } from '../src/lib/po-parser'

describe('PO parser plural/comment support', () => {
  it('parses and round-trips plural entries and comments', () => {
    const po = `msgid ""
msgstr ""
"Language: en\\n"
"Plural-Forms: nplurals=2; plural=(n != 1);\\n"

# Translator note
#. Extracted note
#: src/foo.c:12
#, fuzzy
#| msgid "Old file"
msgctxt "menu"
msgid "%d file"
msgid_plural "%d files"
msgstr[0] "%d ဖိုင်"
msgstr[1] "%d ဖိုင်များ"
`

    const parsed = parsePoFile(po, 'plural.po')
    expect(parsed.all_entries).toHaveLength(1)
    const entry = parsed.all_entries[0]
    expect(entry.msgctxt).toBe('menu')
    expect(entry.msgid).toBe('%d file')
    expect(entry.msgid_plural).toBe('%d files')
    expect(entry.msgstr).toBe('%d ဖိုင်')
    expect(entry.msgstr_plural).toEqual(['%d ဖိုင်', '%d ဖိုင်များ'])
    expect(entry.flags).toContain('fuzzy')
    expect(entry.occurrences).toEqual(['src/foo.c:12'])
    expect(entry.tcomment).toBe('Extracted note')
    expect(entry.translatorComments).toEqual(['Translator note'])
    expect(entry.previousComments).toEqual(['msgid "Old file"'])

    const out = generatePoContent(parsed.all_entries, parsed.po_headers)
    expect(out).toContain('msgid_plural "%d files"')
    expect(out).toContain('msgstr[0] "%d ဖိုင်"')
    expect(out).toContain('msgstr[1] "%d ဖိုင်များ"')
    expect(out).toContain('#, fuzzy')
    expect(out).toContain('#. Extracted note')
    expect(out).toContain('#: src/foo.c:12')
    expect(out).toContain('# Translator note')
    expect(out).toContain('#| msgid "Old file"')
    expect(out).toContain('msgctxt "menu"')
  })

  it('keeps untranslated plural entries in untranslated list', () => {
    const po = `msgid ""\nmsgstr ""\n\nmsgid "One"\nmsgid_plural "Many"\nmsgstr[0] ""\nmsgstr[1] ""\n`
    const parsed = parsePoFile(po, 'u.po')
    expect(parsed.untranslated).toHaveLength(1)
    expect(parsed.untranslated[0].msgid_plural).toBe('Many')
  })

  it('ignores obsolete entries', () => {
    const po = `msgid ""\nmsgstr ""\n\n#~ msgid "Old"\n#~ msgstr "ဟောင်း"\n\nmsgid "Live"\nmsgstr ""\n`
    const parsed = parsePoFile(po, 'obs.po')
    expect(parsed.all_entries).toHaveLength(1)
    expect(parsed.all_entries[0].msgid).toBe('Live')
  })
})

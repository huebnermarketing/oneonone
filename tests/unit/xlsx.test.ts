import { describe, it, expect } from 'vitest'
import { inflateRawSync } from 'node:zlib'
import { buildXlsx, columnName, crc32, excelSerial, xmlText, zip } from '@/lib/xlsx'

/** Read a zip back (stored central directory) — enough to check what buildXlsx wrote. */
function unzip(buf: Buffer): Record<string, string> {
  const out: Record<string, string> = {}
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  const count = buf.readUInt16LE(end + 10)
  let p = buf.readUInt32LE(end + 16)
  for (let i = 0; i < count; i++) {
    const csize = buf.readUInt32LE(p + 20)
    const nameLen = buf.readUInt16LE(p + 28)
    const local = buf.readUInt32LE(p + 42)
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8')
    const dataStart = local + 30 + buf.readUInt16LE(local + 26)
    const data = inflateRawSync(buf.subarray(dataStart, dataStart + csize))
    expect(crc32(data)).toBe(buf.readUInt32LE(p + 16))
    out[name] = data.toString('utf8')
    p += 46 + nameLen
  }
  return out
}

describe('xlsx helpers', () => {
  it('column names', () => {
    expect([0, 25, 26, 51, 701, 702].map(columnName)).toEqual(['A', 'Z', 'AA', 'AZ', 'ZZ', 'AAA'])
  })
  it('escapes XML and drops control characters', () => {
    expect(xmlText('a<b>&"c"\u0001')).toBe('a&lt;b&gt;&amp;&quot;c&quot;')
  })
  it('Excel serial dates use the zone wall-clock time', () => {
    const d = new Date('2026-12-16T06:30:00Z') // 12:00 in Kolkata
    expect(excelSerial(d, 'UTC')).toBeCloseTo(46372 + 6.5 / 24, 6)
    expect(excelSerial(d, 'Asia/Kolkata')).toBeCloseTo(46372.5, 6)
  })
  it('crc32 matches the standard check value', () => {
    expect(crc32(Buffer.from('123456789'))).toBe(0xcbf43926)
  })
  it('zip round-trips UTF-8 names and content', () => {
    const files = unzip(zip([['a.txt', 'hello'], ['dir/ü.txt', 'wörld']]))
    expect(files).toEqual({ 'a.txt': 'hello', 'dir/ü.txt': 'wörld' })
  })
})

describe('buildXlsx', () => {
  it('writes header, frozen pane, filter, typed cells', () => {
    const files = unzip(
      buildXlsx({
        name: 'Meetings',
        timeZone: 'UTC',
        columns: [{ header: 'When' }, { header: 'Who', width: 30 }, { header: 'Min' }],
        rows: [[new Date('2026-12-16T00:00:00Z'), 'Asha & Co <x>', 15], [null, '=SUM(A1)', 30]],
      })
    )
    expect(Object.keys(files).sort()).toEqual(
      ['[Content_Types].xml', '_rels/.rels', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/workbook.xml', 'xl/worksheets/sheet1.xml'].sort()
    )
    const sheet = files['xl/worksheets/sheet1.xml']
    expect(sheet).toContain('<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>')
    expect(sheet).toContain('<autoFilter ref="A1:C3"/>')
    expect(sheet).toContain('<col min="2" max="2" width="30" customWidth="1"/>')
    expect(sheet).toContain('<c r="A1" t="inlineStr" s="1"><is><t xml:space="preserve">When</t></is></c>')
    expect(sheet).toContain('<c r="A2" s="2"><v>46372</v></c>')
    expect(sheet).toContain('<t xml:space="preserve">Asha &amp; Co &lt;x&gt;</t>')
    expect(sheet).toContain('<c r="C2"><v>15</v></c>')
    // text that looks like a formula stays text
    expect(sheet).toContain('<c r="B3" t="inlineStr"><is><t xml:space="preserve">=SUM(A1)</t></is></c>')
    expect(sheet).not.toContain('<f>')
    expect(files['xl/workbook.xml']).toContain(`'Meetings'!$A$1:$C$3`)
  })
})

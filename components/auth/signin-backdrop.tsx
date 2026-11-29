import { cn } from '@/lib/utils'
import styles from './signin-backdrop.module.css'

/**
 * Decorative background for the sign-in page: columns of one-on-one meeting cards drifting past,
 * tilted and dimmed so the login card stays the focus. Names are first names of active people
 * (lib/signin-backdrop.ts); everything else (times, statuses) is illustrative. Deterministic, so the
 * server and client render the same markup.
 */

const COLUMNS = 7
// One copy of a column must be taller than the (oversized, tilted) stage, or the loop shows empty track
const CARDS_PER_COLUMN = 20
/** How visible the calendar is (0..1). The login card is always the brightest thing on the page. */
const STRENGTH = 0.3

const TIMES = ['11:00 AM', '11:30 AM', '12:15 PM', '2:00 PM', '3:30 PM', '4:00 PM', '5:15 PM', '6:00 PM']
const STATUSES = [
  { label: 'Scheduled', bg: 'rgba(59,130,246,0.14)', fg: '#93C5FD', live: false },
  { label: 'Completed', bg: 'rgba(34,197,94,0.14)', fg: '#86EFAC', live: false },
  { label: 'Recording', bg: 'rgba(239,68,68,0.16)', fg: '#FCA5A5', live: true },
  { label: 'Form submitted', bg: 'rgba(245,158,11,0.14)', fg: '#FCD34D', live: false },
  { label: 'Summary ready', bg: 'rgba(168,85,247,0.16)', fg: '#D8B4FE', live: false },
]
const AVATAR_BG = ['#3A3A40', '#33384A', '#34413A', '#3E3549']

interface Card {
  time: string
  length: string
  lead: string
  person: string | null
  avatarBg: string
  status: (typeof STATUSES)[number]
}

export function buildColumns(names: string[]): Card[][] {
  const cols: Card[][] = []
  for (let c = 0; c < COLUMNS; c++) {
    const cards: Card[] = []
    for (let i = 0; i < CARDS_PER_COLUMN; i++) {
      const k = c * CARDS_PER_COLUMN + i
      const person = names.length ? names[(k * 7 + c) % names.length] : null
      const lead = names.length ? names[(k * 5 + 3) % names.length] : ''
      cards.push({
        time: TIMES[(k * 7) % TIMES.length],
        length: k % 3 === 0 ? '30 min' : '15 min',
        lead: lead.charAt(0),
        person,
        avatarBg: AVATAR_BG[k % AVATAR_BG.length],
        status: STATUSES[(k * 3 + c) % STATUSES.length],
      })
    }
    cols.push(cards)
  }
  return cols
}

export function SignInBackdrop({ names }: { names: string[] }) {
  const columns = buildColumns(names)
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
      <div
        className="absolute -inset-y-[30%] -inset-x-[15%] grid grid-cols-3 md:grid-cols-7 gap-[18px] -rotate-12"
        style={{ opacity: STRENGTH, filter: 'blur(0.6px)' }}
      >
        {columns.map((cards, c) => (
          <div key={c} className={cn(c >= 3 && 'hidden md:block')}>
            <div
              className={cn(styles.column, 'flex flex-col gap-[18px]')}
              style={{
                // Same drift speed however long the column is (~52–81 s per 6 cards)
                animationDuration: `${Math.round(((52 + ((c * 9) % 30)) * CARDS_PER_COLUMN) / 6)}s`,
                animationDirection: c % 2 ? 'reverse' : 'normal',
                animationDelay: `-${c * 7}s`,
              }}
            >
              {/* Two copies so the -50% loop is seamless */}
              {[...cards, ...cards].map((k, i) => (
                <div key={i} className="rounded-2xl border border-white/[0.06] bg-[#232327] p-3.5 flex flex-col gap-2.5">
                  <div className="flex items-center justify-between text-xs text-[#8E8E93]">
                    <span className="font-bold text-[#D1D1D6]">{k.time}</span>
                    <span>{k.length}</span>
                  </div>
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="flex flex-shrink-0">
                      <span className="w-[26px] h-[26px] rounded-full flex items-center justify-center text-[10px] font-bold bg-orange text-white border-2 border-[#232327]">
                        {k.lead}
                      </span>
                      <span
                        className="w-[26px] h-[26px] -ml-2 rounded-full flex items-center justify-center text-[10px] font-bold text-[#E5E5EA] border-2 border-[#232327]"
                        style={{ background: k.avatarBg }}
                      >
                        {k.person?.charAt(0) ?? ''}
                      </span>
                    </span>
                    <span className="text-[13px] font-semibold text-[#E5E5EA] truncate">{k.person ?? 'One-on-one'}</span>
                  </div>
                  <span
                    className="self-start inline-flex items-center gap-1.5 px-[9px] py-[3px] rounded-full text-[11px] font-semibold"
                    style={{ background: k.status.bg, color: k.status.fg }}
                  >
                    <span className={cn('w-1.5 h-1.5 rounded-full', k.status.live && styles.rec)} style={{ background: k.status.fg }} />
                    {k.status.label}
                  </span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
      {/* Diagonal fade (edge tilted ~30°, rising left to right): top-left stays visible, bottom-right sinks
          into the background, so cards drift in and out of the shadow as the columns move */}
      <div
        className="absolute inset-0"
        style={{
          background:
            'linear-gradient(150deg, rgba(20,20,22,0) 0%, rgba(20,20,22,0) 38%, rgba(20,20,22,0.55) 55%, rgba(20,20,22,0.9) 70%, #141416 82%)',
        }}
      />
      {/* Darker in the middle so the login card stands out */}
      <div
        className="absolute inset-0"
        style={{
          background:
            'radial-gradient(ellipse 520px 440px at 50% 50%, rgba(20,20,22,0.92) 30%, rgba(20,20,22,0.4) 75%, rgba(20,20,22,0.2) 100%)',
        }}
      />
    </div>
  )
}

export const riseClass = styles.rise

import { cn } from '@/lib/utils'

/**
 * One-on-One brand (logo option 06 "Talk 1:1": a speech bubble holding 1:1, WLIQ colors).
 * The "1"s are cut out of the bubble (even-odd), so the mark works on any background; the colon is
 * always brand orange. Favicons: app/icon1.svg, app/icon2.png, app/apple-icon.png.
 */

const BUBBLE =
  'M16 9h32a10 10 0 0 1 10 10v18a10 10 0 0 1-10 10H29l-13 10V47A10 10 0 0 1 6 37V19A10 10 0 0 1 16 9z' +
  'M21.25 18a3.25 3.25 0 0 1 3.25 3.25v13.5a3.25 3.25 0 0 1-6.5 0v-13.5A3.25 3.25 0 0 1 21.25 18z' +
  'M42.75 18a3.25 3.25 0 0 1 3.25 3.25v13.5a3.25 3.25 0 0 1-6.5 0v-13.5A3.25 3.25 0 0 1 42.75 18z'

/** The bubble mark alone; takes its color from `currentColor`. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" aria-hidden="true" className={cn('block flex-shrink-0', className)}>
      <path d={BUBBLE} fill="currentColor" fillRule="evenodd" />
      <circle cx="32" cy="23" r="3.3" fill="#F37022" />
      <circle cx="32" cy="33" r="3.3" fill="#F37022" />
    </svg>
  )
}

const TILE = {
  sm: { box: 'w-8 h-8 rounded-[8px]', mark: 'w-5 h-5' },
  md: { box: 'w-10 h-10 rounded-[10px]', mark: 'w-6 h-6' },
  lg: { box: 'w-16 h-16 rounded-[16px]', mark: 'w-10 h-10' },
} as const

/** App icon: white mark on a charcoal tile (same as the favicon). */
export function AppIcon({ size = 'md', className }: { size?: keyof typeof TILE; className?: string }) {
  return (
    <span aria-hidden="true" className={cn('inline-flex items-center justify-center bg-[#1D1D20] text-white flex-shrink-0', TILE[size].box, className)}>
      <LogoMark className={TILE[size].mark} />
    </span>
  )
}

/** Horizontal lockup: mark + "One-on-One". Dark on light, white on dark. */
export function Logo({ className, markClassName, textClassName }: { className?: string; markClassName?: string; textClassName?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-2.5 text-[#1D1D20] dark:text-white', className)}>
      <LogoMark className={cn('w-9 h-9', markClassName)} />
      <span className={cn('text-lg font-black tracking-tight leading-none', textClassName)}>One-on-One</span>
    </span>
  )
}

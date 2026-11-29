import { Suspense } from 'react'
import { SignInBackdrop, riseClass } from '@/components/auth/signin-backdrop'
import { getBackdropNames } from '@/lib/signin-backdrop'
import { SignInCard } from './signin-card'

// Reads active people's first names (cached for an hour in lib/signin-backdrop.ts)
export const dynamic = 'force-dynamic'

export default async function SignInPage() {
  const names = await getBackdropNames()
  return (
    <div className="relative min-h-screen overflow-hidden bg-[#141416] text-white">
      <SignInBackdrop names={names} />
      <main className="relative min-h-screen flex flex-col items-center justify-center gap-7 px-6 py-8">
        <Suspense fallback={<div className="w-full max-w-[400px] h-[380px] rounded-3xl bg-white/95" />}>
          <SignInCard riseClass={riseClass} />
        </Suspense>
        <p className="text-xs text-[#A1A1A6]">AMI Agency Advantage · One-on-One Meeting System</p>
      </main>
    </div>
  )
}

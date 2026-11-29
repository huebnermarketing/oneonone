'use client'

import { signIn } from 'next-auth/react'
import { useSearchParams } from 'next/navigation'
import { useState } from 'react'
import { Users } from 'lucide-react'
import { cn } from '@/lib/utils'

/** The login card: always light, on the dark animated backdrop (components/auth/signin-backdrop.tsx). */
export function SignInCard({ riseClass }: { riseClass?: string }) {
  const searchParams = useSearchParams()
  const callbackUrl = searchParams.get('callbackUrl') || '/dashboard'
  const error = searchParams.get('error')
  const [redirecting, setRedirecting] = useState(false)

  return (
    <div
      className={cn(
        'w-full max-w-[400px] rounded-3xl bg-white text-dark-gray px-7 sm:px-9 pt-10 pb-8 flex flex-col items-center gap-6 text-center',
        'shadow-[0_0_0_1px_rgba(255,255,255,0.08),0_40px_100px_rgba(0,0,0,0.6)]',
        riseClass
      )}
    >
      <span aria-hidden="true" className="w-16 h-16 rounded-[18px] bg-dark-gray flex items-center justify-center">
        <Users className="w-8 h-8 text-white" strokeWidth={1.8} />
      </span>
      <div>
        <h1 className="text-[28px] font-bold tracking-tight">One-on-One</h1>
        <p className="mt-1.5 text-[15px] text-medium-gray">Sign in to continue</p>
      </div>

      {error && (
        <div role="alert" className="w-full rounded-xl bg-red-50 border border-red-200 px-4 py-3">
          <p className="text-sm text-red-600">
            {error === 'AccountInactive'
              ? 'Your account has been deactivated. Please contact your administrator.'
              : error === 'NotInKeka'
              ? "We couldn't find you as an active employee in Keka. If you joined recently, ask HR to finish your Keka profile, then try again."
              : error === 'KekaUnavailable'
              ? "We couldn't reach Keka to set up your account. Please try again in a few minutes."
              : error === 'NotRegistered'
              ? "You haven't been added to One-on-One yet. Please ask your administrator to add you."
              : error === 'AccessDenied'
              ? 'Access denied. Please use your company email.'
              : error === 'OAuthAccountNotLinked'
              ? 'This email is already linked to another account.'
              : error === 'OAuthCallback' || error === 'Callback'
              ? 'Google sign-in could not complete. Ensure the server NEXTAUTH_URL matches this site and the Google Cloud Console redirect URI is exactly: [your-site]/api/auth/callback/google. Clear cookies and try again.'
              : error === 'OAuthSignin'
              ? 'Could not start Google sign-in. Check that GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are set on the server.'
              : error === 'Configuration'
              ? 'Server auth is misconfigured. Administrator: set NEXTAUTH_URL, NEXTAUTH_SECRET, GOOGLE_CLIENT_ID, and GOOGLE_CLIENT_SECRET in .env on the server.'
              : error === 'Verification'
              ? 'Sign-in link expired or already used. Please try again.'
              : `Sign-in failed (${error}). Please try again or contact your administrator.`}
          </p>
        </div>
      )}

      <button
        type="button"
        onClick={() => {
          setRedirecting(true)
          signIn('google', { callbackUrl })
        }}
        disabled={redirecting}
        className="w-full h-[52px] rounded-[14px] border border-[#E2E2E6] bg-white text-dark-gray text-base font-semibold flex items-center justify-center gap-3 transition-all duration-200 hover:-translate-y-px hover:shadow-[0_8px_24px_rgba(0,0,0,0.25)] disabled:opacity-70 disabled:hover:translate-y-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange"
      >
        <svg aria-hidden="true" className="w-5 h-5" viewBox="0 0 24 24">
          <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
          <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
          <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
          <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
        </svg>
        {redirecting ? 'Redirecting to Google…' : 'Continue with Google'}
      </button>

      <p className="text-[13px] leading-relaxed text-medium-gray">
        Use your company Google account. First time here? Your profile is set up from Keka automatically.
      </p>
    </div>
  )
}

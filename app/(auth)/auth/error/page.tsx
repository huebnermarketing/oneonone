'use client'

import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { Suspense } from 'react'
import { authErrorMessage } from '@/lib/auth-errors'
import { AppIcon } from '@/components/brand/logo'

function AuthErrorContent() {
  const searchParams = useSearchParams()
  const message = authErrorMessage(searchParams.get('error') || 'Default')?.text

  return (
    <div className="flex min-h-screen items-center justify-center bg-white dark:bg-charcoal px-4">
      <div className="w-full max-w-md space-y-8 text-center">
        <div>
          <AppIcon size="lg" className="mb-6" />
          <h1 className="text-3xl font-semibold text-dark-gray dark:text-white mb-2">
            Couldn&apos;t sign you in
          </h1>
          <p className="text-medium-gray mb-6">
            {message}
          </p>
          <Link
            href="/auth/signin"
            className="inline-block rounded-xl bg-orange text-white px-6 py-3 font-medium hover:bg-orange-hover transition-colors duration-200"
          >
            Try Again
          </Link>
        </div>
      </div>
    </div>
  )
}

export default function AuthErrorPage() {
  return (
    <Suspense fallback={
      <div className="flex min-h-screen items-center justify-center bg-white dark:bg-charcoal">
        <p className="text-medium-gray">Loading...</p>
      </div>
    }>
      <AuthErrorContent />
    </Suspense>
  )
}

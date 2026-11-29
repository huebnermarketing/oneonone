/**
 * What the sign-in and auth error pages say for each NextAuth / sign-in-gate error code. Client-safe.
 * These pages are public: say what the person can do next, never env var names or server setup —
 * the technical cause is in the server log (NextAuth logs OAUTH_CALLBACK_HANDLER_ERROR etc.).
 */

export interface AuthErrorMessage {
  text: string
  /** 'info' = nothing broke (e.g. the person cancelled at Google); 'error' = sign-in was refused or failed */
  tone: 'info' | 'error'
}

const MESSAGES: Record<string, AuthErrorMessage> = {
  // Google returns here when the person presses Cancel on the consent screen (access_denied), and
  // also when the hand-back fails; NextAuth reports both the same way, so the text fits both.
  OAuthCallback: { tone: 'info', text: "Google sign-in didn't finish. If you cancelled, that's fine — press Continue with Google when you're ready." },
  Callback: { tone: 'info', text: "Google sign-in didn't finish. Press Continue with Google to try again." },
  OAuthSignin: { tone: 'error', text: "We couldn't open Google sign-in. Please try again in a moment." },
  Configuration: { tone: 'error', text: "Sign-in isn't available right now. Please try again later, or let your administrator know." },
  AccessDenied: { tone: 'error', text: 'Please sign in with your company Google account.' },
  OAuthAccountNotLinked: { tone: 'error', text: 'This email is already linked to another sign-in. Please contact your administrator.' },
  Verification: { tone: 'error', text: 'That sign-in link has expired or was already used. Please try again.' },
  AccountInactive: { tone: 'error', text: 'Your account has been deactivated. Please contact your administrator.' },
  NotInKeka: { tone: 'error', text: "We couldn't find you as an active employee in Keka. If you joined recently, ask HR to finish your Keka profile, then try again." },
  KekaUnavailable: { tone: 'error', text: "We couldn't reach Keka to set up your account. Please try again in a few minutes." },
  NotRegistered: { tone: 'error', text: "You haven't been added to One-on-One yet. Please ask your administrator to add you." },
}

const FALLBACK: AuthErrorMessage = {
  tone: 'error',
  text: "Sign-in didn't work. Please try again, and contact your administrator if it keeps happening.",
}

/** Message for an `?error=` code; unknown codes get a generic message (the code itself is never shown). */
export function authErrorMessage(code: string | null | undefined): AuthErrorMessage | null {
  if (!code) return null
  return Object.prototype.hasOwnProperty.call(MESSAGES, code) ? MESSAGES[code] : FALLBACK
}

import { lazy, Suspense, useEffect, useState } from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import type { Session } from '@supabase/supabase-js'
import { useQueryClient } from '@tanstack/react-query'
import { HouseholdProvider } from './components/HouseholdProvider'
import { LoadingScreen } from './components/LoadingScreen'
import { OnboardingScreen } from './components/OnboardingScreen'
import { PlanningModeBanner } from './components/PlanningModeBanner'
import { PlanningModeProvider, usePlanningMode } from './components/PlanningModeProvider'
import { SharedFilesRedirect } from './components/SharedFilesRedirect'
import { SignInScreen } from './components/SignInScreen'
import { navSections, TabBar } from './components/TabBar'
import { useHousehold, type Household } from './hooks/useHousehold'
import { useViewPeriodFollowsPayCycle } from './hooks/usePayCycle'
import { signOut } from './lib/nativeAuthBridge'
import { isNativeShell } from './lib/nativeShell'
import { supabase } from './lib/supabase'
import { viewPeriod } from './lib/viewPeriod'
import './App.css'

// Each route section is loaded on demand so its screen and dependencies form
// their own chunk, keeping the initial download to the auth/onboarding shell.
const AllowanceSection = lazy(() =>
  import('./routes/AllowanceSection').then((m) => ({ default: m.AllowanceSection })),
)
const BreakdownDetailSection = lazy(() =>
  import('./routes/BreakdownDetailSection').then((m) => ({ default: m.BreakdownDetailSection })),
)
const BreakdownsSection = lazy(() =>
  import('./routes/BreakdownsSection').then((m) => ({ default: m.BreakdownsSection })),
)
const BudgetSection = lazy(() =>
  import('./routes/BudgetSection').then((m) => ({ default: m.BudgetSection })),
)
const ChangelogSection = lazy(() =>
  import('./routes/ChangelogSection').then((m) => ({ default: m.ChangelogSection })),
)
const ConnectionsSection = lazy(() =>
  import('./routes/ConnectionsSection').then((m) => ({ default: m.ConnectionsSection })),
)
const DeductionsSection = lazy(() =>
  import('./routes/DeductionsSection').then((m) => ({ default: m.DeductionsSection })),
)
const EofySection = lazy(() =>
  import('./routes/EofySection').then((m) => ({ default: m.EofySection })),
)
// Never imports `supabase.auth` — the public share view carries no session at
// all, only its own bearer token, resolved by `useEofyShareData`.
const EofyShareSection = lazy(() =>
  import('./routes/EofyShareSection').then((m) => ({ default: m.EofyShareSection })),
)
const EquitySection = lazy(() =>
  import('./routes/EquitySection').then((m) => ({ default: m.EquitySection })),
)
const InvestmentsSection = lazy(() =>
  import('./routes/InvestmentsSection').then((m) => ({ default: m.InvestmentsSection })),
)
const GiftsSection = lazy(() =>
  import('./routes/GiftsSection').then((m) => ({ default: m.GiftsSection })),
)
const GoalsSection = lazy(() =>
  import('./routes/GoalsSection').then((m) => ({ default: m.GoalsSection })),
)
const HelpDebtSection = lazy(() =>
  import('./routes/HelpDebtSection').then((m) => ({ default: m.HelpDebtSection })),
)
const HouseholdSection = lazy(() =>
  import('./routes/HouseholdSection').then((m) => ({ default: m.HouseholdSection })),
)
const InflowsSection = lazy(() =>
  import('./routes/InflowsSection').then((m) => ({ default: m.InflowsSection })),
)
const MembersSection = lazy(() =>
  import('./routes/MembersSection').then((m) => ({ default: m.MembersSection })),
)
const AccountsSection = lazy(() =>
  import('./routes/AccountsSection').then((m) => ({ default: m.AccountsSection })),
)
const NetWorthSection = lazy(() =>
  import('./routes/NetWorthSection').then((m) => ({ default: m.NetWorthSection })),
)
const NotificationsSection = lazy(() =>
  import('./routes/NotificationsSection').then((m) => ({ default: m.NotificationsSection })),
)
const OAuthConsentSection = lazy(() =>
  import('./routes/OAuthConsentSection').then((m) => ({ default: m.OAuthConsentSection })),
)
const PayslipsSection = lazy(() =>
  import('./routes/PayslipsSection').then((m) => ({ default: m.PayslipsSection })),
)
const PlanningSection = lazy(() =>
  import('./routes/PlanningSection').then((m) => ({ default: m.PlanningSection })),
)
const PlanningModeSection = lazy(() =>
  import('./routes/PlanningModeSection').then((m) => ({ default: m.PlanningModeSection })),
)
const PrivacySection = lazy(() =>
  import('./routes/PrivacySection').then((m) => ({ default: m.PrivacySection })),
)
const SplitsSection = lazy(() =>
  import('./routes/SplitsSection').then((m) => ({ default: m.SplitsSection })),
)
const RuleOrderSection = lazy(() =>
  import('./routes/RuleOrderSection').then((m) => ({ default: m.RuleOrderSection })),
)
const SpendingSection = lazy(() =>
  import('./routes/SpendingSection').then((m) => ({ default: m.SpendingSection })),
)
const SummarySection = lazy(() =>
  import('./routes/SummarySection').then((m) => ({ default: m.SummarySection })),
)
const SuperSection = lazy(() =>
  import('./routes/SuperSection').then((m) => ({ default: m.SuperSection })),
)
const PayeesSection = lazy(() =>
  import('./routes/PayeesSection').then((m) => ({ default: m.PayeesSection })),
)
const TransactionReviewSection = lazy(() =>
  import('./routes/TransactionReviewSection').then((m) => ({
    default: m.TransactionReviewSection,
  })),
)
const TransactionsSection = lazy(() =>
  import('./routes/TransactionsSection').then((m) => ({ default: m.TransactionsSection })),
)
const TaxSection = lazy(() =>
  import('./routes/TaxSection').then((m) => ({ default: m.TaxSection })),
)
const WishlistSection = lazy(() =>
  import('./routes/WishlistSection').then((m) => ({ default: m.WishlistSection })),
)

const OpenfeedReturnSection = lazy(() =>
  import('./routes/OpenfeedReturnSection').then((m) => ({ default: m.OpenfeedReturnSection })),
)

/**
 * The public `/share/eofy/:token`, `/privacy` and `/openfeed/return` routes are
 * matched before the session gate below, so a tax agent opening a shared link,
 * anyone reading the privacy policy, or a native app's sign-in sheet returning from
 * openfeed never touches `supabase.auth.getSession()` or waits on it — every
 * other path falls through to {@link AuthGate}.
 */
export default function App() {
  return (
    <Routes>
      <Route
        path="/share/eofy/:token"
        element={
          <Suspense fallback={<LoadingScreen />}>
            <EofyShareSection />
          </Suspense>
        }
      />
      <Route
        path="/privacy"
        element={
          <Suspense fallback={<LoadingScreen />}>
            <PrivacySection />
          </Suspense>
        }
      />
      <Route
        path="/openfeed/return"
        element={
          <Suspense fallback={<LoadingScreen />}>
            <OpenfeedReturnSection />
          </Suspense>
        }
      />
      <Route path="*" element={<AuthGate />} />
    </Routes>
  )
}

/** The signed-in session gate: sign-in, onboarding, or the authenticated app. */
function AuthGate() {
  const queryClient = useQueryClient()
  const [session, setSession] = useState<Session | null>(null)
  const [loading, setLoading] = useState(true)
  const { pathname } = useLocation()
  const consenting = pathname === '/oauth/consent'

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session)
      setLoading(false)
    })
    const { data } = supabase.auth.onAuthStateChange((_event, next) => {
      setSession(next)
      if (!next) viewPeriod.reset()
      // Everything scoped to the signed-in user follows the session, so another
      // user signing in on this page never reads as the one before.
      queryClient.setQueryData(['auth', 'user'], next?.user?.id ?? null)
    })
    return () => data.subscription.unsubscribe()
  }, [queryClient])

  if (loading) {
    return <LoadingScreen />
  }

  if (!session) {
    // In the native iOS shell the native app owns sign-in and injects the
    // session asynchronously; wait on it rather than ever showing the web
    // sign-in screen. A browser falls straight through to it, unchanged.
    if (isNativeShell()) {
      return <LoadingScreen />
    }

    return (
      <SignInScreen
        onSignIn={() => {
          void supabase.auth.signInWithOAuth({
            provider: 'google',
            options: { redirectTo: consenting ? window.location.href : window.location.origin },
          })
        }}
      />
    )
  }

  if (consenting) {
    return (
      <Suspense fallback={<LoadingScreen />}>
        <OAuthConsentSection />
      </Suspense>
    )
  }

  return <AuthedApp session={session} />
}

function AuthedApp({ session }: { session: Session }) {
  const {
    households,
    loading,
    createHousehold,
    joinHousehold,
    createInviteCode,
    revokeInviteCode,
    leaveHousehold,
    renameHousehold,
  } = useHousehold()

  if (loading) {
    return <LoadingScreen />
  }

  const household = households?.[0]

  if (!household) {
    return (
      <OnboardingScreen onCreate={createHousehold} onJoin={joinHousehold} onSignOut={signOut} />
    )
  }

  return (
    <HouseholdApp
      household={household}
      session={session}
      onCreateInviteCode={createInviteCode}
      onRevokeInviteCode={revokeInviteCode}
      onLeaveHousehold={leaveHousehold}
      onRenameHousehold={renameHousehold}
    />
  )
}

function HouseholdApp({
  household,
  session,
  onCreateInviteCode,
  onRevokeInviteCode,
  onLeaveHousehold,
  onRenameHousehold,
}: {
  household: Household
  session: Session
  onCreateInviteCode: () => Promise<void>
  onRevokeInviteCode: () => Promise<void>
  onLeaveHousehold: () => Promise<void>
  onRenameHousehold: (id: string, name: string) => Promise<void>
}) {
  return (
    <HouseholdProvider householdId={household.id} timeZone={household.timezone}>
      <PlanningModeProvider>
        <HouseholdShell
          household={household}
          session={session}
          onCreateInviteCode={onCreateInviteCode}
          onRevokeInviteCode={onRevokeInviteCode}
          onLeaveHousehold={onLeaveHousehold}
          onRenameHousehold={onRenameHousehold}
        />
      </PlanningModeProvider>
    </HouseholdProvider>
  )
}

function HouseholdShell({
  household,
  session,
  onCreateInviteCode,
  onRevokeInviteCode,
  onLeaveHousehold,
  onRenameHousehold,
}: {
  household: Household
  session: Session
  onCreateInviteCode: () => Promise<void>
  onRevokeInviteCode: () => Promise<void>
  onLeaveHousehold: () => Promise<void>
  onRenameHousehold: (id: string, name: string) => Promise<void>
}) {
  const { active: planningActive } = usePlanningMode()
  const native = isNativeShell()
  useViewPeriodFollowsPayCycle()
  return (
    <div className={native ? 'app-shell app-shell--native' : 'app-shell'}>
      <main className="page">
        <SharedFilesRedirect />
        <PlanningModeBanner />
        <Suspense fallback={<LoadingScreen />}>
          <Routes>
            <Route path="/summary" element={<SummarySection />} />
            <Route path="/planning" element={<PlanningSection />} />
            <Route path="/net-worth" element={<NetWorthSection />} />
            <Route path="/accounts" element={<AccountsSection />} />
            <Route path="/inflows" element={<InflowsSection />} />
            <Route path="/budget" element={<BudgetSection />} />
            <Route path="/budget/rules/order" element={<RuleOrderSection />} />
            <Route path="/allowance" element={<AllowanceSection />} />
            <Route path="/splits" element={<SplitsSection />} />
            <Route path="/goals" element={<GoalsSection />} />
            <Route path="/wishlist" element={<WishlistSection />} />
            <Route path="/tax" element={<TaxSection />} />
            <Route path="/payslips" element={<PayslipsSection />} />
            <Route path="/deductions" element={<DeductionsSection />} />
            <Route path="/super" element={<SuperSection />} />
            <Route path="/help-debt" element={<HelpDebtSection />} />
            <Route path="/eofy" element={<EofySection />} />
            <Route path="/equity" element={<EquitySection />} />
            <Route path="/investments" element={<InvestmentsSection />} />
            <Route path="/gifts" element={<GiftsSection />} />
            <Route path="/spending" element={<SpendingSection />} />
            <Route path="/transactions" element={<TransactionsSection />} />
            <Route path="/transactions/review" element={<TransactionReviewSection />} />
            <Route path="/transactions/payees" element={<PayeesSection />} />
            <Route path="/breakdowns" element={<BreakdownsSection />} />
            <Route path="/breakdowns/:id" element={<BreakdownDetailSection />} />
            <Route path="/whats-new" element={<ChangelogSection />} />
            <Route
              path="/settings/account"
              element={
                <HouseholdSection
                  household={household}
                  session={session}
                  onCreateInviteCode={onCreateInviteCode}
                  onRevokeInviteCode={onRevokeInviteCode}
                  onLeaveHousehold={onLeaveHousehold}
                  onRenameHousehold={onRenameHousehold}
                />
              }
            />
            <Route path="/settings/members" element={<MembersSection />} />
            <Route path="/settings/partner" element={<Navigate to="/settings/account" replace />} />
            <Route
              path="/settings/connections"
              element={<ConnectionsSection session={session} />}
            />
            <Route
              path="/settings/notifications"
              element={<NotificationsSection session={session} />}
            />
            <Route path="/settings/planning-mode" element={<PlanningModeSection />} />
            <Route path="/household" element={<Navigate to="/settings/account" replace />} />
            <Route path="/" element={<Navigate to="/summary" replace />} />
            <Route path="*" element={<Navigate to="/summary" replace />} />
          </Routes>
        </Suspense>
      </main>
      {!native && <TabBar sections={navSections(planningActive)} />}
    </div>
  )
}

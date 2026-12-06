import { ArrowRight, Menu, RefreshCw, UtensilsCrossed, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../lib/api';
import { formatMoney } from '../lib/exporters';
import type { SubscriptionPlan } from '../types/saas';

interface LandingPageProps {
  onNavigate: (path: string) => void;
  onSelectPlanForRegister: (planId: string) => void;
}

const FEATURES = [
  {
    num: '01',
    title: 'Direct Table Ordering',
    desc: 'Guests browse your menu and place orders straight from their table — no app required.',
  },
  {
    num: '02',
    title: 'Live Kitchen Display',
    desc: 'Tickets appear immediately in the kitchen with New, Preparing, Ready, and Served states.',
  },
  {
    num: '03',
    title: 'POS & GST Billing',
    desc: 'Server-calculated GST invoices, discounts, cash/UPI/card split payments, and printable bills.',
  },
  {
    num: '04',
    title: 'Instant Menu Control',
    desc: 'Update dishes, prices, sizes, or sold-out items anytime from phone, tablet, or desktop.',
  },
  {
    num: '05',
    title: 'Staff Role Access',
    desc: 'Dedicated logins and server-enforced permissions for managers, cashiers, waiters, and kitchen.',
  },
  {
    num: '06',
    title: 'Daily Reports & Table Expansion',
    desc: 'Export verified PDF and Excel reports and request additional tables directly via SMS or Email.',
  },
];

export function LandingPage({ onNavigate, onSelectPlanForRegister }: LandingPageProps) {
  const [plans, setPlans] = useState<SubscriptionPlan[]>([]);
  const [plansLoading, setPlansLoading] = useState(true);
  const [plansError, setPlansError] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [heroImgFailed, setHeroImgFailed] = useState(false);

  const loadPlans = useCallback(async () => {
    setPlansLoading(true);
    setPlansError(false);
    try {
      const data = await apiFetch<{ plans: SubscriptionPlan[] }>('/api/plans', { auth: false });
      setPlans(data.plans || []);
    } catch {
      setPlansError(true);
    } finally {
      setPlansLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPlans();
  }, [loadPlans]);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileMenuOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [mobileMenuOpen]);

  return (
    <div className="min-h-screen bg-[#F8F7F5] text-stone-900 flex flex-col">
      {/* 3-Zone Top Bar (56px) */}
      <header className="sticky top-0 z-40 bg-white/95 backdrop-blur border-b border-[#E5E2DC]">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-8">
          <button
            type="button"
            onClick={() => onNavigate('/')}
            className="text-base font-display font-bold tracking-tight text-stone-900 whitespace-nowrap shrink-0 cursor-pointer"
          >
            Resturant - Hub
          </button>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-stone-600" aria-label="Primary">
            <a href="#features" className="hover:text-stone-900 hover:underline underline-offset-4 whitespace-nowrap shrink-0">
              Features
            </a>
            <a href="#pricing" className="hover:text-stone-900 hover:underline underline-offset-4 whitespace-nowrap shrink-0">
              Plans
            </a>
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('/auth')}
              className="h-9 px-4 text-xs font-semibold text-white bg-stone-900 hover:bg-stone-800 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
            >
              Log In
            </button>
            <button
              type="button"
              onClick={() => setMobileMenuOpen((prev) => !prev)}
              aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
              aria-expanded={mobileMenuOpen}
              className="md:hidden w-11 h-11 inline-flex items-center justify-center rounded-lg border border-[#E5E2DC] text-stone-700 hover:bg-stone-100 cursor-pointer"
            >
              {mobileMenuOpen ? (
                <X className="w-4 h-4" strokeWidth={1.75} />
              ) : (
                <Menu className="w-4 h-4" strokeWidth={1.75} />
              )}
            </button>
          </div>
        </div>

        {mobileMenuOpen && (
          <div className="md:hidden bg-white border-t border-[#E5E2DC] px-4 py-4 space-y-3 tp-fade-in">
            <div className="flex items-center gap-6 text-sm font-medium text-stone-700">
              <a
                href="#features"
                onClick={() => setMobileMenuOpen(false)}
                className="py-2 hover:text-stone-900"
              >
                Features
              </a>
              <a
                href="#pricing"
                onClick={() => setMobileMenuOpen(false)}
                className="py-2 hover:text-stone-900"
              >
                Plans
              </a>
            </div>
            <div className="pt-3 border-t border-[#E5E2DC] grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  onNavigate('/auth');
                }}
                className="h-11 px-4 text-xs font-semibold text-stone-900 bg-white border border-stone-300 hover:bg-stone-50 rounded-lg cursor-pointer"
              >
                Log In
              </button>
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  onNavigate('/auth?mode=register');
                }}
                className="h-11 px-4 text-xs font-semibold text-white bg-[#15803D] hover:bg-[#166534] rounded-lg cursor-pointer"
              >
                Sign Up
              </button>
            </div>
          </div>
        )}
      </header>

      <main className="flex-1">
        {/* Tight Hero — Single Primary Action */}
        <section className="max-w-6xl mx-auto px-4 sm:px-6 py-8 sm:py-12">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-stretch">
            <div className="lg:col-span-6 flex flex-col justify-center min-w-0">
              <p className="text-xs sm:text-sm font-semibold text-[#15803D]">Restaurant Operations</p>
              <h1 className="mt-2 text-2xl sm:text-4xl font-display font-bold tracking-tight text-stone-900 leading-[1.15] [text-wrap:balance] break-words">
                One simple workspace for tables, kitchen, and GST billing.
              </h1>
              <p className="mt-3 text-sm sm:text-base text-stone-600 leading-relaxed max-w-lg break-words">
                Manage dining tables, live kitchen tickets, staff logins, and GST receipts from any phone,
                tablet, or desktop.
              </p>

              <div className="mt-6 flex flex-wrap items-center gap-3 sm:gap-4">
                <button
                  type="button"
                  onClick={() => onNavigate('/auth?mode=register')}
                  className="w-full sm:w-auto h-11 px-5 text-sm font-semibold text-white bg-[#15803D] hover:bg-[#166534] rounded-lg inline-flex items-center justify-center gap-2 cursor-pointer"
                >
                  Sign Up Restaurant
                  <ArrowRight className="w-4 h-4 shrink-0" strokeWidth={1.75} />
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('/auth')}
                  className="min-h-10 py-1.5 px-2 text-sm font-medium text-stone-600 hover:text-stone-900 underline underline-offset-4 text-left cursor-pointer"
                >
                  Already registered? Log In
                </button>
              </div>
            </div>

            <div className="lg:col-span-6">
              <div className="relative h-56 sm:h-64 lg:h-full lg:min-h-[260px] rounded-xl overflow-hidden border border-[#E5E2DC] bg-stone-900">
                {!heroImgFailed ? (
                  <>
                    <img
                      src="/src/assets/images/hero_restaurant_ops_1796440849355.jpg"
                      alt="Modern restaurant dining floor ready for table service"
                      referrerPolicy="no-referrer"
                      onError={() => setHeroImgFailed(true)}
                      className="w-full h-full object-cover"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-stone-950/50 via-transparent to-transparent" />
                  </>
                ) : (
                  <div className="w-full h-full flex flex-col items-center justify-center gap-2 text-stone-400 p-6">
                    <UtensilsCrossed className="w-8 h-8" strokeWidth={1.5} />
                    <span className="text-xs font-medium text-stone-300">Resturant - Hub Dining Floor</span>
                  </div>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* Compact Editorial Feature List */}
        <section id="features" className="border-t border-[#E5E2DC] bg-white">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8 sm:py-10">
            <div className="flex flex-wrap items-baseline justify-between gap-2 pb-4 border-b border-[#E5E2DC]">
              <h2 className="text-xl sm:text-2xl font-display font-bold text-stone-900 tracking-tight">Features</h2>
              <p className="text-xs sm:text-sm text-stone-500">Works on mobile, tablet, and desktop</p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 md:gap-x-10 divide-y divide-[#E5E2DC]/70">
              {FEATURES.map((feat) => (
                <div key={feat.num} className="py-4 flex items-start gap-3 min-w-0">
                  <span className="text-xs font-mono font-semibold tabular-nums text-[#15803D] pt-1 shrink-0">
                    {feat.num}.
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm sm:text-base font-display font-semibold text-stone-900 leading-snug break-words">
                      {feat.title}
                    </p>
                    <p className="mt-1 text-sm text-stone-600 leading-relaxed break-words">{feat.desc}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Compact Single-Strip Plans */}
        <section id="pricing" className="border-t border-[#E5E2DC] bg-[#F8F7F5]">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8 sm:py-10">
            <div className="flex flex-wrap items-baseline justify-between gap-2 mb-4">
              <h2 className="text-xl sm:text-2xl font-display font-bold text-stone-900 tracking-tight">Plans</h2>
              <p className="text-xs sm:text-sm text-stone-500">Upgrade anytime as your tables grow</p>
            </div>

            {plansLoading ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                {[1, 2, 3, 4].map((n) => (
                  <div key={n} className="h-40 bg-white border border-[#E5E2DC] rounded-xl p-4 animate-pulse" />
                ))}
              </div>
            ) : plansError ? (
              <div className="bg-white border border-[#E5E2DC] rounded-xl p-6 flex flex-wrap items-center justify-between gap-4">
                <p className="text-sm text-stone-600">Unable to load subscription plans right now.</p>
                <button
                  type="button"
                  onClick={() => void loadPlans()}
                  className="h-10 px-4 text-xs font-semibold text-stone-900 bg-white border border-stone-300 hover:bg-stone-50 rounded-lg inline-flex items-center gap-2 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" strokeWidth={1.75} />
                  Retry
                </button>
              </div>
            ) : plans.length === 0 ? (
              <div className="bg-white border border-[#E5E2DC] rounded-xl p-6 text-sm text-stone-600">
                Contact support or sign up to start your restaurant workspace.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 bg-white border border-[#E5E2DC] rounded-xl divide-y sm:divide-y-0 sm:divide-x divide-[#E5E2DC] overflow-hidden">
                {plans.map((plan, idx) => (
                  <div key={plan.id} className="p-5 flex flex-col justify-between gap-4 min-w-0">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <h3 className="text-base font-display font-bold text-stone-900 break-words">{plan.name}</h3>
                        <span className="text-xs text-stone-500 capitalize shrink-0">
                          {plan.billingCycle.replace('_', '-')}
                        </span>
                      </div>
                      <p className="mt-2 text-xl sm:text-2xl font-display font-bold font-mono tabular-nums text-stone-900 break-words">
                        {formatMoney(plan.price, plan.currency)}
                        <span className="text-xs font-sans font-normal text-stone-500">
                          {' '}
                          / {plan.durationDays}d
                        </span>
                      </p>
                      <p className="mt-2 text-xs font-mono tabular-nums text-stone-600 leading-relaxed break-words">
                        {plan.maxTables} tables · {plan.maxStaff} staff · {plan.maxMenuItems} items
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={() => onSelectPlanForRegister(plan.id)}
                      className={`w-full min-h-10 py-2 px-4 text-xs font-semibold rounded-lg text-center break-words cursor-pointer ${
                        idx === 1
                          ? 'bg-[#15803D] text-white hover:bg-[#166534]'
                          : 'bg-white border border-stone-300 text-stone-900 hover:bg-stone-50'
                      }`}
                    >
                      Choose {plan.name}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </main>

      {/* Quiet Single-Line Footer */}
      <footer className="border-t border-[#E5E2DC] bg-white">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-4 flex items-center justify-between gap-4 text-xs text-stone-500">
          <span>© {new Date().getFullYear()} Resturant - Hub</span>
          <button
            type="button"
            onClick={() => onNavigate('/auth')}
            className="py-1 font-medium hover:text-stone-900 cursor-pointer"
          >
            Log In
          </button>
        </div>
      </footer>
    </div>
  );
}

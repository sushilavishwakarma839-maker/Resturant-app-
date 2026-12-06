import { Building2, Check, Cloud, CreditCard, Headphones, Loader2, Save } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { apiFetch } from '../../lib/api';
import { formatMoney } from '../../lib/exporters';
import type { AuthSession, PaymentMethod, SubscriptionPlan, TaxSettings } from '../../types/saas';
import { useFirebase } from '../FirebaseProvider';

interface TenantSettingsSubscriptionProps {
  session: AuthSession;
  taxSettings: TaxSettings | null;
  onSessionRefresh: () => Promise<void>;
  onNotify: (msg: string) => void;
}

export function TenantSettingsSubscription({
  session,
  taxSettings,
  onSessionRefresh,
  onNotify,
}: TenantSettingsSubscriptionProps) {
  const rest = session.restaurant!;
  const { firebaseUser, signingIn, signInWithGoogle, signOutFirebase } = useFirebase();
  const [plans, setPlans] = useState<SubscriptionPlan[]>([]);
  const [loadingPlans, setLoadingPlans] = useState(true);

  // Restaurant & Tax Form State
  const [name, setName] = useState(rest.name);
  const [restaurantType, setRestaurantType] = useState(rest.restaurantType);
  const [address, setAddress] = useState(rest.address);
  const [mobile, setMobile] = useState(rest.mobile);
  const [description, setDescription] = useState(rest.description);
  const [openingHours, setOpeningHours] = useState(rest.openingHours);
  const [gstin, setGstin] = useState(rest.gstin);
  const [currency, setCurrency] = useState(rest.currency);
  const [selfOrdering, setSelfOrdering] = useState(rest.selfOrderingEnabled);

  const [cgst, setCgst] = useState(String(taxSettings?.cgstPercent ?? 2.5));
  const [sgst, setSgst] = useState(String(taxSettings?.sgstPercent ?? 2.5));
  const [serviceCharge, setServiceCharge] = useState(String(taxSettings?.serviceChargePercent ?? 5));
  const [enableRoundOff, setEnableRoundOff] = useState(taxSettings?.enableRoundOff ?? true);
  const [invoicePrefix, setInvoicePrefix] = useState(taxSettings?.invoicePrefix ?? 'INV');
  const [invoiceFooter, setInvoiceFooter] = useState(taxSettings?.invoiceFooter ?? '');
  const [printerWidth, setPrinterWidth] = useState<'58mm' | '80mm' | 'A4'>(
    taxSettings?.printerPaperWidth || '80mm',
  );
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethod[]>(
    taxSettings?.enabledPaymentMethods || ['cash', 'upi', 'card', 'online'],
  );

  // Branch creation
  const [branchName, setBranchName] = useState('');
  const [branchAddress, setBranchAddress] = useState('');
  const [branchMobile, setBranchMobile] = useState('');

  // Support ticket
  const [ticketSubject, setTicketSubject] = useState('');
  const [ticketMessage, setTicketMessage] = useState('');
  const [ticketPriority, setTicketPriority] = useState<'low' | 'medium' | 'high'>('medium');

  // Mutation busy guards
  const [savingProfile, setSavingProfile] = useState(false);
  const [renewingPlanId, setRenewingPlanId] = useState<string | null>(null);
  const [creatingBranch, setCreatingBranch] = useState(false);
  const [submittingTicket, setSubmittingTicket] = useState(false);

  // Keep form synced when owner switches active restaurant branch or refreshes profile
  useEffect(() => {
    setName(rest.name);
    setRestaurantType(rest.restaurantType);
    setAddress(rest.address);
    setMobile(rest.mobile);
    setDescription(rest.description);
    setOpeningHours(rest.openingHours);
    setGstin(rest.gstin);
    setCurrency(rest.currency);
    setSelfOrdering(rest.selfOrderingEnabled);
  }, [
    rest.id,
    rest.name,
    rest.restaurantType,
    rest.address,
    rest.mobile,
    rest.description,
    rest.openingHours,
    rest.gstin,
    rest.currency,
    rest.selfOrderingEnabled,
  ]);

  useEffect(() => {
    if (!taxSettings) return;
    setCgst(String(taxSettings.cgstPercent));
    setSgst(String(taxSettings.sgstPercent));
    setServiceCharge(String(taxSettings.serviceChargePercent));
    setEnableRoundOff(taxSettings.enableRoundOff);
    setInvoicePrefix(taxSettings.invoicePrefix);
    setInvoiceFooter(taxSettings.invoiceFooter);
    setPrinterWidth(taxSettings.printerPaperWidth);
    setPaymentMethods(taxSettings.enabledPaymentMethods);
  }, [taxSettings]);

  useEffect(() => {
    apiFetch<{ plans: SubscriptionPlan[] }>('/api/plans', { auth: false })
      .then((d) => setPlans(d.plans))
      .catch(() => {})
      .finally(() => setLoadingPlans(false));
  }, []);

  const handleSaveProfile = async (e: FormEvent) => {
    e.preventDefault();
    if (paymentMethods.length === 0) {
      onNotify('Keep at least one payment method enabled.');
      return;
    }
    setSavingProfile(true);
    try {
      await apiFetch('/api/tenant/profile', {
        method: 'PATCH',
        body: {
          name: name.trim(),
          restaurantType: restaurantType.trim(),
          address: address.trim(),
          mobile: mobile.trim(),
          description: description.trim(),
          openingHours: openingHours.trim(),
          gstin: gstin.trim(),
          currency,
          selfOrderingEnabled: selfOrdering,
          taxSettings: {
            cgstPercent: Number(cgst),
            sgstPercent: Number(sgst),
            serviceChargePercent: Number(serviceCharge),
            enableRoundOff,
            invoicePrefix: invoicePrefix.trim(),
            invoiceFooter: invoiceFooter.trim(),
            printerPaperWidth: printerWidth,
            enabledPaymentMethods: paymentMethods,
          },
        },
      });
      onNotify('Restaurant profile and tax settings saved.');
      await onSessionRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to save settings.');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleRenewPlan = async (planId: string) => {
    setRenewingPlanId(planId);
    try {
      await apiFetch('/api/tenant/subscription/renew', {
        method: 'POST',
        body: { planId, gateway: 'razorpay' },
      });
      onNotify('Subscription payment verified. Plan is now active.');
      await onSessionRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Renewal failed.');
    } finally {
      setRenewingPlanId(null);
    }
  };

  const handleCreateBranch = async (e: FormEvent) => {
    e.preventDefault();
    setCreatingBranch(true);
    try {
      await apiFetch('/api/tenant/branches', {
        method: 'POST',
        body: {
          name: branchName.trim(),
          address: branchAddress.trim(),
          mobile: branchMobile.trim(),
        },
      });
      setBranchName('');
      setBranchAddress('');
      setBranchMobile('');
      onNotify('New restaurant branch created. Switch branches from the top header.');
      await onSessionRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to create branch.');
    } finally {
      setCreatingBranch(false);
    }
  };

  const handleSubmitSupport = async (e: FormEvent) => {
    e.preventDefault();
    setSubmittingTicket(true);
    try {
      await apiFetch('/api/tenant/support', {
        method: 'POST',
        body: {
          subject: ticketSubject.trim(),
          message: ticketMessage.trim(),
          priority: ticketPriority,
        },
      });
      setTicketSubject('');
      setTicketMessage('');
      onNotify('Support ticket sent to Resturant - Hub Admin.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to submit ticket.');
    } finally {
      setSubmittingTicket(false);
    }
  };

  const sub = session.subscription;

  return (
    <div className="space-y-6">
      {/* Permanent Cloud Account Backup */}
      <section className="bg-white border border-[#E5E2DC] rounded-xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 min-w-0">
        <div className="min-w-0">
          <p className="text-xs text-stone-500 inline-flex items-center gap-1.5">
            <Cloud className="w-3.5 h-3.5 text-[#15803D]" strokeWidth={1.75} />
            Permanent Cloud Backup (Firestore)
          </p>
          <h2 className="mt-1 text-base font-display font-bold text-stone-900 leading-snug">
            {firebaseUser?.emailVerified
              ? 'Restaurant account auto-backup is active'
              : 'Connect Google to permanently save this restaurant account'}
          </h2>
          <p className="mt-0.5 text-xs text-stone-600 leading-relaxed break-words">
            {firebaseUser?.emailVerified
              ? `Connected to ${firebaseUser.email}. Your restaurant details, tables, and menu automatically sync and restore across server restarts.`
              : 'Sign in with Google once so your restaurant account, tables, and menu never disappear when the server restarts.'}
          </p>
        </div>
        <div className="shrink-0 flex items-center gap-2">
          {firebaseUser?.emailVerified ? (
            <button
              type="button"
              onClick={() => void signOutFirebase()}
              className="h-9 px-3.5 text-xs font-semibold text-stone-700 bg-white border border-stone-300 hover:bg-stone-50 rounded-lg cursor-pointer"
            >
              Disconnect
            </button>
          ) : (
            <button
              type="button"
              disabled={signingIn}
              onClick={async () => {
                const u = await signInWithGoogle();
                if (u) {
                  onNotify(`Connected Google Cloud Backup (${u.email}). Syncing your restaurant now...`);
                }
              }}
              className="h-9 px-4 text-xs font-semibold text-white bg-[#15803D] hover:bg-[#166534] disabled:opacity-50 rounded-lg inline-flex items-center gap-2 cursor-pointer"
            >
              {signingIn && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Connect Google Backup
            </button>
          )}
        </div>
      </section>

      {/* Subscription Renewal & Status Panel */}
      <section className="bg-white border border-[#E5E2DC] rounded-xl p-4 sm:p-6 space-y-5 min-w-0">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-xs text-stone-500 inline-flex items-center gap-1.5">
              <CreditCard className="w-3.5 h-3.5 text-[#15803D]" strokeWidth={1.75} />
              Subscription &amp; Plan Limits
            </p>
            <h2 className="mt-1 text-lg sm:text-xl font-display font-bold text-stone-900 leading-snug break-words">
              {sub?.plan?.name || 'Active Plan'} ·{' '}
              <span className={sub?.isUsable ? 'text-[#15803D]' : 'text-red-700'}>
                {sub?.status?.toUpperCase()}
              </span>
            </h2>
            {sub && (
              <p className="text-xs sm:text-[13px] text-stone-600 mt-1 font-mono tabular-nums leading-relaxed break-words">
                Valid until {new Date(sub.endsAt).toLocaleDateString()} ({sub.daysRemaining} days
                remaining) · Max {sub.plan?.maxTables} tables · Max {sub.plan?.maxStaff} staff · Max{' '}
                {sub.plan?.maxMenuItems} dishes
              </p>
            )}
          </div>
        </div>

        {loadingPlans ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="h-48 bg-[#F8F7F5] border border-[#E5E2DC] rounded-xl animate-pulse" />
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {plans.map((p) => {
              const isCurrent = sub?.planId === p.id;
              const isBusy = renewingPlanId === p.id;
              return (
                <div
                  key={p.id}
                  className={`border rounded-xl p-4 flex flex-col justify-between ${
                    isCurrent
                      ? 'border-[#15803D] bg-green-50/40'
                      : 'border-[#E5E2DC] bg-[#F8F7F5]/60'
                  }`}
                >
                  <div className="min-w-0">
                    <p className="text-xs text-stone-500 capitalize font-mono tabular-nums">
                      {p.billingCycle.replace('_', '-')} · {p.durationDays}d
                    </p>
                    <h3 className="text-base font-display font-bold text-stone-900 mt-0.5 break-words">{p.name}</h3>
                    <p className="mt-2 text-xl font-mono font-bold tabular-nums text-stone-900 break-words">
                      {formatMoney(p.price, p.currency)}
                    </p>
                    <ul className="mt-3 space-y-1.5 text-xs text-stone-600">
                      <li className="flex items-center gap-1.5">
                        <Check className="w-3.5 h-3.5 text-[#15803D] shrink-0" strokeWidth={2} /> Up to{' '}
                        {p.maxTables} tables
                      </li>
                      <li className="flex items-center gap-1.5">
                        <Check className="w-3.5 h-3.5 text-[#15803D] shrink-0" strokeWidth={2} /> Up to{' '}
                        {p.maxStaff} staff
                      </li>
                      <li className="flex items-center gap-1.5">
                        <Check className="w-3.5 h-3.5 text-[#15803D] shrink-0" strokeWidth={2} /> Up to{' '}
                        {p.maxMenuItems} menu items
                      </li>
                    </ul>
                  </div>
                  <button
                    type="button"
                    disabled={Boolean(renewingPlanId)}
                    onClick={() => void handleRenewPlan(p.id)}
                    className={`mt-4 w-full h-9 text-xs font-semibold rounded-lg inline-flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer ${
                      isCurrent
                        ? 'text-white bg-[#15803D] hover:bg-[#166534]'
                        : 'text-white bg-stone-900 hover:bg-stone-800'
                    }`}
                  >
                    {isBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    {isCurrent ? 'Renew / Extend Plan' : 'Switch & Pay Now'}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Restaurant Profile & GST Billing Settings */}
      {session.profile.globalRole === 'owner' && (
        <form
          onSubmit={handleSaveProfile}
          className="bg-white border border-[#E5E2DC] rounded-xl p-4 sm:p-6 space-y-5 min-w-0"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-base font-display font-bold text-stone-900 leading-snug">
                Restaurant Profile, Self-Ordering &amp; Tax Settings
              </h2>
              <p className="text-xs sm:text-[13px] text-stone-500 mt-0.5 break-words">
                Editing active branch: <span className="font-semibold text-stone-700">{rest.name}</span>
              </p>
            </div>
            <button
              type="submit"
              disabled={savingProfile}
              className="h-9 px-4 text-xs font-semibold text-white bg-[#15803D] hover:bg-[#166534] rounded-lg inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              {savingProfile ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Save className="w-3.5 h-3.5" strokeWidth={1.75} />
              )}
              Save Changes
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div>
              <label htmlFor="prof-name" className="block text-xs font-medium text-stone-700 mb-1">
                Restaurant Name
              </label>
              <input
                id="prof-name"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full h-10 px-3 text-sm text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
              />
            </div>
            <div>
              <label htmlFor="prof-type" className="block text-xs font-medium text-stone-700 mb-1">
                Type
              </label>
              <input
                id="prof-type"
                value={restaurantType}
                onChange={(e) => setRestaurantType(e.target.value)}
                className="w-full h-10 px-3 text-sm text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
              />
            </div>
            <div>
              <label htmlFor="prof-mobile" className="block text-xs font-medium text-stone-700 mb-1">
                Contact Mobile
              </label>
              <input
                id="prof-mobile"
                value={mobile}
                onChange={(e) => setMobile(e.target.value)}
                className="w-full h-10 px-3 text-sm text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
              />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="prof-address" className="block text-xs font-medium text-stone-700 mb-1">
                Address
              </label>
              <input
                id="prof-address"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                className="w-full h-10 px-3 text-sm text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
              />
            </div>
            <div>
              <label htmlFor="prof-hours" className="block text-xs font-medium text-stone-700 mb-1">
                Opening Hours
              </label>
              <input
                id="prof-hours"
                value={openingHours}
                onChange={(e) => setOpeningHours(e.target.value)}
                className="w-full h-10 px-3 text-sm text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
              />
            </div>
            <div>
              <label htmlFor="prof-gstin" className="block text-xs font-medium text-stone-700 mb-1">
                GSTIN (optional)
              </label>
              <input
                id="prof-gstin"
                value={gstin}
                onChange={(e) => setGstin(e.target.value)}
                className="w-full h-10 px-3 text-sm font-mono uppercase text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
              />
            </div>
            <div>
              <label htmlFor="prof-currency" className="block text-xs font-medium text-stone-700 mb-1">
                Currency
              </label>
              <select
                id="prof-currency"
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
                className="w-full h-10 px-3 text-sm text-stone-900 border border-stone-300 rounded-lg bg-white"
              >
                <option value="INR">INR (₹)</option>
                <option value="USD">USD ($)</option>
                <option value="EUR">EUR (€)</option>
                <option value="GBP">GBP (£)</option>
                <option value="AED">AED</option>
              </select>
            </div>
            <div>
              <label htmlFor="prof-prefix" className="block text-xs font-medium text-stone-700 mb-1">
                Invoice Prefix
              </label>
              <input
                id="prof-prefix"
                value={invoicePrefix}
                onChange={(e) => setInvoicePrefix(e.target.value)}
                className="w-full h-10 px-3 text-sm font-mono uppercase text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
              />
            </div>
            <div>
              <label htmlFor="prof-cgst" className="block text-xs font-medium text-stone-700 mb-1">
                CGST (%)
              </label>
              <input
                id="prof-cgst"
                type="number"
                min={0}
                max={50}
                step="0.5"
                value={cgst}
                onChange={(e) => setCgst(e.target.value)}
                className="w-full h-10 px-3 text-sm font-mono tabular-nums text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
              />
            </div>
            <div>
              <label htmlFor="prof-sgst" className="block text-xs font-medium text-stone-700 mb-1">
                SGST (%)
              </label>
              <input
                id="prof-sgst"
                type="number"
                min={0}
                max={50}
                step="0.5"
                value={sgst}
                onChange={(e) => setSgst(e.target.value)}
                className="w-full h-10 px-3 text-sm font-mono tabular-nums text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
              />
            </div>
            <div>
              <label htmlFor="prof-service" className="block text-xs font-medium text-stone-700 mb-1">
                Service Charge (%)
              </label>
              <input
                id="prof-service"
                type="number"
                min={0}
                max={50}
                step="0.5"
                value={serviceCharge}
                onChange={(e) => setServiceCharge(e.target.value)}
                className="w-full h-10 px-3 text-sm font-mono tabular-nums text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="prof-bio" className="block text-xs font-medium text-stone-700 mb-1">
                Menu Bio / Description
              </label>
              <textarea
                id="prof-bio"
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full px-3 py-2 text-sm text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
              />
            </div>
            <div>
              <label htmlFor="prof-footer" className="block text-xs font-medium text-stone-700 mb-1">
                Invoice Footer &amp; Paper Width
              </label>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  id="prof-footer"
                  value={invoiceFooter}
                  onChange={(e) => setInvoiceFooter(e.target.value)}
                  className="flex-1 min-w-0 h-10 px-3 text-sm text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
                />
                <select
                  aria-label="Printer paper width"
                  value={printerWidth}
                  onChange={(e) => setPrinterWidth(e.target.value as '58mm' | '80mm' | 'A4')}
                  className="h-10 px-2.5 text-sm text-stone-900 border border-stone-300 rounded-lg bg-white shrink-0"
                >
                  <option value="58mm">58mm</option>
                  <option value="80mm">80mm</option>
                  <option value="A4">A4</option>
                </select>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-6 pt-2 border-t border-[#E5E2DC] text-xs text-stone-700">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={selfOrdering}
                onChange={(e) => setSelfOrdering(e.target.checked)}
                className="w-4 h-4 rounded border-stone-300 accent-[#15803D]"
              />
              Enable customer self-ordering on NFC menus (when off, guests browse menu &amp; tap Call Waiter)
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={enableRoundOff}
                onChange={(e) => setEnableRoundOff(e.target.checked)}
                className="w-4 h-4 rounded border-stone-300 accent-[#15803D]"
              />
              Auto round-off invoice grand total
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-4 text-xs text-stone-700">
            <span className="font-semibold text-stone-900">Enabled Payment Methods:</span>
            {(['cash', 'upi', 'card', 'online', 'other'] as PaymentMethod[]).map((m) => (
              <label key={m} className="flex items-center gap-1.5 uppercase cursor-pointer">
                <input
                  type="checkbox"
                  checked={paymentMethods.includes(m)}
                  onChange={(e) =>
                    setPaymentMethods(
                      e.target.checked ? [...paymentMethods, m] : paymentMethods.filter((x) => x !== m),
                    )
                  }
                  className="w-4 h-4 rounded border-stone-300 accent-[#15803D]"
                />
                {m}
              </label>
            ))}
          </div>
        </form>
      )}

      {/* Multi-Branch Creator & Support Desk */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {session.profile.globalRole === 'owner' && (
          <form
            onSubmit={handleCreateBranch}
            className="bg-white border border-[#E5E2DC] rounded-xl p-5 sm:p-6 space-y-3.5"
          >
            <div>
              <h3 className="text-sm font-display font-bold text-stone-900 inline-flex items-center gap-2">
                <Building2 className="w-4 h-4 text-[#15803D]" strokeWidth={1.75} /> Add Restaurant Branch
              </h3>
              <p className="text-xs text-stone-500 mt-1">
                Create an isolated branch with its own NFC slug, tables, staff, and invoice sequence.
              </p>
            </div>
            <div>
              <label htmlFor="branch-name" className="block text-xs font-medium text-stone-700 mb-1">
                Branch Name
              </label>
              <input
                id="branch-name"
                required
                value={branchName}
                onChange={(e) => setBranchName(e.target.value)}
                className="w-full h-10 px-3 text-sm text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
              />
            </div>
            <div>
              <label htmlFor="branch-address" className="block text-xs font-medium text-stone-700 mb-1">
                Branch Address
              </label>
              <input
                id="branch-address"
                required
                value={branchAddress}
                onChange={(e) => setBranchAddress(e.target.value)}
                className="w-full h-10 px-3 text-sm text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
              />
            </div>
            <div>
              <label htmlFor="branch-mobile" className="block text-xs font-medium text-stone-700 mb-1">
                Branch Contact Mobile
              </label>
              <input
                id="branch-mobile"
                required
                value={branchMobile}
                onChange={(e) => setBranchMobile(e.target.value)}
                className="w-full h-10 px-3 text-sm text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
              />
            </div>
            <button
              type="submit"
              disabled={creatingBranch}
              className="h-9 px-4 text-xs font-semibold text-white bg-stone-900 hover:bg-stone-800 rounded-lg inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              {creatingBranch && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Provision New Branch
            </button>
          </form>
        )}

        <form
          onSubmit={handleSubmitSupport}
          className="bg-white border border-[#E5E2DC] rounded-xl p-5 sm:p-6 space-y-3.5"
        >
          <div>
            <h3 className="text-sm font-display font-bold text-stone-900 inline-flex items-center gap-2">
              <Headphones className="w-4 h-4 text-[#15803D]" strokeWidth={1.75} /> Contact Admin Support
            </h3>
            <p className="text-xs text-stone-500 mt-1">
              Submit a ticket for NFC tags, billing questions, or plan upgrades.
            </p>
          </div>
          <div>
            <label htmlFor="ticket-subject" className="block text-xs font-medium text-stone-700 mb-1">
              Subject
            </label>
            <input
              id="ticket-subject"
              required
              value={ticketSubject}
              onChange={(e) => setTicketSubject(e.target.value)}
              className="w-full h-10 px-3 text-sm text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
            />
          </div>
          <div>
            <label htmlFor="ticket-message" className="block text-xs font-medium text-stone-700 mb-1">
              Message
            </label>
            <textarea
              id="ticket-message"
              rows={3}
              required
              value={ticketMessage}
              onChange={(e) => setTicketMessage(e.target.value)}
              className="w-full px-3 py-2 text-sm text-stone-900 bg-white border border-stone-300 rounded-lg focus:border-[#15803D]"
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <select
              aria-label="Support ticket priority"
              value={ticketPriority}
              onChange={(e) => setTicketPriority(e.target.value as 'low' | 'medium' | 'high')}
              className="h-9 px-3 text-xs text-stone-900 border border-stone-300 rounded-lg bg-white"
            >
              <option value="low">Low Priority</option>
              <option value="medium">Medium Priority</option>
              <option value="high">High Priority</option>
            </select>
            <button
              type="submit"
              disabled={submittingTicket}
              className="h-9 px-4 text-xs font-semibold text-white bg-[#15803D] hover:bg-[#166534] rounded-lg inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              {submittingTicket && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Submit Support Ticket
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

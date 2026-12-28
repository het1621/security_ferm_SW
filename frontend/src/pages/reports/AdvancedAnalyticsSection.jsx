import { TrendingUp, IndianRupee, AlertTriangle, Clock, Users, Activity, Zap, Target, Shield, Receipt, Briefcase, PieChart as PieChartIcon } from 'lucide-react';
import { ResponsiveContainer, Tooltip as RechartsTooltip, Bar, XAxis, YAxis, CartesianGrid, ComposedChart, Area } from 'recharts';
import FlipCard from './FlipCard';

export default function AdvancedAnalyticsSection({
  plData,
  advancedData,
  showAdvanced,
  displayMargin,
  trendData,
  agingData,
  bizData,
  costPerGuardData,
  tdsData,
  tooltipStyle,
  handleMonthlyChartClick,
}) {
  if (!plData || !advancedData || !showAdvanced) return null;

  const labourRatio = plData.revenue > 0
    ? parseFloat((plData.payroll / plData.revenue * 100).toFixed(1)) : 0;
  const cashGapAmt = parseFloat(plData.total_billed) - parseFloat(plData.revenue);
  const cashGapPct = plData.total_billed > 0
    ? parseFloat((cashGapAmt / plData.total_billed * 100).toFixed(1)) : 0;
  const dso = advancedData.dso ?? null;
  const clientProfit = advancedData.client_profitability || [];

  const dsoZone = dso === null ? 'slate'
    : dso <= 30 ? 'emerald' : dso <= 60 ? 'amber' : 'red';
  const dsoLabel = dso === null ? '—'
    : dso <= 30 ? 'Healthy' : dso <= 60 ? 'Watch' : 'Critical';

  const labourZone = labourRatio <= 60 ? 'emerald' : labourRatio <= 75 ? 'amber' : 'red';
  const labourLabel = labourRatio <= 60 ? 'Efficient' : labourRatio <= 75 ? 'Caution' : 'Over-leveraged';

  const bhs = (() => {
    const collectionRate = plData.total_billed > 0
      ? Math.min(parseFloat(plData.revenue) / parseFloat(plData.total_billed) * 100, 100) : 0;
    const labourSafety = Math.max(0, 100 - labourRatio);
    const marginScore = Math.max(0, Math.min(parseFloat(displayMargin) * 2, 100));
    const overdueCtrl = dso !== null ? Math.max(0, 100 - dso) : 50;
    const raw = (collectionRate * 0.30) + (labourSafety * 0.25) + (marginScore * 0.25) + (overdueCtrl * 0.20);
    return Math.round(Math.min(Math.max(raw, 0), 100));
  })();
  const bhsZone = bhs >= 80 ? 'emerald' : bhs >= 65 ? 'yellow' : bhs >= 50 ? 'amber' : 'red';
  const bhsLabel = bhs >= 80 ? 'Excellent' : bhs >= 65 ? 'Good' : bhs >= 50 ? 'Caution' : 'Danger';
  const bhsTip = bhs >= 80 ? 'Business is thriving'
    : bhs >= 65 ? 'Doing well, minor areas to watch'
      : bhs >= 50 ? 'Needs attention — risks building' : 'Immediate action required';

  return (
    <>
      {plData && advancedData && showAdvanced && (
        <div className="mt-8 animate-fade-in print:mt-12">
          <div className="flex items-center gap-3 mb-5">
            <div className="w-1 h-8 bg-gradient-to-b from-violet-500 to-indigo-600 rounded-full"></div>
            <h2 className="text-xl font-bold text-slate-800">Advanced Business Analytics</h2>
            <span className="bg-violet-100 text-violet-700 text-xs font-bold px-2.5 py-1 rounded-full">LIVE</span>
          </div>

          {/* ── Row 1: DSO + Labour Cost Ratio ── */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 mb-5">

            {/* DSO Card */}
            <FlipCard
              infoTitle="Days Sales Outstanding (DSO)"
              infoText="DSO measures the average number of days it takes your clients to pay their invoices after being billed. A lower number means faster cash flow."
              infoIcon={Clock}
            >
              <div className={`bg-white rounded-2xl border p-6 shadow-sm hover:shadow-lg transition-all duration-300 ${dsoZone === 'emerald' ? 'border-emerald-200' : dsoZone === 'amber' ? 'border-amber-200' : dsoZone === 'red' ? 'border-red-200' : 'border-slate-200'} h-full`}>
                <div className="flex items-start justify-between mb-4">
                  <div>
                    <p className="text-slate-500 text-sm font-semibold uppercase tracking-wide">Days Sales Outstanding</p>
                    <p className="text-slate-400 text-xs mt-0.5">How long clients take to pay on average</p>
                  </div>
                  <Clock className={`w-6 h-6 ${dsoZone === 'emerald' ? 'text-emerald-500' : dsoZone === 'amber' ? 'text-amber-500' : dsoZone === 'red' ? 'text-red-500' : 'text-slate-500'}`} />
                </div>
                <div className="flex items-end gap-3 mb-4">
                  <span className={`text-5xl font-black ${dsoZone === 'emerald' ? 'text-emerald-600' : dsoZone === 'amber' ? 'text-amber-600' : dsoZone === 'red' ? 'text-red-600' : 'text-slate-600'}`}>{dso ?? '—'}</span>
                  <span className="text-slate-400 font-semibold text-lg mb-1">days</span>
                  <span className={`ml-auto text-sm font-bold px-3 py-1 rounded-full ${dsoZone === 'emerald' ? 'bg-emerald-100 text-emerald-700' : dsoZone === 'amber' ? 'bg-amber-100 text-amber-700' : dsoZone === 'red' ? 'bg-red-100 text-red-700' : 'bg-slate-100 text-slate-700'}`}>{dsoLabel}</span>
                </div>
                {/* Gauge bar */}
                <div className="space-y-1.5">
                  <div className="flex justify-between text-xs text-slate-400 font-semibold">
                    <span>0</span><span className="text-emerald-500">30 Good</span><span className="text-amber-500">60 Watch</span><span className="text-red-500">90+ Bad</span>
                  </div>
                  <div className="relative h-3 bg-gradient-to-r from-emerald-200 via-amber-200 to-red-300 rounded-full overflow-hidden">
                    <div
                      className={`absolute top-0 left-0 h-full rounded-full ${dsoZone === 'emerald' ? 'bg-emerald-500' : dsoZone === 'amber' ? 'bg-amber-500' : dsoZone === 'red' ? 'bg-red-500' : 'bg-slate-500'} transition-all duration-700`}
                      style={{ width: `${Math.min((dso / 90) * 100, 100)}%` }}
                    />
                  </div>
                </div>
                <p className="text-xs text-slate-400 mt-3">
                  ₹{advancedData.total_due?.toLocaleString('en-IN')} outstanding out of ₹{advancedData.total_billed?.toLocaleString('en-IN')} billed
                </p>
              </div>
            </FlipCard>

            {/* Labour Cost Ratio Card */}
            <FlipCard
              infoTitle="Labour Cost Ratio"
              infoText="This shows what percentage of your collected revenue goes strictly towards paying guard salaries. Keeping this below 65% is crucial for profitability."
              infoIcon={Users}
            >
              <div className={`bg-white rounded-2xl border p-6 shadow-sm hover:shadow-lg transition-all duration-300 ${labourZone === 'emerald' ? 'border-emerald-200' : labourZone === 'amber' ? 'border-amber-200' : labourZone === 'red' ? 'border-red-200' : 'border-slate-200'} h-full`}>
                <div className="flex items-start justify-between mb-4">
                  <div>
                    <p className="text-slate-500 text-sm font-semibold uppercase tracking-wide">Labour Cost Ratio</p>
                    <p className="text-slate-400 text-xs mt-0.5">Payroll as % of collected revenue — target &lt; 65%</p>
                  </div>
                  <Users className={`w-6 h-6 ${labourZone === 'emerald' ? 'text-emerald-500' : labourZone === 'amber' ? 'text-amber-500' : labourZone === 'red' ? 'text-red-500' : 'text-slate-500'}`} />
                </div>
                <div className="flex items-end gap-3 mb-4">
                  <span className={`text-5xl font-black ${labourZone === 'emerald' ? 'text-emerald-600' : labourZone === 'amber' ? 'text-amber-600' : labourZone === 'red' ? 'text-red-600' : 'text-slate-600'}`}>{labourRatio}</span>
                  <span className="text-slate-400 font-semibold text-lg mb-1">%</span>
                  <span className={`ml-auto text-sm font-bold px-3 py-1 rounded-full ${labourZone === 'emerald' ? 'bg-emerald-100 text-emerald-700' : labourZone === 'amber' ? 'bg-amber-100 text-amber-700' : labourZone === 'red' ? 'bg-red-100 text-red-700' : 'bg-slate-100 text-slate-700'}`}>{labourLabel}</span>
                </div>
                {/* Segmented gauge */}
                <div className="space-y-1.5">
                  <div className="flex gap-1 h-3">
                    <div className="bg-emerald-400 rounded-l-full flex-1 relative overflow-hidden">
                      <div className="absolute inset-0 bg-white/30" style={{width: `${labourRatio <= 60 ? 100 - (labourRatio/60*100) : 0}%`, right:0, left:'auto'}}/>
                      <span className="absolute left-1 top-0 text-[8px] font-black text-white leading-3">≤60%</span>
                    </div>
                    <div className="bg-amber-400 flex-1 relative overflow-hidden">
                      <div className="absolute inset-0 bg-white/30" style={{width: `${labourRatio > 60 && labourRatio <= 75 ? 100-(labourRatio-60)/15*100 : labourRatio <= 60 ? 100 : 0}%`, right:0, left:'auto'}}/>
                      <span className="absolute left-1 top-0 text-[8px] font-black text-white leading-3">75%</span>
                    </div>
                    <div className="bg-red-400 rounded-r-full flex-1 relative overflow-hidden">
                      <span className="absolute left-1 top-0 text-[8px] font-black text-white leading-3">75%+</span>
                    </div>
                  </div>
                  <div className="flex justify-between text-xs text-slate-400 font-semibold">
                    <span className="text-emerald-600">Efficient</span><span className="text-amber-600">Caution</span><span className="text-red-600">Danger</span>
                  </div>
                </div>
                <p className="text-xs text-slate-400 mt-3">
                  ₹{parseFloat(plData.payroll).toLocaleString('en-IN')} payroll on ₹{parseFloat(plData.revenue).toLocaleString('en-IN')} collected
                </p>
              </div>
            </FlipCard>
          </div>

          {/* ── Row 2: Cash Gap + Client Profitability ── */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">

            {/* Cash vs Accrual Gap */}
            <FlipCard
              infoTitle="Cash vs Accrual Gap"
              infoText="This compares what you have billed (Accrual) against what you have actually received in the bank (Cash). A high lock-up percentage means your cash is trapped in unpaid invoices, which can hurt liquidity."
              infoIcon={IndianRupee}
            >
              <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm hover:shadow-lg transition-all duration-300 h-full">
                <div className="flex items-start justify-between mb-5">
                  <div>
                    <p className="text-slate-500 text-sm font-semibold uppercase tracking-wide">Cash vs Accrual Gap</p>
                    <p className="text-slate-400 text-xs mt-0.5">Revenue earned but not yet collected</p>
                  </div>
                  <IndianRupee className="w-6 h-6 text-blue-500" />
                </div>
                {/* Stacked visual bar */}
                <div className="mb-5">
                  <div className="flex items-center gap-2 mb-1.5">
                    <span className="text-xs font-bold text-slate-500 w-20 text-right">Billed</span>
                    <div className="flex-1 h-8 bg-blue-100 rounded-lg overflow-hidden flex">
                      <div className="h-full bg-gradient-to-r from-teal-500 to-emerald-500 rounded-lg flex items-center pl-2" style={{width: `${plData.total_billed > 0 ? (plData.revenue/plData.total_billed*100) : 0}%`, minWidth: '2px'}}>
                        <span className="text-white text-xs font-black whitespace-nowrap overflow-hidden">₹{parseFloat(plData.revenue).toLocaleString('en-IN')}</span>
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-slate-500 w-20 text-right">Lock-up</span>
                    <div className="flex-1 h-8 bg-slate-50 rounded-lg border border-dashed border-slate-300 flex items-center px-3">
                      <span className="text-slate-600 font-bold text-sm">₹{cashGapAmt.toLocaleString('en-IN')} locked ({cashGapPct}%)</span>
                    </div>
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-3">
                  {[
                    { label: 'Total Billed', val: `₹${parseFloat(plData.total_billed).toLocaleString('en-IN')}`, color: 'blue' },
                    { label: 'Collected',    val: `₹${parseFloat(plData.revenue).toLocaleString('en-IN')}`,       color: 'emerald' },
                    { label: 'Locked Up',    val: `₹${cashGapAmt.toLocaleString('en-IN')}`,                       color: cashGapPct > 30 ? 'red' : 'amber' }
                  ].map(m => (
                    <div key={m.label} className={`bg-${m.color}-50 rounded-xl p-3 text-center border border-${m.color}-100`}>
                      <p className={`text-xs font-bold text-${m.color}-600 mb-1`}>{m.label}</p>
                      <p className={`text-sm font-black text-${m.color}-700`}>{m.val}</p>
                    </div>
                  ))}
                </div>
              </div>
            </FlipCard>

            {/* Client Profitability Table */}
            <FlipCard
              infoTitle="Client Profitability"
              infoText="This breaks down how much profit each individual client generates. It subtracts the guard payroll cost from the collected revenue for that specific site to give you a margin per contract."
              infoIcon={Briefcase}
            >
              <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm hover:shadow-lg transition-all duration-300 h-full">
                <div className="flex items-start justify-between mb-5">
                  <div>
                    <p className="text-slate-500 text-sm font-semibold uppercase tracking-wide">Client Profitability</p>
                    <p className="text-slate-400 text-xs mt-0.5">Revenue collected vs guard payroll cost per site</p>
                  </div>
                  <TrendingUp className="w-6 h-6 text-violet-500" />
                </div>
                <div className="space-y-3 max-h-64 overflow-y-auto pr-1">
                  {clientProfit.length === 0 ? (
                    <p className="text-slate-400 text-sm text-center py-8">No client data for this period</p>
                  ) : clientProfit.map((c, i) => {
                    const isProfit  = c.profit >= 0;
                    const barWidth  = Math.min(Math.abs(c.margin), 100);
                    return (
                      <div key={i} className="group rounded-xl border border-slate-100 p-3 hover:border-violet-200 hover:bg-violet-50/30 transition-all duration-200">
                        <div className="flex items-center justify-between mb-1.5">
                          <span className="font-bold text-slate-700 text-sm truncate flex-1 mr-2">{c.client_name}</span>
                          <span className={`text-xs font-black px-2 py-0.5 rounded-full ${isProfit ? 'bg-emerald-100 text-emerald-700' : 'bg-red-100 text-red-700'}`}>
                            {isProfit ? '+' : ''}{c.margin}%
                          </span>
                        </div>
                        {/* Margin bar */}
                        <div className="h-2 bg-slate-100 rounded-full overflow-hidden mb-1.5">
                          <div
                            className={`h-full rounded-full transition-all duration-700 ${isProfit ? 'bg-gradient-to-r from-emerald-400 to-teal-500' : 'bg-gradient-to-r from-red-400 to-red-600'}`}
                            style={{ width: `${barWidth}%` }}
                          />
                        </div>
                        <div className="flex justify-between text-xs text-slate-400 mt-2 border-t border-slate-100 pt-1.5">
                          <span>Collected: <span className="text-emerald-600 font-bold">₹{c.total_collected.toLocaleString('en-IN')}</span></span>
                          <span>Total Cost: <span className="text-red-500 font-bold">₹{c.guard_cost.toLocaleString('en-IN')}</span></span>
                        </div>
                        <div className="flex justify-between text-[11px] text-slate-400">
                          <span>Guards: <span className="font-semibold text-slate-600">{c.guard_count}</span></span>
                          <span>Cost/Guard: <span className="font-semibold text-slate-600">₹{(c.guard_count > 0 ? Math.round(c.guard_cost / c.guard_count) : 0).toLocaleString('en-IN')}</span></span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </FlipCard>
          </div>

          {/* ── Row 3: Business Health Score + Revenue Trend ── */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 mt-5">

            {/* Business Health Score */}
            <FlipCard
              infoTitle="Business Health Score"
              infoText="A combined score out of 100 representing the overall stability of your agency. It factors in your collection rate, profit margins, labour efficiency, and overdue debt control."
              infoIcon={Activity}
            >
              <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm hover:shadow-lg transition-all duration-300 flex flex-col items-center justify-center h-full">
                <p className="text-slate-500 text-sm font-semibold uppercase tracking-wide mb-4">Business Health Score</p>
                {/* Circular gauge */}
                <div className="relative w-36 h-36 mb-4">
                  <svg className="w-full h-full -rotate-90" viewBox="0 0 120 120">
                    <circle cx="60" cy="60" r="50" fill="none" stroke="#f1f5f9" strokeWidth="12" />
                    <circle
                      cx="60" cy="60" r="50" fill="none"
                      stroke={bhs >= 80 ? '#10b981' : bhs >= 65 ? '#eab308' : bhs >= 50 ? '#f59e0b' : '#ef4444'}
                      strokeWidth="12"
                      strokeLinecap="round"
                      strokeDasharray={`${2 * Math.PI * 50}`}
                      strokeDashoffset={`${2 * Math.PI * 50 * (1 - (bhs || 0) / 100)}`}
                      className="transition-all duration-1000"
                    />
                  </svg>
                  <div className="absolute inset-0 flex flex-col items-center justify-center">
                    <span className={`text-4xl font-black ${bhsZone === 'emerald' ? 'text-emerald-600' : bhsZone === 'yellow' ? 'text-yellow-600' : bhsZone === 'amber' ? 'text-amber-600' : 'text-red-600'}`}>
                      {bhs ?? '—'}
                    </span>
                    <span className="text-slate-400 text-xs font-bold">/ 100</span>
                  </div>
                </div>
                <span className={`text-sm font-black px-4 py-1.5 rounded-full ${
                  bhsZone === 'emerald' ? 'bg-emerald-100 text-emerald-700' :
                  bhsZone === 'yellow'  ? 'bg-yellow-100 text-yellow-700' :
                  bhsZone === 'amber'   ? 'bg-amber-100 text-amber-700' : 'bg-red-100 text-red-700'
                }`}>{bhsLabel}</span>
                <p className="text-slate-400 text-xs text-center mt-3 leading-relaxed">{bhsTip}</p>
                <div className="mt-4 w-full space-y-1.5 text-xs text-slate-500">
                  {[
                    { label: 'Collection Rate',  weight: '30%' },
                    { label: 'Labour Efficiency',weight: '25%' },
                    { label: 'Profit Margin',    weight: '25%' },
                    { label: 'Overdue Control',  weight: '20%' }
                  ].map(f => (
                    <div key={f.label} className="flex justify-between">
                      <span>{f.label}</span><span className="font-bold text-slate-400">{f.weight}</span>
                    </div>
                  ))}
                </div>
              </div>
            </FlipCard>

            {/* Revenue Trend + Forecast Chart */}
            <FlipCard
              containerClassName="lg:col-span-2"
              infoTitle="Revenue Trend & Year-End Forecast"
              infoText="This chart shows your monthly collected revenue against your costs. The projected year-end is calculated by extrapolating your current average monthly performance."
              infoIcon={TrendingUp}
            >
              <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm hover:shadow-lg transition-all duration-300 h-full">
                <div className="flex items-start justify-between mb-4">
                  <div>
                    <p className="text-slate-500 text-sm font-semibold uppercase tracking-wide">Revenue Trend & Year-End Forecast</p>
                    {trendData && (
                      <p className="text-slate-400 text-xs mt-0.5">
                        Run Rate: <span className="font-bold text-teal-600">₹{trendData.run_rate?.toLocaleString('en-IN')}/mo</span>
                        &nbsp;·&nbsp; Projected Year-End: <span className="font-bold text-violet-600">₹{trendData.year_end_forecast?.toLocaleString('en-IN')}</span>
                      </p>
                    )}
                  </div>
                  <TrendingUp className="w-5 h-5 text-violet-500 flex-shrink-0" />
                </div>
                {trendData ? (
                  <ResponsiveContainer width="100%" height={260}>
                    <ComposedChart 
                      data={trendData.monthly} 
                      margin={{ top: 10, right: 10, left: 10, bottom: 0 }}
                      onClick={handleMonthlyChartClick}
                      style={{ cursor: 'pointer' }}
                    >
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                      <XAxis dataKey="month" tick={{ fill: '#64748b', fontSize: 11 }} axisLine={false} tickLine={false} />
                      <YAxis tick={{ fill: '#64748b', fontSize: 11 }} axisLine={false} tickLine={false} tickFormatter={v => `₹${(v/1000).toFixed(0)}k`} />
                      <RechartsTooltip
                        contentStyle={tooltipStyle}
                        formatter={(val, name) => [`₹${parseFloat(val).toLocaleString('en-IN')}`, name === 'collected' ? 'Collected' : name === 'costs' ? 'Costs' : name]}
                      />
                      <Area type="monotone" dataKey="collected" fill="url(#trendGrad)" stroke="#14b8a6" strokeWidth={2} dot={{ fill: '#14b8a6', r: 3 }} isAnimationActive={true} />
                      <Bar dataKey="costs" fill="#fca5a5" radius={[4,4,0,0]} opacity={0.6} barSize={18} />
                      <defs>
                        <linearGradient id="trendGrad" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%"  stopColor="#14b8a6" stopOpacity={0.2}/>
                          <stop offset="95%" stopColor="#14b8a6" stopOpacity={0}/>
                        </linearGradient>
                      </defs>
                    </ComposedChart>
                  </ResponsiveContainer>
                ) : (
                  <div className="h-64 flex items-center justify-center text-slate-400 text-sm">Loading trend data...</div>
                )}
              </div>
            </FlipCard>
          </div>

          {/* ── Row 4: Receivables Aging ── */}
          {/* ── Row 4: Receivables Aging ── */}
          {agingData && (
            <FlipCard
              containerClassName="mt-5"
              infoTitle="Receivables Aging"
              infoText="This shows how old your unpaid invoices are. Invoices older than 60 or 90 days are critical risks and require immediate follow-up."
              infoIcon={AlertTriangle}
            >
              <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm hover:shadow-lg transition-all duration-300 h-full">
                <div className="flex items-start justify-between mb-5">
                  <div>
                    <p className="text-slate-500 text-sm font-semibold uppercase tracking-wide">Receivables Aging</p>
                    <p className="text-slate-400 text-xs mt-0.5">Total Outstanding: <span className="font-bold text-red-600">₹{agingData.total_outstanding?.toLocaleString('en-IN')}</span></p>
                  </div>
                  <AlertTriangle className="w-5 h-5 text-amber-500" />
                </div>
                {/* Bucket cards */}
                <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 mb-5">
                  {[
                    { key: 'current', label: 'Current', color: 'emerald', icon: '✅' },
                    { key: '1_30',   label: '1–30 Days', color: 'yellow', icon: '⏰' },
                    { key: '31_60',  label: '31–60 Days', color: 'amber',  icon: '⚠️' },
                    { key: '61_90',  label: '61–90 Days', color: 'orange', icon: '🔴' },
                    { key: '90_plus',label: '90+ Days',   color: 'red',    icon: '💀' },
                  ].map(b => {
                    const bucket = agingData.buckets?.[b.key] || { amount: 0, count: 0 };
                    return (
                      <div key={b.key} className={`rounded-xl border border-${b.color}-200 bg-${b.color}-50 p-3 text-center`}>
                        <p className="text-xl mb-1">{b.icon}</p>
                        <p className={`text-xs font-bold text-${b.color}-700 mb-1`}>{b.label}</p>
                        <p className={`text-lg font-black text-${b.color}-800`}>₹{bucket.amount.toLocaleString('en-IN')}</p>
                        <p className={`text-xs text-${b.color}-500`}>{bucket.count} invoice{bucket.count !== 1 ? 's' : ''}</p>
                      </div>
                    );
                  })}
                </div>
                {/* Overdue invoices table */}
                {(() => {
                  const allOverdue = ['1_30','31_60','61_90','90_plus']
                    .flatMap(k => agingData.buckets?.[k]?.invoices || [])
                    .sort((a,b) => b.days_overdue - a.days_overdue);
                  if (allOverdue.length === 0) return <p className="text-center text-slate-400 text-sm py-4">No overdue invoices 🎉</p>;
                  return (
                    <div className="overflow-x-auto rounded-xl border border-slate-200">
                      <table className="w-full text-sm">
                        <thead className="bg-slate-50 border-b border-slate-200">
                          <tr>
                            {['Invoice #','Client','Due Date','Days Overdue','Amount Due','Status'].map(h => (
                              <th key={h} className="px-4 py-3 text-left text-xs font-bold text-slate-500 uppercase tracking-wide">{h}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {allOverdue.map((inv, i) => {
                            const days = inv.days_overdue;
                            const rowColor = days > 90 ? 'bg-red-50' : days > 60 ? 'bg-orange-50' : days > 30 ? 'bg-amber-50' : '';
                            return (
                              <tr key={i} className={`${rowColor} hover:brightness-95 transition-all`}>
                                <td className="px-4 py-3 font-mono font-bold text-slate-700 text-xs">{inv.invoice_number}</td>
                                <td className="px-4 py-3 font-semibold text-slate-800">{inv.client_name}</td>
                                <td className="px-4 py-3 text-slate-500">{inv.due_date?.toString?.().split('T')[0] || inv.due_date}</td>
                                <td className="px-4 py-3">
                                  <span className={`font-black text-xs px-2 py-0.5 rounded-full ${days > 90 ? 'bg-red-100 text-red-700' : days > 60 ? 'bg-orange-100 text-orange-700' : days > 30 ? 'bg-amber-100 text-amber-700' : 'bg-yellow-100 text-yellow-700'}`}>
                                    {days} days
                                  </span>
                                </td>
                                <td className="px-4 py-3 font-black text-red-600">₹{inv.payment_due.toLocaleString('en-IN')}</td>
                                <td className="px-4 py-3 capitalize text-slate-500 text-xs">{inv.status?.replace('_',' ')}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  );
                })()}
              </div>
            </FlipCard>
          )}
          {/* ── Row 5: Medium-Tier Business Intelligence ── */}
          {bizData && (
            <>
              <div className="grid grid-cols-1 lg:grid-cols-4 gap-5 mt-5">
                {/* Revenue Per Employee */}
                <FlipCard
                  infoTitle="Revenue Per Guard"
                  infoText="This shows how much revenue each guard generates on average versus their salary cost. It's a key indicator of your base profit margin per head."
                  infoIcon={Users}
                >
                  <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm hover:shadow-lg transition-all h-full">
                    <div className="flex items-center justify-between mb-3">
                      <p className="text-slate-500 text-xs font-bold uppercase tracking-wider">Revenue / Guard</p>
                      <Users className="w-4 h-4 text-blue-500" />
                    </div>
                    <p className="text-3xl font-black text-slate-800 mb-1">₹{bizData.revenue_per_employee.per_month.toLocaleString('en-IN')}<span className="text-sm font-normal text-slate-400">/mo</span></p>
                    <p className="text-xs text-slate-500 mt-2">Avg Guard Salary: <span className="font-bold text-slate-700">₹{bizData.revenue_per_employee.avg_salary.toLocaleString('en-IN')}</span></p>
                    <div className="mt-2 text-xs font-bold px-2 py-1 bg-blue-50 text-blue-700 rounded-md inline-block">
                      Margin per head: ₹{bizData.revenue_per_employee.margin_per_head.toLocaleString('en-IN')}
                    </div>
                  </div>
                </FlipCard>

                {/* Burn Rate & Runway */}
                <FlipCard
                  infoTitle="Burn Rate & Runway"
                  infoText="Burn rate is how much cash you are losing each month. If positive, it calculates how many months of 'runway' you have left before running out of cash."
                  infoIcon={Activity}
                >
                  <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm hover:shadow-lg transition-all h-full">
                    <div className="flex items-center justify-between mb-3">
                      <p className="text-slate-500 text-xs font-bold uppercase tracking-wider">Net Burn Rate</p>
                      <Activity className="w-4 h-4 text-rose-500" />
                    </div>
                    <p className="text-3xl font-black text-slate-800 mb-1">₹{bizData.burn_rate.net_burn.toLocaleString('en-IN')}<span className="text-sm font-normal text-slate-400">/mo</span></p>
                    <p className="text-xs text-slate-500 mt-2">
                      {bizData.burn_rate.net_burn > 0 ? (
                        <>Cash Runway: <span className="font-black text-rose-600">{bizData.burn_rate.runway_months} months</span></>
                      ) : (
                        <span className="font-bold text-emerald-600">Generating Free Cash Flow 🎉</span>
                      )}
                    </p>
                    <div className="mt-2 w-full bg-slate-100 rounded-full h-1.5 overflow-hidden flex">
                      <div className="bg-emerald-400 h-full" style={{ width: `${(bizData.burn_rate.monthly_cash_in / (bizData.burn_rate.monthly_cash_in + bizData.burn_rate.monthly_burn)) * 100}%` }}></div>
                      <div className="bg-rose-400 h-full" style={{ width: `${(bizData.burn_rate.monthly_burn / (bizData.burn_rate.monthly_cash_in + bizData.burn_rate.monthly_burn)) * 100}%` }}></div>
                    </div>
                  </div>
                </FlipCard>

                {/* Break-Even */}
                <FlipCard
                  infoTitle="Break-Even Point"
                  infoText="This is the exact amount of revenue you need to collect each month to cover all your fixed costs (rent, admin salaries, software) and variable costs (guard wages)."
                  infoIcon={Target}
                >
                  <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm hover:shadow-lg transition-all h-full">
                    <div className="flex items-center justify-between mb-3">
                      <p className="text-slate-500 text-xs font-bold uppercase tracking-wider">Break-Even Point</p>
                      <Target className="w-4 h-4 text-indigo-500" />
                    </div>
                    <p className="text-3xl font-black text-slate-800 mb-1">₹{bizData.break_even.monthly_break_even.toLocaleString('en-IN')}<span className="text-sm font-normal text-slate-400">/mo</span></p>
                    <p className="text-xs text-slate-500 mt-2">
                      Current Avg: <span className={`font-bold ${bizData.break_even.above_break_even ? 'text-emerald-600' : 'text-rose-600'}`}>₹{bizData.break_even.monthly_revenue.toLocaleString('en-IN')}</span>
                    </p>
                    <div className="mt-2 text-xs text-slate-400 flex justify-between">
                      <span>Fixed: ₹{bizData.break_even.fixed_costs.toLocaleString('en-IN')}</span>
                      <span>Var Ratio: {bizData.break_even.variable_ratio}%</span>
                    </div>
                  </div>
                </FlipCard>

                {/* Expense vs Revenue Growth */}
                <FlipCard
                  infoTitle="Growth Scissors"
                  infoText="This compares your month-over-month revenue growth versus your expense growth. A warning triggers if your expenses are growing faster than your revenue, known as the 'scissors effect'."
                  infoIcon={Zap}
                >
                  <div className={`rounded-2xl border p-5 shadow-sm hover:shadow-lg transition-all h-full ${bizData.growth.scissors_warning ? 'bg-rose-50 border-rose-200' : 'bg-white border-slate-200'}`}>
                    <div className="flex items-center justify-between mb-3">
                      <p className={`text-xs font-bold uppercase tracking-wider ${bizData.growth.scissors_warning ? 'text-rose-700' : 'text-slate-500'}`}>Growth Scissors</p>
                      <Zap className={`w-4 h-4 ${bizData.growth.scissors_warning ? 'text-rose-500' : 'text-amber-500'}`} />
                    </div>
                    <div className="flex justify-between items-end mb-2">
                      <div>
                        <p className="text-xs text-slate-500 mb-0.5">Rev Growth</p>
                        <p className={`text-xl font-black ${bizData.growth.revenue_growth >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                          {bizData.growth.revenue_growth >= 0 ? '+' : ''}{bizData.growth.revenue_growth}%
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="text-xs text-slate-500 mb-0.5">Exp Growth</p>
                        <p className={`text-xl font-black ${bizData.growth.expense_growth > bizData.growth.revenue_growth ? 'text-rose-600' : 'text-slate-700'}`}>
                          {bizData.growth.expense_growth >= 0 ? '+' : ''}{bizData.growth.expense_growth}%
                        </p>
                      </div>
                    </div>
                    {bizData.growth.scissors_warning ? (
                      <p className="text-xs font-bold text-rose-600 mt-2 bg-rose-100/50 p-1.5 rounded">⚠️ Expenses growing faster than revenue</p>
                    ) : (
                      <p className="text-xs font-bold text-emerald-600 mt-2 bg-emerald-50 p-1.5 rounded">✅ Healthy growth spread</p>
                    )}
                  </div>
                </FlipCard>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 mt-5">
                {/* Attendance & Absenteeism */}
                <FlipCard
                  infoTitle="Workforce Attendance"
                  infoText="Shows the overall attendance rate of your guards. High absenteeism directly affects your service quality, client satisfaction, and potentially your billing if shifts are left unfilled."
                  infoIcon={Clock}
                >
                  <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm h-full">
                    <div className="flex justify-between items-start mb-4">
                      <div>
                        <p className="text-slate-500 text-sm font-semibold uppercase tracking-wide">Workforce Attendance</p>
                        <p className="text-xs text-slate-400 mt-0.5">Impact on service quality & billing</p>
                      </div>
                      <Clock className="text-teal-500 w-5 h-5" />
                    </div>
                    <div className="flex items-center space-x-4 mb-4">
                      <div className="relative w-20 h-20">
                        <svg className="w-full h-full -rotate-90" viewBox="0 0 100 100">
                          <circle cx="50" cy="50" r="40" fill="none" stroke="#f1f5f9" strokeWidth="10" />
                          <circle cx="50" cy="50" r="40" fill="none" stroke={bizData.attendance.rate >= 90 ? '#10b981' : bizData.attendance.rate >= 80 ? '#f59e0b' : '#ef4444'} strokeWidth="10" strokeDasharray={`${2 * Math.PI * 40}`} strokeDashoffset={`${2 * Math.PI * 40 * (1 - bizData.attendance.rate / 100)}`} strokeLinecap="round" />
                        </svg>
                        <div className="absolute inset-0 flex items-center justify-center">
                          <span className="text-lg font-black text-slate-700">{bizData.attendance.rate}%</span>
                        </div>
                      </div>
                      <div>
                        <p className="text-sm text-slate-600 font-semibold mb-1">Estimated Absenteeism Cost</p>
                        <p className="text-2xl font-black text-rose-600">₹{bizData.attendance.absenteeism_cost.toLocaleString('en-IN')}</p>
                        <p className="text-xs text-slate-400 mt-1">Paid but non-productive days</p>
                      </div>
                    </div>
                    <div className="space-y-2 mt-4 max-h-32 overflow-y-auto pr-2">
                      {bizData.attendance.by_client.slice(0, 4).map(c => (
                        <div key={c.client} className="flex justify-between items-center text-xs">
                          <span className="text-slate-600 font-medium truncate w-32">{c.client}</span>
                          <div className="flex-1 mx-3 h-1.5 bg-slate-100 rounded-full overflow-hidden">
                            <div className="h-full bg-teal-400" style={{ width: `${c.rate}%` }}></div>
                          </div>
                          <span className="font-bold text-slate-700 w-10 text-right">{c.rate}%</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </FlipCard>

                {/* Client Concentration Risk */}
                <FlipCard
                  infoTitle="Client Concentration Risk"
                  infoText="This checks how much of your total revenue relies on just one or three major clients. If your top client represents too large a percentage, losing them could devastate the business."
                  infoIcon={PieChartIcon}
                >
                  <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm h-full">
                    <div className="flex justify-between items-start mb-4">
                      <div>
                        <p className="text-slate-500 text-sm font-semibold uppercase tracking-wide">Concentration Risk</p>
                        <p className="text-xs text-slate-400 mt-0.5">Revenue dependency on top clients</p>
                      </div>
                      <PieChartIcon className="text-violet-500 w-5 h-5" />
                    </div>
                    <div className="flex items-center justify-between mb-5">
                      <div>
                        <p className="text-3xl font-black text-slate-800">{bizData.concentration.top_client_pct}%</p>
                        <p className="text-xs font-bold text-slate-400 uppercase">Top Client</p>
                      </div>
                      <div className="text-right">
                        <p className="text-3xl font-black text-slate-800">{bizData.concentration.top3_pct}%</p>
                        <p className="text-xs font-bold text-slate-400 uppercase">Top 3 Clients</p>
                      </div>
                    </div>
                    <div className="space-y-3">
                      {bizData.concentration.data.slice(0, 3).map((c, i) => (
                        <div key={i} className="flex flex-col">
                          <div className="flex justify-between text-xs mb-1">
                            <span className="font-semibold text-slate-700 truncate">{c.client}</span>
                            <span className="font-bold text-slate-500">{c.pct}%</span>
                          </div>
                          <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
                            <div className={`h-full ${i === 0 ? 'bg-violet-500' : i === 1 ? 'bg-violet-400' : 'bg-violet-300'}`} style={{ width: `${c.pct}%` }}></div>
                          </div>
                        </div>
                      ))}
                    </div>
                    {bizData.concentration.risk === 'critical' && <p className="mt-4 text-xs font-bold text-rose-600 bg-rose-50 p-2 rounded-lg text-center border border-rose-100">⚠️ Extreme risk: Lose one client, lose half the business.</p>}
                    {bizData.concentration.risk === 'high' && <p className="mt-4 text-xs font-bold text-amber-600 bg-amber-50 p-2 rounded-lg text-center border border-amber-100">⚠️ High dependency on top client.</p>}
                    {bizData.concentration.risk === 'healthy' && <p className="mt-4 text-xs font-bold text-emerald-600 bg-emerald-50 p-2 rounded-lg text-center border border-emerald-100">✅ Healthy diversification.</p>}
                  </div>
                </FlipCard>

                {/* Salary Advances */}
                <FlipCard
                  infoTitle="Salary Advances"
                  infoText="Tracks the total amount of money advanced to staff before payday versus how much has been successfully deducted/recovered from payroll. Low recovery rates drain working capital."
                  infoIcon={Shield}
                >
                  <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm h-full">
                    <div className="flex justify-between items-start mb-4">
                      <div>
                        <p className="text-slate-500 text-sm font-semibold uppercase tracking-wide">Advance Tracking</p>
                        <p className="text-xs text-slate-400 mt-0.5">Staff advances vs recoveries</p>
                      </div>
                      <Shield className="text-blue-500 w-5 h-5" />
                    </div>
                    <div className="text-center py-4">
                      <p className="text-sm font-semibold text-slate-500 mb-1">Outstanding Balance</p>
                      <p className="text-4xl font-black text-blue-600">₹{bizData.salary_advances.outstanding_balance.toLocaleString('en-IN')}</p>
                    </div>
                    <div className="flex justify-between items-center bg-slate-50 p-3 rounded-xl border border-slate-100 mb-2">
                      <div>
                        <p className="text-xs text-slate-400 font-semibold uppercase">Total Advanced</p>
                        <p className="font-bold text-slate-700">₹{bizData.salary_advances.total_advanced.toLocaleString('en-IN')}</p>
                      </div>
                      <div className="text-right">
                        <p className="text-xs text-slate-400 font-semibold uppercase">Recovered</p>
                        <p className="font-bold text-emerald-600">₹{bizData.salary_advances.total_recovered.toLocaleString('en-IN')}</p>
                      </div>
                    </div>
                    <div className="w-full bg-slate-200 rounded-full h-2 overflow-hidden mt-3">
                      <div className="bg-blue-500 h-full transition-all" style={{ width: `${bizData.salary_advances.recovery_rate}%` }}></div>
                    </div>
                    <p className="text-center text-xs font-bold text-slate-500 mt-2">{bizData.salary_advances.recovery_rate}% Recovery Rate</p>
                  </div>
                </FlipCard>
              </div>
            </>
          )}

          {/* ── Row 6: Cost Per Guard Per Site (Dedicated Table) ── */}
          {costPerGuardData && costPerGuardData.length > 0 && (
            <FlipCard
              containerClassName="mt-5"
              infoTitle="Site Cost & Margin Analysis"
              infoText="A granular breakdown of each client contract. It calculates the exact cost per guard for each site to ensure you aren't severely undercharging certain clients relative to your operational costs."
              infoIcon={IndianRupee}
            >
              <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm hover:shadow-lg transition-all duration-300 h-full">
                <div className="flex justify-between items-start mb-5">
                  <div>
                    <p className="text-slate-500 text-sm font-semibold uppercase tracking-wide">Site Cost & Margin Analysis</p>
                    <p className="text-xs text-slate-400 mt-0.5">Deep dive into profitability per guard per client site</p>
                  </div>
                  <IndianRupee className="text-emerald-500 w-5 h-5" />
                </div>
                <div className="overflow-x-auto rounded-xl border border-slate-200">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-50 border-b border-slate-200">
                      <tr>
                        <th className="px-4 py-3 text-left text-xs font-bold text-slate-500 uppercase tracking-wide">Client Site</th>
                        <th className="px-4 py-3 text-center text-xs font-bold text-slate-500 uppercase tracking-wide">Guards Deployed</th>
                        <th className="px-4 py-3 text-right text-xs font-bold text-slate-500 uppercase tracking-wide">Total Guard Cost</th>
                        <th className="px-4 py-3 text-right text-xs font-bold text-slate-500 uppercase tracking-wide bg-blue-50/50">Cost Per Guard</th>
                        <th className="px-4 py-3 text-right text-xs font-bold text-slate-500 uppercase tracking-wide">Monthly Billed</th>
                        <th className="px-4 py-3 text-right text-xs font-bold text-slate-500 uppercase tracking-wide">Site Margin %</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {costPerGuardData.map((site) => (
                        <tr key={site.client_id} className="hover:bg-slate-50 transition-colors">
                          <td className="px-4 py-3 font-semibold text-slate-800">{site.client_name}</td>
                          <td className="px-4 py-3 text-center font-medium text-slate-600">{site.guards_deployed}</td>
                          <td className="px-4 py-3 text-right text-rose-600 font-medium">₹{site.total_guard_cost.toLocaleString('en-IN')}</td>
                          <td className="px-4 py-3 text-right text-blue-700 font-black bg-blue-50/30">₹{site.cost_per_guard.toLocaleString('en-IN')}</td>
                          <td className="px-4 py-3 text-right text-emerald-600 font-medium">₹{site.monthly_billed.toLocaleString('en-IN')}</td>
                          <td className="px-4 py-3 text-right">
                            <span className={`inline-block px-2 py-0.5 rounded font-black text-xs ${site.site_margin_pct >= 20 ? 'bg-emerald-100 text-emerald-700' : site.site_margin_pct > 0 ? 'bg-amber-100 text-amber-700' : 'bg-rose-100 text-rose-700'}`}>
                              {site.site_margin_pct > 0 ? '+' : ''}{site.site_margin_pct}%
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </FlipCard>
          )}

          {/* ── Row 7: TDS Receivable Report ── */}
          {tdsData && (
            <FlipCard
              containerClassName="mt-5"
              infoTitle="TDS Receivable Report"
              infoText="Tracks the total Tax Deducted at Source (TDS) by your clients. This is critical for filing your income tax returns and claiming credit for the TDS deposited by clients."
              infoIcon={Receipt}
            >
              <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm hover:shadow-lg transition-all duration-300 h-full">
                <div className="flex justify-between items-start mb-5">
                  <div>
                    <p className="text-slate-500 text-sm font-semibold uppercase tracking-wide">TDS Receivable Report</p>
                    <p className="text-xs text-slate-400 mt-0.5">Summary of TDS deducted by clients over the selected period</p>
                  </div>
                  <Receipt className="text-amber-500 w-5 h-5" />
                </div>
                <div className="overflow-x-auto rounded-xl border border-slate-200">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-50 border-b border-slate-200">
                      <tr>
                        <th className="px-4 py-3 text-left text-xs font-bold text-slate-500 uppercase tracking-wide">Client Name</th>
                        <th className="px-4 py-3 text-center text-xs font-bold text-slate-500 uppercase tracking-wide">Total Amount Paid</th>
                        <th className="px-4 py-3 text-right text-xs font-bold text-slate-500 uppercase tracking-wide bg-amber-50/50">Total TDS Deducted</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {tdsData.length === 0 ? (
                        <tr>
                          <td colSpan="3" className="px-4 py-8 text-center text-slate-500 font-medium">No TDS has been recorded for the selected period.</td>
                        </tr>
                      ) : (
                        tdsData.map((client) => (
                          <tr key={client.client_id} className="hover:bg-slate-50 transition-colors">
                            <td className="px-4 py-3 font-semibold text-slate-800">{client.client_name}</td>
                            <td className="px-4 py-3 text-center font-medium text-emerald-600">₹{client.total_amount_paid.toLocaleString('en-IN')}</td>
                            <td className="px-4 py-3 text-right text-amber-700 font-black bg-amber-50/30">₹{client.total_tds_deducted.toLocaleString('en-IN')}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </FlipCard>
          )}

        </div>
      )}

    </>
  );
}

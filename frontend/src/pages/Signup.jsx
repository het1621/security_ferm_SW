import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { ShieldAlert, Building2, Mail, Lock, User, Loader2, CheckCircle2, AlertCircle } from 'lucide-react';
import { getApiBaseUrl } from '../utils/apiUrl';

export default function Signup() {
  const [plans, setPlans] = useState([]);
  const [form, setForm] = useState({
    company_name: '',
    slug: '',
    admin_name: '',
    email: '',
    password: '',
    phone: '',
    gst_number: '',
    plan_id: 'trial',
  });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [createdWorkspace, setCreatedWorkspace] = useState(null);

  useEffect(() => {
    fetch(`${getApiBaseUrl()}/saas/plans`)
      .then((res) => res.json())
      .then((json) => {
        if (json.success && Array.isArray(json.data)) {
          setPlans(json.data);
        }
      })
      .catch(() => {});
  }, []);

  const updateField = (key, value) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const handleCompanyNameChange = (value) => {
    const suggested = value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40);
    setForm((prev) => ({
      ...prev,
      company_name: value,
      slug: prev.slug ? prev.slug : suggested,
    }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const response = await fetch(`${getApiBaseUrl()}/saas/signup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      });
      const json = await response.json();
      if (!response.ok || !json.success) {
        setError(json.message || 'Could not create workspace');
        return;
      }
      setCreatedWorkspace(json.data?.company || null);
    } catch {
      setError('Network error while creating workspace. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-900 to-slate-800 flex items-center justify-center p-4">
      <div className="max-w-lg w-full">
        <div className="text-center mb-8">
          <div className="inline-flex items-center justify-center w-14 h-14 rounded-2xl bg-teal-500 shadow-lg shadow-teal-500/30 mb-4">
            <ShieldAlert className="w-7 h-7 text-white" />
          </div>
          <h2 className="text-2xl font-bold text-white tracking-tight">Create Your Workspace</h2>
          <p className="text-slate-400 text-sm mt-1">Isolated database &amp; 14-day free trial for your security agency</p>
        </div>

        <div className="bg-white rounded-2xl shadow-xl overflow-hidden">
          {createdWorkspace ? (
            <div className="p-8 text-center space-y-4">
              <CheckCircle2 className="w-12 h-12 text-teal-600 mx-auto" />
              <h3 className="text-xl font-semibold text-slate-800">Workspace Provisioned</h3>
              <p className="text-sm text-slate-600">
                <strong>{createdWorkspace.name}</strong> is ready with slug{' '}
                <code className="px-1.5 py-0.5 bg-slate-100 rounded text-teal-700">{createdWorkspace.slug}</code>.
              </p>
              <p className="text-xs text-slate-500">
                Please verify your email address if SMTP verification is enabled, then sign in with your admin account.
              </p>
              <Link
                to="/login"
                className="inline-flex justify-center w-full py-2.5 px-4 rounded-lg text-sm font-medium text-white bg-teal-600 hover:bg-teal-700 transition-colors"
              >
                Go to Sign In
              </Link>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="p-8 space-y-4">
              {error && (
                <div className="p-3 rounded-lg bg-red-50 border border-red-100 flex items-center gap-2 text-sm text-red-700">
                  <AlertCircle className="w-4 h-4 flex-shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">Company Name</label>
                <div className="relative">
                  <Building2 className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                  <input
                    type="text"
                    required
                    value={form.company_name}
                    onChange={(e) => handleCompanyNameChange(e.target.value)}
                    placeholder="Apex Security Services"
                    className="w-full pl-9 pr-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">Workspace Subdomain Slug</label>
                <input
                  type="text"
                  required
                  value={form.slug}
                  onChange={(e) => updateField('slug', e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))}
                  placeholder="apex-security"
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-500"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">Admin Full Name</label>
                  <div className="relative">
                    <User className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                    <input
                      type="text"
                      required
                      value={form.admin_name}
                      onChange={(e) => updateField('admin_name', e.target.value)}
                      placeholder="Ratan Patel"
                      className="w-full pl-9 pr-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-500"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">GSTIN (Optional)</label>
                  <input
                    type="text"
                    value={form.gst_number}
                    onChange={(e) => updateField('gst_number', e.target.value.toUpperCase())}
                    placeholder="24ABCDE1234F1Z5"
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">Work Email</label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                  <input
                    type="email"
                    required
                    value={form.email}
                    onChange={(e) => updateField('email', e.target.value)}
                    placeholder="owner@apexsecurity.in"
                    className="w-full pl-9 pr-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">Password (min 8 characters)</label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={form.password}
                    onChange={(e) => updateField('password', e.target.value)}
                    placeholder="••••••••"
                    className="w-full pl-9 pr-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-500"
                  />
                </div>
              </div>

              {plans.length > 0 && (
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">Plan</label>
                  <select
                    value={form.plan_id}
                    onChange={(e) => updateField('plan_id', e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-500 bg-white"
                  >
                    {plans.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} — {p.price_inr_monthly === 0 ? 'Free (14 days)' : `₹${p.price_inr_monthly}/mo + ${p.gst_rate}% GST`} (up to {p.max_employees} staff)
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="w-full flex justify-center py-2.5 px-4 rounded-lg text-sm font-medium text-white bg-teal-600 hover:bg-teal-700 disabled:opacity-70 transition-colors"
              >
                {submitting ? <Loader2 className="w-5 h-5 animate-spin" /> : 'Create Workspace'}
              </button>

              <p className="text-center text-xs text-slate-500 pt-2">
                Already have a workspace?{' '}
                <Link to="/login" className="font-medium text-teal-600 hover:text-teal-500">
                  Sign in
                </Link>
              </p>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}

import { useState, useEffect } from 'react';

import api from '../../services/api';
import { inputCls } from './shared';
import { useAuth } from '../../context/AuthContext';
import { getServerBaseUrl } from '../../utils/apiUrl';
import DatabaseBackups from './DatabaseBackups';
import { Building2, CheckCircle2, AlertCircle, Shield, RotateCcw, Key, Mail } from 'lucide-react';
export default function AgencyProfileTab() {
  const { user } = useAuth();
  const [saved, setSaved] = useState(false);
  const [changePwd, setChangePwd] = useState(false);
  const [pwdForm, setPwdForm] = useState({ current_password: '', new_password: '', confirm: '' });
  const [pwdError, setPwdError] = useState('');
  const [pwdSuccess, setPwdSuccess] = useState('');
  const [submitting, setSubmitting] = useState(false);
  
  const [editProfile, setEditProfile] = useState(false);
  const [profileForm, setProfileForm] = useState({ full_name: user?.full_name || '', email: user?.email || '' });
  const [profileError, setProfileError] = useState('');
  const [profileSuccess, setProfileSuccess] = useState('');

  const handleUpdateProfile = async (e) => {
    e.preventDefault();
    setProfileError('');
    setProfileSuccess('');
    setSubmitting(true);
    try {
      await api.put('/auth/update-profile', profileForm);
      setProfileSuccess('Profile updated successfully!');
      setEditProfile(false);
    } catch (err) {
      setProfileError(err.message || 'Failed to update profile');
    } finally {
      setSubmitting(false);
    }
  };

  // Agency settings from backend
  const [agencySettings, setAgencySettings] = useState({
    agency_name: 'SecurManage',
    agency_address: '',
    agency_phone: '',
    agency_email: '',
    gst_number: '',
    default_tax_rate: '18',
    invoice_prefix: 'INV',
    currency: 'INR',
  });

  const [smtpSettings, setSmtpSettings] = useState({
    host: 'smtp.gmail.com',
    port: '587',
    user: '',
    password: ''
  });

  const [smtpSaved, setSmtpSaved] = useState(false);

  useEffect(() => {
    // S-H6: Remove admin requirement so that any user with access to the tab can see the settings
    api.get('/settings/system/agency_settings')
      .then(res => {
        if (res.data) setAgencySettings(JSON.parse(res.data));
      })
      .catch(err => console.error('Failed to load agency settings', err));

    api.get('/settings/system/smtp_settings')
      .then(res => {
        if (res.data) setSmtpSettings(JSON.parse(res.data));
      })
      .catch(err => console.error('Failed to load smtp settings', err));
  }, [user]);

  const handleSaveAgency = async () => {
    try {
      await api.put('/settings/system/agency_settings', { value: JSON.stringify(agencySettings) });
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (err) {
      console.error(err);
      alert('Failed to save agency settings');
    }
  };

  const handleSaveSmtp = async () => {
    try {
      await api.put('/settings/system/smtp_settings', { value: JSON.stringify(smtpSettings) });
      setSmtpSaved(true);
      setTimeout(() => setSmtpSaved(false), 2000);
    } catch (err) {
      console.error(err);
      alert('Failed to save SMTP settings');
    }
  };

  const [uploadingLogo, setUploadingLogo] = useState(false);

  const handleLogoUpload = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    
    setUploadingLogo(true);
    const formData = new FormData();
    formData.append('logo', file);
    
    try {
      const res = await api.post('/settings/system/agency_logo', formData, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
      if (res.data.success) {
        setAgencySettings({ ...agencySettings, agency_logo_url: res.data.logo_url });
        setSaved(true);
        setTimeout(() => setSaved(false), 2000);
      }
    } catch (err) {
      console.error(err);
      alert('Failed to upload logo');
    } finally {
      setUploadingLogo(false);
    }
  };

  const handleRemoveLogo = async () => {
    try {
      await api.delete('/settings/system/agency_logo');
      setAgencySettings({ ...agencySettings, agency_logo_url: '' });
    } catch (err) {
      console.error(err);
      alert('Failed to remove logo');
    }
  };

  const handleChangePassword = async (e) => {
    e.preventDefault();
    setPwdError('');
    setPwdSuccess('');

    if (pwdForm.new_password !== pwdForm.confirm) {
      setPwdError('New passwords do not match');
      return;
    }
    if (pwdForm.new_password.length < 6) {
      setPwdError('Password must be at least 6 characters');
      return;
    }

    setSubmitting(true);
    try {
      await api.post('/auth/change-password', {
        current_password: pwdForm.current_password,
        new_password: pwdForm.new_password,
      });
      setPwdSuccess('Password changed successfully!');
      setPwdForm({ current_password: '', new_password: '', confirm: '' });
    } catch (err) {
      setPwdError(err.message || 'Failed to change password');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      {/* Agency Details */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6">
        <h3 className="text-lg font-bold text-slate-800 flex items-center gap-2 mb-5">
          <Building2 className="w-5 h-5 text-teal-600" />
          Agency Details
        </h3>

        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row items-start sm:items-center gap-4 mb-6">
            <div className="w-24 h-24 border border-dashed border-slate-300 bg-slate-50 flex items-center justify-center rounded-lg overflow-hidden flex-shrink-0">
              {agencySettings.agency_logo_url ? (
                <img src={`${getServerBaseUrl()}${agencySettings.agency_logo_url}`} alt="Logo" className="w-full h-full object-contain" />
              ) : (
                <span className="text-xs text-slate-400 text-center px-2">No Logo</span>
              )}
            </div>
            <div>
              <p className="text-sm font-medium text-slate-700 mb-2">Agency Logo</p>
              <div className="flex items-center gap-2">
                <label className="cursor-pointer bg-white border border-slate-300 text-slate-700 px-3 py-1.5 rounded-lg text-sm hover:bg-slate-50 transition-colors shadow-sm font-medium">
                  {uploadingLogo ? 'Uploading...' : 'Upload Logo'}
                  <input type="file" accept="image/*" className="hidden" onChange={handleLogoUpload} disabled={uploadingLogo} />
                </label>
                {agencySettings.agency_logo_url && (
                  <button onClick={handleRemoveLogo} className="text-red-500 hover:text-red-600 text-sm font-medium px-3 py-1.5 border border-transparent hover:border-red-100 hover:bg-red-50 rounded-lg transition-colors">
                    Remove
                  </button>
                )}
              </div>
              <p className="text-xs text-slate-500 mt-2">Recommended: PNG or JPG, max 2MB.</p>
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">Agency Name</label>
            <input value={agencySettings.agency_name} onChange={e => setAgencySettings({...agencySettings, agency_name: e.target.value})} className={inputCls} />
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">Address</label>
            <textarea rows={2} value={agencySettings.agency_address} onChange={e => setAgencySettings({...agencySettings, agency_address: e.target.value})} className={inputCls} />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">Phone</label>
              <input value={agencySettings.agency_phone} onChange={e => setAgencySettings({...agencySettings, agency_phone: e.target.value})} className={inputCls} />
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">Email</label>
              <input type="email" value={agencySettings.agency_email} onChange={e => setAgencySettings({...agencySettings, agency_email: e.target.value})} className={inputCls} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">GST Number</label>
              <input value={agencySettings.gst_number} onChange={e => setAgencySettings({...agencySettings, gst_number: e.target.value})} placeholder="e.g. 24AABCT1332E1ZH" className={inputCls} />
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">PAN Number</label>
              <input value={agencySettings.pan_number || ''} onChange={e => setAgencySettings({...agencySettings, pan_number: e.target.value})} placeholder="e.g. AABCT1332E" className={inputCls} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">Invoice Prefix</label>
              <input value={agencySettings.invoice_prefix} onChange={e => setAgencySettings({...agencySettings, invoice_prefix: e.target.value})} className={inputCls} />
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">Default Tax Rate (%)</label>
              <input type="number" min="0" max="100" step="0.5" value={agencySettings.default_tax_rate} onChange={e => setAgencySettings({...agencySettings, default_tax_rate: e.target.value})} className={inputCls} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">Default HSN/SAC Code</label>
              <input value={agencySettings.hsn_code || ''} onChange={e => setAgencySettings({...agencySettings, hsn_code: e.target.value})} placeholder="e.g. 998525" className={inputCls} />
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">Jurisdiction City</label>
              <input value={agencySettings.jurisdiction_city || ''} onChange={e => setAgencySettings({...agencySettings, jurisdiction_city: e.target.value})} placeholder="e.g. Ahmedabad" className={inputCls} />
            </div>
          </div>

          <h4 className="text-sm font-bold text-slate-800 mt-6 mb-2 border-b pb-2">Bank Details for Invoice</h4>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">Bank Name</label>
              <input value={agencySettings.bank_name || ''} onChange={e => setAgencySettings({...agencySettings, bank_name: e.target.value})} placeholder="e.g. Indusind Bank" className={inputCls} />
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">Account Number</label>
              <input value={agencySettings.bank_account_number || ''} onChange={e => setAgencySettings({...agencySettings, bank_account_number: e.target.value})} placeholder="e.g. 252528112019" className={inputCls} />
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">IFSC Code</label>
              <input value={agencySettings.bank_ifsc || ''} onChange={e => setAgencySettings({...agencySettings, bank_ifsc: e.target.value})} placeholder="e.g. INDB0000676" className={inputCls} />
            </div>
          </div>

          <button onClick={handleSaveAgency} className="w-full mt-4 px-4 py-2.5 text-sm font-medium text-white bg-teal-600 rounded-lg hover:bg-teal-700 shadow-sm transition-colors flex items-center justify-center gap-2">
            {saved ? <><CheckCircle2 className="w-4 h-4" /> Saved!</> : 'Save Settings'}
          </button>
        </div>
      </div>

      <div className="space-y-6">
        <DatabaseBackups />

        {/* Profile Card */}
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6">
          <div className="flex justify-between items-center mb-5">
            <h3 className="text-lg font-bold text-slate-800 flex items-center gap-2">
              <Shield className="w-5 h-5 text-indigo-600" />
              Your Account
            </h3>
            <button onClick={() => setEditProfile(!editProfile)} className="text-sm text-teal-600 hover:text-teal-700 font-medium">
              {editProfile ? 'Cancel' : 'Edit'}
            </button>
          </div>
          
          {profileError && <div className="mb-4 p-3 bg-red-50 text-red-600 border border-red-200 rounded-lg text-sm flex items-start gap-2"><AlertCircle className="w-4 h-4 mt-0.5 shrink-0" /> {profileError}</div>}
          {profileSuccess && <div className="mb-4 p-3 bg-emerald-50 text-emerald-600 border border-emerald-200 rounded-lg text-sm flex items-start gap-2"><CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" /> {profileSuccess}</div>}
          
          {!editProfile ? (
            <div className="flex items-center gap-4 mb-4">
              <div className="w-14 h-14 rounded-xl bg-gradient-to-br from-teal-400 to-blue-500 flex items-center justify-center text-white font-black text-xl shadow-lg">
                {user?.full_name?.charAt(0)?.toUpperCase()}
              </div>
              <div>
                <p className="text-lg font-bold text-slate-800">{user?.full_name}</p>
                <p className="text-sm text-slate-500">{user?.email}</p>
                <span className="inline-block mt-1 px-2 py-0.5 rounded-full text-xs font-bold bg-blue-100 text-blue-700 capitalize">{user?.role}</span>
              </div>
            </div>
          ) : (
            <form onSubmit={handleUpdateProfile} className="space-y-3">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">Full Name</label>
                <input required value={profileForm.full_name} onChange={e => setProfileForm({...profileForm, full_name: e.target.value})} className={inputCls} />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">Email ID</label>
                <input type="email" required value={profileForm.email} onChange={e => setProfileForm({...profileForm, email: e.target.value})} className={inputCls} />
              </div>
              <button type="submit" disabled={submitting} className="w-full mt-2 px-4 py-2.5 text-sm font-medium text-white bg-teal-600 rounded-lg hover:bg-teal-700 shadow-sm transition-colors flex items-center justify-center gap-2">
                {submitting ? <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white"></div> : 'Save Profile'}
              </button>
            </form>
          )}
        </div>

        {/* SMTP Email Settings */}
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6">
          <div className="flex justify-between items-center mb-4">
            <h3 className="text-lg font-bold text-slate-800 flex items-center gap-2">
              <Mail className="w-5 h-5 text-indigo-600" />
              Email Configuration (SMTP)
            </h3>
          </div>
          
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">SMTP Host</label>
                <input required value={smtpSettings.host} onChange={e => setSmtpSettings({...smtpSettings, host: e.target.value})} placeholder="smtp.gmail.com" className={inputCls} />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">SMTP Port</label>
                <input type="number" required value={smtpSettings.port} onChange={e => setSmtpSettings({...smtpSettings, port: e.target.value})} placeholder="587" className={inputCls} />
              </div>
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">SMTP User / Email</label>
              <input type="email" required value={smtpSettings.user} onChange={e => setSmtpSettings({...smtpSettings, user: e.target.value})} className={inputCls} />
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">SMTP Password (App Password)</label>
              <input type="password" required value={smtpSettings.password} onChange={e => setSmtpSettings({...smtpSettings, password: e.target.value})} className={inputCls} />
            </div>
            <button onClick={handleSaveSmtp} className="w-full mt-2 px-4 py-2.5 text-sm font-medium text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 shadow-sm transition-colors flex items-center justify-center gap-2">
              {smtpSaved ? <><CheckCircle2 className="w-4 h-4" /> Saved!</> : 'Save Email Settings'}
            </button>
            <p className="text-xs text-slate-500 mt-2">Required for sending automated invoices and password resets. For Gmail, use an "App Password".</p>
          </div>
        </div>

        {/* Change Password */}
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6">
          <div className="flex justify-between items-center mb-4">
            <h3 className="text-lg font-bold text-slate-800 flex items-center gap-2">
              <Key className="w-5 h-5 text-amber-600" />
              Change Password
            </h3>
            <button onClick={() => setChangePwd(!changePwd)} className="text-sm text-teal-600 hover:text-teal-700 font-medium">
              {changePwd ? 'Cancel' : 'Change'}
            </button>
          </div>

          {changePwd && (
            <form onSubmit={handleChangePassword} className="space-y-3">
              {pwdError && <div className="p-3 bg-red-50 text-red-600 border border-red-200 rounded-lg text-sm flex items-start gap-2"><AlertCircle className="w-4 h-4 mt-0.5 shrink-0" /> {pwdError}</div>}
              {pwdSuccess && <div className="p-3 bg-emerald-50 text-emerald-600 border border-emerald-200 rounded-lg text-sm flex items-start gap-2"><CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" /> {pwdSuccess}</div>}
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">Current Password</label>
                <input type="password" required value={pwdForm.current_password} onChange={e => setPwdForm({...pwdForm, current_password: e.target.value})} className={inputCls} />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">New Password</label>
                <input type="password" required minLength={6} value={pwdForm.new_password} onChange={e => setPwdForm({...pwdForm, new_password: e.target.value})} className={inputCls} />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">Confirm New Password</label>
                <input type="password" required value={pwdForm.confirm} onChange={e => setPwdForm({...pwdForm, confirm: e.target.value})} className={inputCls} />
              </div>
              <button type="submit" disabled={submitting} className="w-full px-4 py-2.5 text-sm font-medium text-white bg-amber-600 rounded-lg hover:bg-amber-700 shadow-sm disabled:opacity-50 flex items-center justify-center gap-2">
                {submitting ? <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white"></div> : <RotateCcw className="w-4 h-4" />}
                Update Password
              </button>
            </form>
          )}
          {!changePwd && <p className="text-sm text-slate-400">Click "Change" above to update your login password.</p>}
        </div>
      </div>
    </div>
  );
}

// TAB 4: EXPENSE CATEGORIES

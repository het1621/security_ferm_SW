import { useState, useEffect } from 'react';
import { format } from 'date-fns';
import api from '../../services/api';
import { inputCls } from './shared';
import { useAuth } from '../../context/AuthContext';
import { X, CheckCircle2, AlertCircle, Shield, ShieldCheck, ShieldOff, Eye, EyeOff, RotateCcw, UserPlus, Key, Settings2 } from 'lucide-react';
export default function TeamManagementTab() {
  const { user: currentUser } = useAuth();
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [isResetOpen, setIsResetOpen] = useState(null);
  const [error, setError] = useState('');
  const [fetchError, setFetchError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [isPermissionsOpen, setIsPermissionsOpen] = useState(null); // holds the user object being edited
  const [selectedPermissions, setSelectedPermissions] = useState([]);

  const AVAILABLE_PERMISSIONS = [
    { id: 'manage_invoices', label: 'Manage Invoices & Clients', desc: 'Create, edit, and delete invoices and client records' },
    { id: 'manage_expenses', label: 'Manage Expenses', desc: 'Record and approve/reject company expenses' },
    { id: 'manage_employees', label: 'Manage Employees', desc: 'Add, edit, and track attendance of security guards' },
    { id: 'manage_payroll', label: 'Manage Payroll', desc: 'Generate and manage salary slips' },
    { id: 'view_vouchers', label: 'View Vouchers', desc: 'Can view the list of vouchers and details' },
    { id: 'create_vouchers', label: 'Create Vouchers', desc: 'Can create new vouchers (Draft state)' },
    { id: 'edit_vouchers', label: 'Edit Vouchers', desc: 'Can edit existing pending vouchers' },
    { id: 'delete_vouchers', label: 'Delete Vouchers', desc: 'Can cancel or delete vouchers' },
    { id: 'approve_vouchers', label: 'Approve Vouchers', desc: 'Can approve vouchers and post them to ledger' },
    { id: 'view_reports', label: 'View Analytics & Reports', desc: 'Access advanced business analytics and reports' },
    { id: 'view_pl_account', label: 'View Profit & Loss Account', desc: 'Access the P&L statement' },
    { id: 'view_dev_errors', label: 'View Developer Error Console', desc: 'Access system diagnostics and error logs' },
    { id: 'manage_settings', label: 'Manage System Settings', desc: 'Configure core agency settings and logo' }
  ];

  const [addForm, setAddForm] = useState({
    full_name: '', email: '', password: '', role: 'manager', phone: ''
  });
  const [resetPwd, setResetPwd] = useState('');

  const fetchUsers = async () => {
    try {
      setLoading(true);
      setFetchError('');
      const res = await api.get('/auth/users');
      setUsers(res.data || []);
    } catch (err) {
      setFetchError(err.message || 'Failed to load team members');
      console.error('Failed to fetch users', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { fetchUsers(); }, []);

  const handleAddUser = async (e) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      await api.post('/auth/users', addForm);
      setIsAddOpen(false);
      setAddForm({ full_name: '', email: '', password: '', role: 'manager', phone: '' });
      fetchUsers();
    } catch (err) {
      setError(err.message || 'Failed to create user');
    } finally {
      setSubmitting(false);
    }
  };

  const toggleUser = async (id) => {
    try {
      await api.patch(`/settings/users/${id}/toggle`);
      fetchUsers();
    } catch (err) {
      alert(err.message || 'Failed to toggle user');
    }
  };

  const handleResetPassword = async (e) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      await api.post(`/settings/users/${isResetOpen}/reset-password`, { new_password: resetPwd });
      setIsResetOpen(null);
      setResetPwd('');
      alert('Password reset successfully');
    } catch (err) {
      setError(err.message || 'Failed to reset password');
    } finally {
      setSubmitting(false);
    }
  };

  const handleUpdatePermissions = async (e) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      await api.put(`/settings/users/${isPermissionsOpen.id}`, { permissions: selectedPermissions });
      setIsPermissionsOpen(null);
      fetchUsers();
    } catch (err) {
      setError(err.message || 'Failed to update permissions');
    } finally {
      setSubmitting(false);
    }
  };

  const roleColors = {
    admin:      'bg-red-100 text-red-700 border-red-200',
    manager:    'bg-blue-100 text-blue-700 border-blue-200',
    accountant: 'bg-violet-100 text-violet-700 border-violet-200',
    employee:   'bg-slate-100 text-slate-700 border-slate-200',
  };

  return (
    <>
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 flex justify-between items-center">
          <div>
            <h2 className="text-lg font-bold text-slate-800 flex items-center gap-2">
              <Shield className="w-5 h-5 text-indigo-600" />
              Team Members
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">Invite managers, accountants, and staff to SecurManage</p>
          </div>
          <button onClick={() => { setIsAddOpen(true); setError(''); }} className="flex items-center gap-2 bg-teal-600 text-white text-sm font-medium px-4 py-2 rounded-lg hover:bg-teal-700 transition-colors shadow-sm">
            <UserPlus className="w-4 h-4" /> Add Team Member
          </button>
        </div>

        {fetchError && (
          <div className="mx-6 mt-4 p-4 bg-red-50 text-red-600 border border-red-200 rounded-lg text-sm flex items-start gap-2">
            <AlertCircle className="w-5 h-5 mt-0.5 shrink-0" />
            <div>
              <p className="font-bold">Error loading team members</p>
              <p>{fetchError}</p>
            </div>
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 border-b border-slate-200">
              <tr>
                {['Name', 'Email', 'Role', 'Phone', 'Last Login', 'Status', 'Actions'].map(h => (
                  <th key={h} className="px-4 py-3 text-left text-xs font-bold text-slate-500 uppercase tracking-wide">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr><td colSpan={7} className="px-6 py-12 text-center text-slate-500">
                  <div className="flex justify-center mb-2"><div className="animate-spin rounded-full h-6 w-6 border-b-2 border-teal-500"></div></div>
                  Loading team...
                </td></tr>
              ) : users.map(u => (
                <tr key={u.id} className={`hover:bg-slate-50 transition-colors ${!u.is_active ? 'opacity-50' : ''}`}>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-full bg-gradient-to-br from-teal-400 to-blue-500 flex items-center justify-center text-white font-bold text-xs">
                        {u.full_name?.charAt(0)?.toUpperCase()}
                      </div>
                      <div>
                        <p className="font-semibold text-slate-800">{u.full_name}</p>
                        {u.id === currentUser?.id && <span className="text-[10px] text-teal-600 font-bold">(You)</span>}
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-3 text-slate-500">{u.email}</td>
                  <td className="px-4 py-3">
                    <span className={`inline-block px-2.5 py-0.5 rounded-full text-xs font-bold border capitalize ${roleColors[u.role] || roleColors.employee}`}>
                      {u.role}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-slate-500">{u.phone || '—'}</td>
                  <td className="px-4 py-3 text-xs text-slate-400">{u.last_login ? format(new Date(u.last_login), 'dd MMM yyyy HH:mm') : 'Never'}</td>
                  <td className="px-4 py-3">
                    {u.is_active ? (
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700"><ShieldCheck className="w-3.5 h-3.5" /> Active</span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-400"><ShieldOff className="w-3.5 h-3.5" /> Disabled</span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    {u.id !== currentUser?.id && (
                      <div className="flex gap-1">
                        <button onClick={() => {
                          if(window.confirm(`Are you sure you want to ${u.is_active ? 'disable' : 'enable'} this user?`)) {
                            toggleUser(u.id);
                          }
                        }} className={`p-1.5 rounded-lg transition-colors ${u.is_active ? 'text-slate-400 hover:text-red-600 hover:bg-red-50' : 'text-slate-400 hover:text-emerald-600 hover:bg-emerald-50'}`} title={u.is_active ? 'Disable' : 'Enable'}>
                          {u.is_active ? <ShieldOff className="w-4 h-4" /> : <ShieldCheck className="w-4 h-4" />}
                        </button>
                        <button onClick={() => {
                          setIsPermissionsOpen(u);
                          let p;
                          try { p = typeof u.permissions === 'string' ? JSON.parse(u.permissions) : u.permissions; } catch { p = []; }
                          setSelectedPermissions(Array.isArray(p) ? p : []);
                          setError('');
                        }} className="p-1.5 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg transition-colors" title="Permissions">
                          <Settings2 className="w-4 h-4" />
                        </button>
                        <button onClick={() => { setIsResetOpen(u.id); setResetPwd(''); setError(''); }} className="p-1.5 text-slate-400 hover:text-amber-600 hover:bg-amber-50 rounded-lg transition-colors" title="Reset Password">
                          <Key className="w-4 h-4" />
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Add User Modal */}
      {isAddOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm animate-fade-in">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-6 animate-slide-up">
            <div className="flex justify-between items-center mb-5">
              <h3 className="text-lg font-bold text-slate-800 flex items-center gap-2"><UserPlus className="w-5 h-5 text-teal-600" /> Add Team Member</h3>
              <button onClick={() => setIsAddOpen(false)} className="text-slate-400 hover:text-slate-600"><X className="w-5 h-5" /></button>
            </div>

            {error && <div className="mb-4 p-3 bg-red-50 text-red-600 border border-red-200 rounded-lg text-sm flex items-start gap-2"><AlertCircle className="w-4 h-4 mt-0.5 shrink-0" /> {error}</div>}

            <form onSubmit={handleAddUser} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">Full Name *</label>
                <input required value={addForm.full_name} onChange={e => setAddForm({...addForm, full_name: e.target.value})} className={inputCls} />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">Email *</label>
                <input type="email" required value={addForm.email} onChange={e => setAddForm({...addForm, email: e.target.value})} className={inputCls} />
              </div>
              <div className="relative">
                <label className="block text-sm font-medium text-slate-700 mb-1">Password *</label>
                <input type={showPassword ? 'text' : 'password'} required minLength={6} value={addForm.password} onChange={e => setAddForm({...addForm, password: e.target.value})} className={inputCls} />
                <button type="button" onClick={() => setShowPassword(!showPassword)} className="absolute right-3 top-8 text-slate-400 hover:text-slate-600">
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">Role *</label>
                  <select value={addForm.role} onChange={e => setAddForm({...addForm, role: e.target.value})} className={inputCls}>
                    <option value="manager">Manager</option>
                    <option value="accountant">Accountant</option>
                    <option value="employee">Employee</option>
                    <option value="admin">Admin</option>
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">Phone</label>
                  <input value={addForm.phone} onChange={e => setAddForm({...addForm, phone: e.target.value})} className={inputCls} />
                </div>
              </div>
              <div className="flex justify-end gap-3 pt-2">
                <button type="button" onClick={() => setIsAddOpen(false)} className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50">Cancel</button>
                <button type="submit" disabled={submitting} className="px-4 py-2 text-sm font-medium text-white bg-teal-600 rounded-lg hover:bg-teal-700 shadow-sm disabled:opacity-50 flex items-center gap-2">
                  {submitting ? <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white"></div> : <CheckCircle2 className="w-4 h-4" />}
                  Create Account
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Reset Password Modal */}
      {isResetOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm animate-fade-in">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-sm p-6 animate-slide-up">
            <div className="flex justify-between items-center mb-5">
              <h3 className="text-lg font-bold text-slate-800 flex items-center gap-2"><Key className="w-5 h-5 text-amber-600" /> Reset Password</h3>
              <button onClick={() => setIsResetOpen(null)} className="text-slate-400 hover:text-slate-600"><X className="w-5 h-5" /></button>
            </div>

            {error && <div className="mb-4 p-3 bg-red-50 text-red-600 border border-red-200 rounded-lg text-sm flex items-start gap-2"><AlertCircle className="w-4 h-4 mt-0.5 shrink-0" /> {error}</div>}

            <form onSubmit={handleResetPassword} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">New Password *</label>
                <input type="password" required minLength={6} value={resetPwd} onChange={e => setResetPwd(e.target.value)} placeholder="Min 6 characters" className={inputCls} />
              </div>
              <div className="flex justify-end gap-3">
                <button type="button" onClick={() => setIsResetOpen(null)} className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50">Cancel</button>
                <button type="submit" disabled={submitting} className="px-4 py-2 text-sm font-medium text-white bg-amber-600 rounded-lg hover:bg-amber-700 shadow-sm disabled:opacity-50 flex items-center gap-2">
                  {submitting ? <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white"></div> : <RotateCcw className="w-4 h-4" />}
                  Reset Password
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Permissions Modal */}
      {isPermissionsOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm animate-fade-in" onClick={() => setIsPermissionsOpen(null)}>
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md overflow-hidden animate-slide-up flex flex-col max-h-[90vh]" onClick={e => e.stopPropagation()}>
            <div className="px-6 py-4 border-b border-slate-100 flex justify-between items-center bg-slate-50 shrink-0">
              <h3 className="text-lg font-bold text-slate-800 flex items-center gap-2"><Settings2 className="w-5 h-5 text-indigo-600" /> Manage Permissions</h3>
              <button onClick={() => setIsPermissionsOpen(null)} className="text-slate-400 hover:text-slate-600"><X className="w-5 h-5" /></button>
            </div>
            <div className="px-6 py-3 bg-indigo-50/50 border-b border-indigo-100/50 text-sm text-indigo-800 font-medium shrink-0">
              Updating access for: {isPermissionsOpen.full_name} ({isPermissionsOpen.role})
            </div>
            
            <form onSubmit={handleUpdatePermissions} className="p-6 overflow-y-auto space-y-4 flex-1 min-h-0">
              {error && <div className="p-3 bg-red-50 text-red-600 border border-red-200 rounded-lg text-sm flex items-start gap-2"><AlertCircle className="w-4 h-4 mt-0.5 shrink-0" /> {error}</div>}
              
              <div className="space-y-3">
                {AVAILABLE_PERMISSIONS.map(p => (
                  <label key={p.id} className={`flex items-start gap-3 p-3 rounded-xl border cursor-pointer transition-colors ${selectedPermissions.includes(p.id) ? 'bg-teal-50 border-teal-200' : 'bg-white border-slate-200 hover:border-teal-300'}`}>
                    <input 
                      type="checkbox" 
                      className="mt-1 w-4 h-4 text-teal-600 rounded border-slate-300 focus:ring-teal-500"
                      checked={selectedPermissions.includes(p.id)}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setSelectedPermissions([...selectedPermissions, p.id]);
                        } else {
                          setSelectedPermissions(selectedPermissions.filter(id => id !== p.id));
                        }
                      }}
                    />
                    <div>
                      <div className={`text-sm font-bold ${selectedPermissions.includes(p.id) ? 'text-teal-900' : 'text-slate-800'}`}>{p.label}</div>
                      <div className={`text-xs mt-0.5 ${selectedPermissions.includes(p.id) ? 'text-teal-700' : 'text-slate-500'}`}>{p.desc}</div>
                    </div>
                  </label>
                ))}
              </div>

              <div className="flex justify-end gap-3 pt-4 mt-4 border-t border-slate-100 shrink-0">
                <button type="button" onClick={() => setIsPermissionsOpen(null)} className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50">Cancel</button>
                <button type="submit" disabled={submitting} className="px-4 py-2 text-sm font-medium text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 shadow-sm disabled:opacity-50 flex items-center gap-2">
                  {submitting ? <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white"></div> : <CheckCircle2 className="w-4 h-4" />}
                  Save Permissions
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}

// DATABASE BACKUPS (Extracted Component)

import { useState, useEffect } from 'react';

import api from '../../services/api';
import { inputCls } from './shared';

export default function VendorsTab() {
  const [vendors, setVendors] = useState([]);
  const [loading, setLoading] = useState(true);
  const [newVendor, setNewVendor] = useState({ name: '', contact_info: '', payment_terms_days: 0 });
  const [saving, setSaving] = useState(false);

  const fetchVendors = async () => {
    try {
      setLoading(true);
      const res = await api.get('/vendors');
      setVendors(res.data || []);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { fetchVendors(); }, []);

  const handleAdd = async (e) => {
    e.preventDefault();
    if (!newVendor.name) return;
    setSaving(true);
    try {
      await api.post('/vendors', { ...newVendor, payment_terms_days: parseInt(newVendor.payment_terms_days) || 0 });
      setNewVendor({ name: '', contact_info: '', payment_terms_days: 0 });
      fetchVendors();
    } catch (err) {
      alert(err.message || 'Failed to add vendor');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (v) => {
    try {
      await api.put(`/vendors/${v.id}`, { is_active: v.is_active ? 0 : 1 });
      fetchVendors();
    } catch (err) {
      console.error(err);
    }
  };

  if (loading) return <div className="text-center py-10 text-slate-500">Loading vendors...</div>;

  return (
    <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden animate-slide-up">
      <div className="p-6 border-b border-slate-100 flex justify-between items-center bg-slate-50">
        <div>
          <h2 className="text-lg font-bold text-slate-800">Vendors & Suppliers</h2>
          <p className="text-sm text-slate-500 mt-1">Manage external vendors used in expense recording.</p>
        </div>
      </div>
      <div className="p-6">
        <form onSubmit={handleAdd} className="flex gap-3 mb-6 bg-slate-50 p-4 rounded-lg border border-slate-100 items-end">
          <div className="flex-1">
            <label className="block text-xs font-medium text-slate-700 mb-1">Vendor Name</label>
            <input type="text" value={newVendor.name} onChange={e => setNewVendor({...newVendor, name: e.target.value})} className={inputCls} placeholder="e.g. Amazon, BestBuy" required />
          </div>
          <div className="flex-1">
            <label className="block text-xs font-medium text-slate-700 mb-1">Contact Info (Optional)</label>
            <input type="text" value={newVendor.contact_info} onChange={e => setNewVendor({...newVendor, contact_info: e.target.value})} className={inputCls} placeholder="Phone, Email, etc." />
          </div>
          <div className="w-24">
            <label className="block text-xs font-medium text-slate-700 mb-1">Terms (Days)</label>
            <input type="number" min="0" value={newVendor.payment_terms_days} onChange={e => setNewVendor({...newVendor, payment_terms_days: e.target.value})} className={inputCls} placeholder="e.g. 30" />
          </div>
          <button type="submit" disabled={saving} className="bg-teal-600 hover:bg-teal-700 text-white px-4 py-2 rounded-lg text-sm font-medium transition-colors h-[38px] disabled:opacity-50">
            {saving ? 'Adding...' : 'Add Vendor'}
          </button>
        </form>

        <div className="space-y-2">
          {vendors.length === 0 && <p className="text-xs text-slate-400 italic">No vendors found.</p>}
          {vendors.map((v) => (
            <div key={v.id} className={`flex justify-between items-center p-4 bg-white border ${v.is_active ? 'border-slate-200' : 'border-red-100 bg-red-50'} rounded-lg shadow-sm`}>
              <div>
                <h3 className="text-sm font-bold text-slate-800">{v.name}</h3>
                {v.contact_info && <p className="text-xs text-slate-500 mt-1">{v.contact_info}</p>}
                <p className="text-xs text-slate-500 mt-1">Terms: {v.payment_terms_days || 0} days</p>
              </div>
              <button onClick={() => handleToggleActive(v)} className={`text-xs px-3 py-1 rounded font-medium border ${v.is_active ? 'text-slate-500 border-slate-200 hover:bg-slate-100' : 'text-emerald-600 border-emerald-200 bg-emerald-50 hover:bg-emerald-100'}`}>
                {v.is_active ? 'Deactivate' : 'Activate'}
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// TAB: RECURRING EXPENSES

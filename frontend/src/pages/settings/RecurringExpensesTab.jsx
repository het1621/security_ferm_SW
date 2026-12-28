import { useState, useEffect } from 'react';
import { format } from 'date-fns';
import api from '../../services/api';
import { inputCls } from './shared';
import { Plus, Trash2, X } from 'lucide-react';
export default function RecurringExpensesTab() {
  const [recurring, setRecurring] = useState([]);
  const [loading, setLoading] = useState(true);
  const [categories, setCategories] = useState([]);
  const [vendors, setVendors] = useState([]);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  
  const emptyForm = { title: '', category: '', amount: '', vendor_id: '', payment_method: 'bank_transfer', frequency: 'monthly', next_run_date: format(new Date(), 'yyyy-MM-dd') };
  const [formData, setFormData] = useState({...emptyForm});

  const fetchData = async () => {
    try {
      setLoading(true);
      const [recRes, catRes, venRes] = await Promise.all([
        api.get('/recurring-expenses'),
        api.get('/expenses/categories'),
        api.get('/vendors')
      ]);
      setRecurring(recRes.data || []);
      setCategories(catRes.data || []);
      setVendors(venRes.data || []);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { fetchData(); }, []);

  const handleAdd = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      await api.post('/recurring-expenses', {
        ...formData,
        amount: parseFloat(formData.amount),
        vendor_id: formData.vendor_id ? parseInt(formData.vendor_id) : null,
      });
      setIsModalOpen(false);
      setFormData({...emptyForm});
      fetchData();
    } catch (err) {
      alert(err.message || 'Failed to add recurring expense');
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = async (id) => {
    try {
      await api.put(`/recurring-expenses/${id}/toggle`);
      fetchData();
    } catch (err) {
      console.error(err);
    }
  };

  const handleDelete = async (id) => {
    if (!window.confirm("Delete this recurring expense?")) return;
    try {
      await api.delete(`/recurring-expenses/${id}`);
      fetchData();
    } catch (err) {
      console.error(err);
    }
  };

  if (loading) return <div className="text-center py-10 text-slate-500">Loading recurring expenses...</div>;

  return (
    <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden animate-slide-up">
      <div className="p-6 border-b border-slate-100 flex justify-between items-center bg-slate-50">
        <div>
          <h2 className="text-lg font-bold text-slate-800">Recurring Expenses</h2>
          <p className="text-sm text-slate-500 mt-1">Automate regular expenses like rent or software subscriptions.</p>
        </div>
        <button onClick={() => { setFormData({...emptyForm}); setIsModalOpen(true); }} className="bg-teal-600 hover:bg-teal-700 text-white px-4 py-2 rounded-lg text-sm font-medium transition-colors flex items-center gap-2">
          <Plus className="w-4 h-4" /> Add Recurring Expense
        </button>
      </div>
      <div className="p-6">
        <div className="space-y-3">
          {recurring.length === 0 && <p className="text-sm text-slate-500 text-center py-8">No recurring expenses set up.</p>}
          {recurring.map(r => (
            <div key={r.id} className={`flex justify-between items-center p-4 bg-white border ${r.is_active ? 'border-slate-200' : 'border-slate-100 bg-slate-50'} rounded-lg shadow-sm`}>
              <div>
                <div className="flex items-center gap-2 mb-1">
                  <span className={`text-sm font-bold ${r.is_active ? 'text-slate-800' : 'text-slate-400'}`}>{r.title}</span>
                  <span className="px-2 py-0.5 bg-slate-100 text-slate-600 text-xs rounded-full capitalize">{r.frequency}</span>
                </div>
                <div className="text-xs text-slate-500 flex items-center gap-3">
                  <span>₹{r.amount}</span>
                  {r.vendor_name && <span>• Vendor: {r.vendor_name}</span>}
                  <span>• Next run: {format(new Date(r.next_run_date), 'MMM dd, yyyy')}</span>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button onClick={() => handleToggle(r.id)} className={`text-xs px-3 py-1.5 rounded font-medium border ${r.is_active ? 'text-amber-600 border-amber-200 bg-amber-50 hover:bg-amber-100' : 'text-emerald-600 border-emerald-200 bg-emerald-50 hover:bg-emerald-100'}`}>
                  {r.is_active ? 'Pause' : 'Resume'}
                </button>
                <button onClick={() => handleDelete(r.id)} className="text-red-500 hover:bg-red-50 p-1.5 rounded transition-colors"><Trash2 className="w-4 h-4" /></button>
              </div>
            </div>
          ))}
        </div>
      </div>

      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm animate-fade-in">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg overflow-hidden animate-slide-up">
            <div className="px-6 py-4 border-b border-slate-100 flex justify-between items-center bg-slate-50">
              <h3 className="text-lg font-bold text-slate-800">Add Recurring Expense</h3>
              <button onClick={() => setIsModalOpen(false)} className="text-slate-400 hover:text-slate-600"><X className="w-5 h-5" /></button>
            </div>
            <form onSubmit={handleAdd} className="p-6">
              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">Title *</label>
                  <input required type="text" value={formData.title} onChange={e => setFormData({...formData, title: e.target.value})} className={inputCls} placeholder="e.g. Office Rent" />
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">Category *</label>
                    <select required value={formData.category} onChange={e => setFormData({...formData, category: e.target.value})} className={inputCls}>
                      <option value="">-- Select --</option>
                      {categories.map(c => <option key={c.id} value={c.name}>{c.name}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">Amount (₹) *</label>
                    <input required type="number" min="0.01" step="0.01" value={formData.amount} onChange={e => setFormData({...formData, amount: e.target.value})} className={inputCls} />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">Frequency *</label>
                    <select required value={formData.frequency} onChange={e => setFormData({...formData, frequency: e.target.value})} className={inputCls}>
                      <option value="weekly">Weekly</option>
                      <option value="monthly">Monthly</option>
                      <option value="yearly">Yearly</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">Next Run Date *</label>
                    <input required type="date" value={formData.next_run_date} onChange={e => setFormData({...formData, next_run_date: e.target.value})} className={inputCls} />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">Vendor</label>
                    <select value={formData.vendor_id} onChange={e => setFormData({...formData, vendor_id: e.target.value})} className={inputCls}>
                      <option value="">-- None --</option>
                      {vendors.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">Payment Method</label>
                    <select value={formData.payment_method} onChange={e => setFormData({...formData, payment_method: e.target.value})} className={inputCls}>
                      <option value="bank_transfer">Bank Transfer</option>
                      <option value="cash">Cash</option>
                      <option value="card">Card</option>
                      <option value="upi">UPI</option>
                    </select>
                  </div>
                </div>
              </div>
              <div className="flex justify-end gap-3 pt-4 mt-6 border-t border-slate-100">
                <button type="button" onClick={() => setIsModalOpen(false)} className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50">Cancel</button>
                <button type="submit" disabled={saving} className="px-4 py-2 text-sm font-medium text-white bg-teal-600 rounded-lg hover:bg-teal-700 disabled:opacity-50">
                  {saving ? 'Saving...' : 'Save Recurring Expense'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}


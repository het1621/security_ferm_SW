import { useState, useEffect } from 'react';

import api from '../../services/api';
import { inputCls } from './shared';
import { Trash2 } from 'lucide-react';
export default function PayrollAdjustmentsTab() {
  const [categories, setCategories] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [newCat, setNewCat] = useState({ name: '', type: 'deduction' });

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await api.get('/settings/system/payroll_adjustment_categories');
        if (!cancelled) setCategories(JSON.parse(res.data || '[]'));
      } catch (err) {
        if (!cancelled && err.response && err.response.status === 404) {
          setCategories([]);
        } else {
          console.error(err);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const saveCategories = async (newCats) => {
    setSaving(true);
    try {
      await api.put('/settings/system/payroll_adjustment_categories', { value: JSON.stringify(newCats) });
      setCategories(newCats);
    } catch {
      alert('Failed to save categories');
    } finally {
      setSaving(false);
    }
  };

  const handleAdd = (e) => {
    e.preventDefault();
    if (!newCat.name.trim()) return;
    if (categories.some(c => c.name.toLowerCase() === newCat.name.trim().toLowerCase())) {
      alert('Category already exists');
      return;
    }
    saveCategories([...categories, { ...newCat, name: newCat.name.trim() }]);
    setNewCat({ name: '', type: 'deduction' });
  };

  const handleDelete = (name) => {
    if (!window.confirm(`Delete ${name}?`)) return;
    saveCategories(categories.filter(c => c.name !== name));
  };

  if (loading) return <div className="p-8 text-center text-slate-500">Loading...</div>;

  return (
    <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden">
      <div className="p-6 border-b border-slate-100 flex justify-between items-center bg-slate-50">
        <div>
          <h2 className="text-lg font-bold text-slate-800">Payroll Adjustment Categories</h2>
          <p className="text-sm text-slate-500 mt-1">Define custom additions and deductions that can be applied during payroll generation.</p>
        </div>
      </div>
      <div className="p-6">
        <form onSubmit={handleAdd} className="flex gap-3 mb-6 bg-slate-50 p-4 rounded-lg border border-slate-100 items-end">
          <div className="flex-1">
            <label className="block text-xs font-medium text-slate-700 mb-1">Adjustment Name</label>
            <input type="text" value={newCat.name} onChange={e => setNewCat({...newCat, name: e.target.value})} className={inputCls} placeholder="e.g. Uniform Cost, Transport, Advance Salary" required />
          </div>
          <div className="w-48">
            <label className="block text-xs font-medium text-slate-700 mb-1">Type</label>
            <select value={newCat.type} onChange={e => setNewCat({...newCat, type: e.target.value})} className={inputCls}>
              <option value="deduction">Deduction (-)</option>
              <option value="addition">Addition (+)</option>
            </select>
          </div>
          <button type="submit" disabled={saving} className="bg-teal-600 hover:bg-teal-700 text-white px-4 py-2 rounded-lg text-sm font-medium transition-colors h-[38px] disabled:opacity-50">
            {saving ? 'Adding...' : 'Add Category'}
          </button>
        </form>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {/* Additions List */}
          <div>
            <h3 className="text-sm font-bold text-slate-700 mb-3 flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-emerald-500"></span>
              Additions (+)
            </h3>
            <div className="space-y-2">
              {categories.filter(c => c.type === 'addition').length === 0 && <p className="text-xs text-slate-400 italic">No addition categories</p>}
              {categories.filter(c => c.type === 'addition').map((c, i) => (
                <div key={i} className="flex justify-between items-center p-3 bg-white border border-slate-200 rounded-lg shadow-sm">
                  <span className="text-sm font-medium text-slate-800">{c.name}</span>
                  <button onClick={() => handleDelete(c.name)} className="text-red-500 hover:text-red-700 p-1"><Trash2 className="w-4 h-4" /></button>
                </div>
              ))}
            </div>
          </div>
          {/* Deductions List */}
          <div>
            <h3 className="text-sm font-bold text-slate-700 mb-3 flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-red-500"></span>
              Deductions (-)
            </h3>
            <div className="space-y-2">
              {categories.filter(c => c.type === 'deduction').length === 0 && <p className="text-xs text-slate-400 italic">No deduction categories</p>}
              {categories.filter(c => c.type === 'deduction').map((c, i) => (
                <div key={i} className="flex justify-between items-center p-3 bg-white border border-slate-200 rounded-lg shadow-sm">
                  <span className="text-sm font-medium text-slate-800">{c.name}</span>
                  <button onClick={() => handleDelete(c.name)} className="text-red-500 hover:text-red-700 p-1"><Trash2 className="w-4 h-4" /></button>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// TAB: VENDORS

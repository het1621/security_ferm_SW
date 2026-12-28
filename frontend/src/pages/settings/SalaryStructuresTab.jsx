import { useState, useEffect } from 'react';
import { format } from 'date-fns';
import api from '../../services/api';
import { inputCls } from './shared';
import { Banknote, Plus, Edit2, Trash2, X, CheckCircle2, AlertCircle, IndianRupee } from 'lucide-react';
export default function SalaryStructuresTab() {
  const [structures, setStructures] = useState([]);
  const [loading, setLoading] = useState(true);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [error, setError] = useState('');
  const [fetchError, setFetchError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(null);

  const emptyForm = {
    name: '', base_salary: '', dearness_allowance: '0', house_rent_allowance: '0',
    other_allowances: '0', pf_percentage: '12', esi_applicable: false,
    income_tax_applicable: false, effective_from: format(new Date(), 'yyyy-MM-dd')
  };
  const [formData, setFormData] = useState({ ...emptyForm });

  const fetchStructures = async () => {
    try {
      setLoading(true);
      setFetchError('');
      const res = await api.get('/settings/salary-structures');
      setStructures(res.data || []);
    } catch (err) {
      setFetchError(err.message || 'Failed to load salary structures');
      console.error('Failed to fetch salary structures', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { fetchStructures(); }, []);

  const openCreate = () => {
    setEditing(null);
    setFormData({ ...emptyForm });
    setError('');
    setIsModalOpen(true);
  };

  const openEdit = (ss) => {
    setEditing(ss);
    setFormData({
      name: ss.name || '',
      base_salary: ss.base_salary || '',
      dearness_allowance: ss.dearness_allowance || '0',
      house_rent_allowance: ss.house_rent_allowance || '0',
      other_allowances: ss.other_allowances || '0',
      pf_percentage: ss.pf_percentage || '12',
      esi_applicable: ss.esi_applicable || false,
      income_tax_applicable: ss.income_tax_applicable || false,
      effective_from: ss.effective_from ? format(new Date(ss.effective_from), 'yyyy-MM-dd') : format(new Date(), 'yyyy-MM-dd'),
    });
    setError('');
    setIsModalOpen(true);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const payload = {
        ...formData,
        base_salary: parseFloat(formData.base_salary),
        dearness_allowance: parseFloat(formData.dearness_allowance) || 0,
        house_rent_allowance: parseFloat(formData.house_rent_allowance) || 0,
        other_allowances: parseFloat(formData.other_allowances) || 0,
        pf_percentage: parseFloat(formData.pf_percentage) || 0,
      };
      if (editing) {
        await api.put(`/settings/salary-structures/${editing.id}`, payload);
      } else {
        await api.post('/settings/salary-structures', payload);
      }
      setIsModalOpen(false);
      fetchStructures();
    } catch (err) {
      setError(err.message || 'Failed to save salary structure');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (id) => {
    try {
      await api.delete(`/settings/salary-structures/${id}`);
      setConfirmDelete(null);
      fetchStructures();
    } catch (err) {
      alert(err.message || 'Failed to deactivate');
      setConfirmDelete(null);
    }
  };

  const handleChange = (e) => {
    const { name, value, type, checked } = e.target;
    setFormData({ ...formData, [name]: type === 'checkbox' ? checked : value });
  };

  const computeGross = () => {
    const base = parseFloat(formData.base_salary) || 0;
    const da = parseFloat(formData.dearness_allowance) || 0;
    const hra = parseFloat(formData.house_rent_allowance) || 0;
    const oth = parseFloat(formData.other_allowances) || 0;
    return base + da + hra + oth;
  };

  const computeNet = () => {
    const gross = computeGross();
    const base = parseFloat(formData.base_salary) || 0;
    const da = parseFloat(formData.dearness_allowance) || 0;
    const pfBase = Math.min(base + da, 15000);
    const pfPct = parseFloat(formData.pf_percentage) || 0;
    const pfDeduction = (pfBase * pfPct) / 100;
    return gross - pfDeduction;
  };

  return (
    <>
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-100 flex justify-between items-center">
          <div>
            <h2 className="text-lg font-bold text-slate-800 flex items-center gap-2">
              <IndianRupee className="w-5 h-5 text-emerald-600" />
              Salary Structures
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">Define pay scales used when onboarding guards</p>
          </div>
          <button onClick={openCreate} className="flex items-center gap-2 bg-teal-600 text-white text-sm font-medium px-4 py-2 rounded-lg hover:bg-teal-700 transition-colors shadow-sm">
            <Plus className="w-4 h-4" /> New Structure
          </button>
        </div>

        {fetchError && (
          <div className="mx-6 mt-4 p-4 bg-red-50 text-red-600 border border-red-200 rounded-lg text-sm flex items-start gap-2">
            <AlertCircle className="w-5 h-5 mt-0.5 shrink-0" />
            <div>
              <p className="font-bold">Error loading data</p>
              <p>{fetchError}</p>
            </div>
          </div>
        )}

        {/* Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 border-b border-slate-200">
              <tr>
                {['Name', 'Base Salary', 'DA', 'HRA', 'Allowances', 'PF %', 'ESI', 'Gross', 'Effective', 'Guards', 'Status', 'Actions'].map(h => (
                  <th key={h} className="px-4 py-3 text-left text-xs font-bold text-slate-500 uppercase tracking-wide">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr><td colSpan={12} className="px-6 py-12 text-center text-slate-500">
                  <div className="flex justify-center mb-2"><div className="animate-spin rounded-full h-6 w-6 border-b-2 border-teal-500"></div></div>
                  Loading...
                </td></tr>
              ) : structures.length === 0 ? (
                <tr><td colSpan={12} className="px-6 py-12 text-center text-slate-500">
                  <Banknote className="w-10 h-10 mx-auto mb-2 text-slate-300" />
                  <p className="font-medium text-slate-600 mb-1">No salary structures defined</p>
                  <p className="text-xs">Create one to start onboarding guards.</p>
                </td></tr>
              ) : structures.map(ss => {
                const base = parseFloat(ss.base_salary) || 0;
                const da = parseFloat(ss.dearness_allowance) || 0;
                const hra = parseFloat(ss.house_rent_allowance) || 0;
                const oth = parseFloat(ss.other_allowances) || 0;
                const gross = base + da + hra + oth;
                return (
                  <tr key={ss.id} className={`hover:bg-slate-50 transition-colors ${!ss.is_active ? 'opacity-50' : ''}`}>
                    <td className="px-4 py-3 font-semibold text-slate-800">{ss.name}</td>
                    <td className="px-4 py-3 font-mono text-slate-700">₹{base.toLocaleString('en-IN')}</td>
                    <td className="px-4 py-3 text-slate-500">₹{da.toLocaleString('en-IN')}</td>
                    <td className="px-4 py-3 text-slate-500">₹{hra.toLocaleString('en-IN')}</td>
                    <td className="px-4 py-3 text-slate-500">₹{oth.toLocaleString('en-IN')}</td>
                    <td className="px-4 py-3 font-medium text-slate-600">{ss.pf_percentage}%</td>
                    <td className="px-4 py-3">{ss.esi_applicable ? <span className="text-emerald-600 text-xs font-bold">Yes</span> : <span className="text-slate-400 text-xs">No</span>}</td>
                    <td className="px-4 py-3 font-black text-emerald-700">₹{gross.toLocaleString('en-IN')}</td>
                    <td className="px-4 py-3 text-slate-500 text-xs">{ss.effective_from ? format(new Date(ss.effective_from), 'yyyy-MM-dd') : ''}</td>
                    <td className="px-4 py-3">
                      <span className="inline-block bg-blue-100 text-blue-700 text-xs font-bold px-2 py-0.5 rounded-full">{ss.active_guards}</span>
                    </td>
                    <td className="px-4 py-3">
                      {ss.is_active ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-emerald-100 text-emerald-700 border border-emerald-200">
                          <CheckCircle2 className="w-3 h-3" /> Active
                        </span>
                      ) : (
                        <span className="text-xs text-slate-400">Inactive</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex gap-1">
                        <button onClick={() => openEdit(ss)} className="p-1.5 text-slate-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-colors" title="Edit">
                          <Edit2 className="w-4 h-4" />
                        </button>
                        {ss.is_active && (
                          <button onClick={() => setConfirmDelete(ss.id)} className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors" title="Deactivate">
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Confirm Deactivate */}
      {confirmDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm animate-fade-in">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-sm p-6 animate-slide-up">
            <h3 className="text-lg font-bold text-slate-800 mb-2">Deactivate Structure?</h3>
            <p className="text-sm text-slate-600 mb-6">Guards already assigned to it will keep their pay. New assignments won't be allowed.</p>
            <div className="flex justify-end gap-3">
              <button onClick={() => setConfirmDelete(null)} className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50">Cancel</button>
              <button onClick={() => handleDelete(confirmDelete)} className="px-4 py-2 text-sm font-medium text-white bg-red-600 rounded-lg hover:bg-red-700 shadow-sm">Deactivate</button>
            </div>
          </div>
        </div>
      )}

      {/* Create / Edit Modal */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm animate-fade-in">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg overflow-hidden animate-slide-up max-h-[90vh] flex flex-col">
            <div className="px-6 py-4 border-b border-slate-100 flex justify-between items-center bg-slate-50 shrink-0">
              <h3 className="text-lg font-bold text-slate-800 flex items-center gap-2">
                <Banknote className="w-5 h-5 text-teal-600" />
                {editing ? 'Edit Salary Structure' : 'New Salary Structure'}
              </h3>
              <button onClick={() => setIsModalOpen(false)} className="text-slate-400 hover:text-slate-600"><X className="w-5 h-5" /></button>
            </div>

            <form onSubmit={handleSubmit} className="p-6 overflow-y-auto space-y-4 flex-1 min-h-0">
              {error && (
                <div className="p-3 bg-red-50 text-red-600 border border-red-200 rounded-lg text-sm flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" /> {error}
                </div>
              )}

              <div className="grid grid-cols-2 gap-4">
                <div className="col-span-2">
                  <label className="block text-sm font-medium text-slate-700 mb-1">Structure Name *</label>
                  <input name="name" value={formData.name} onChange={handleChange} required placeholder="e.g. Day Guard, Night Guard" className={inputCls} />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">Base Salary (₹) *</label>
                  <input name="base_salary" type="number" step="0.01" min="1" value={formData.base_salary} onChange={handleChange} required className={inputCls} />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">Dearness Allowance (₹)</label>
                  <input name="dearness_allowance" type="number" step="0.01" min="0" value={formData.dearness_allowance} onChange={handleChange} className={inputCls} />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">HRA (₹)</label>
                  <input name="house_rent_allowance" type="number" step="0.01" min="0" value={formData.house_rent_allowance} onChange={handleChange} className={inputCls} />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">Other Allowances (₹)</label>
                  <input name="other_allowances" type="number" step="0.01" min="0" value={formData.other_allowances} onChange={handleChange} className={inputCls} />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">PF Percentage (%)</label>
                  <input name="pf_percentage" type="number" step="0.01" min="0" max="100" value={formData.pf_percentage} onChange={handleChange} className={inputCls} />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">Effective From</label>
                  <input name="effective_from" type="date" value={formData.effective_from} onChange={handleChange} className={inputCls} />
                </div>
              </div>

              <div className="flex gap-6 mt-2">
                <label className="flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
                  <input type="checkbox" name="esi_applicable" checked={formData.esi_applicable} onChange={handleChange} className="w-4 h-4 rounded border-slate-300 text-teal-600 focus:ring-teal-500" />
                  ESI Applicable
                </label>
                <label className="flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
                  <input type="checkbox" name="income_tax_applicable" checked={formData.income_tax_applicable} onChange={handleChange} className="w-4 h-4 rounded border-slate-300 text-teal-600 focus:ring-teal-500" />
                  Income Tax Applicable
                </label>
              </div>

              {/* Live Preview */}
              <div className="mt-4 p-4 bg-slate-50 border border-slate-200 rounded-xl">
                <p className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">Live Preview</p>
                <div className="flex justify-between text-sm">
                  <span className="text-slate-600">Gross Salary:</span>
                  <span className="font-black text-emerald-700">₹{computeGross().toLocaleString('en-IN')}</span>
                </div>
                <div className="flex justify-between text-sm mt-1">
                  <span className="text-slate-600">PF Deduction ({formData.pf_percentage}% on Base+DA max 15k):</span>
                  <span className="font-bold text-red-500">- ₹{(((Math.min((parseFloat(formData.base_salary)||0) + (parseFloat(formData.dearness_allowance)||0), 15000)) * (parseFloat(formData.pf_percentage) || 0)) / 100).toLocaleString('en-IN')}</span>
                </div>
                <hr className="my-2 border-slate-200" />
                <div className="flex justify-between text-sm">
                  <span className="text-slate-700 font-bold">Approx Net Salary:</span>
                  <span className="font-black text-blue-700">₹{computeNet().toLocaleString('en-IN')}</span>
                </div>
              </div>

              <div className="flex justify-end gap-3 pt-2">
                <button type="button" onClick={() => setIsModalOpen(false)} className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50">Cancel</button>
                <button type="submit" disabled={submitting} className="px-4 py-2 text-sm font-medium text-white bg-teal-600 rounded-lg hover:bg-teal-700 shadow-sm disabled:opacity-50 flex items-center gap-2">
                  {submitting ? <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white"></div> : <CheckCircle2 className="w-4 h-4" />}
                  {editing ? 'Save Changes' : 'Create Structure'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}

// TAB 2: TEAM MANAGEMENT

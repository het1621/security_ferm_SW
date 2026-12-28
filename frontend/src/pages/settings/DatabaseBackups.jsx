import { useState, useEffect } from 'react';
import { format } from 'date-fns';
import api from '../../services/api';

import { Trash2, CheckCircle2, AlertCircle, ShieldCheck, RotateCcw, Download } from 'lucide-react';
export default function DatabaseBackups() {
  const [backups, setBackups] = useState([]);
  const [loading, setLoading] = useState(true);
  const [triggering, setTriggering] = useState(false);
  const [message, setMessage] = useState({ type: '', text: '' });
  const [downloading, setDownloading] = useState(null);

  const fetchBackups = async () => {
    try {
      setLoading(true);
      const res = await api.get('/backups');
      setBackups(res.data?.data || []);
    } catch (err) {
      console.error('Failed to load backups', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { fetchBackups(); }, []);

  const triggerManualBackup = async () => {
    setTriggering(true);
    setMessage({ type: '', text: '' });
    try {
      const res = await api.post('/backups/create');
      if (res.data.success) {
        setMessage({ type: 'success', text: 'Backup created successfully!' });
        fetchBackups();
      }
    } catch (err) {
      setMessage({ type: 'error', text: err.response?.data?.message || 'Failed to create manual backup' });
    } finally {
      setTriggering(false);
    }
  };

  const downloadBackup = async (filename) => {
    setDownloading(filename);
    try {
      // S-H3 & BK-C2 & BK-L6: Secure download without exposing token in URL, works in all environments
      const dlRes = await api.get(`/backups/download/${filename}`, {
        responseType: 'blob'
      });
      if (dlRes.status === 200) {
        const blob = dlRes.data;
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        window.URL.revokeObjectURL(url);
        a.remove();
      } else {
        setMessage({ type: 'error', text: 'Download failed. Backup might be corrupted or missing.' });
      }
    } catch {
      setMessage({ type: 'error', text: 'Failed to download backup' });
    } finally {
      setDownloading(null);
    }
  };

  const deleteBackup = async (filename) => {
    if (!window.confirm(`Are you sure you want to delete ${filename}?`)) return;
    try {
      await api.delete(`/backups/${filename}`);
      fetchBackups();
      setMessage({ type: 'success', text: 'Backup deleted.' });
    } catch {
      setMessage({ type: 'error', text: 'Failed to delete backup' });
    }
  };

  const formatSize = (bytes) => {
    if (bytes === 0) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  };

  // BK-L2: Check if last backup is older than 48 hours (capture clock once on mount for render purity)
  const [renderedAt] = useState(() => Date.now());
  const isBackupStale = backups.length === 0 || (renderedAt - new Date(backups[0].createdAt).getTime() > 48 * 60 * 60 * 1000);

  return (
    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6">
      <div className="flex justify-between items-center mb-4">
        <h3 className="text-lg font-bold text-slate-800 flex items-center gap-2">
          <ShieldCheck className="w-5 h-5 text-emerald-600" />
          Database Backups
        </h3>
      </div>
      <p className="text-sm text-slate-600 mb-4">
        The system automatically backs up your database locally every night at 2:00 AM.
      </p>

      {message.text && (
        <div className={`mb-4 p-3 rounded-lg text-sm flex items-start gap-2 ${message.type === 'error' ? 'bg-red-50 text-red-600 border border-red-200' : 'bg-emerald-50 text-emerald-600 border border-emerald-200'}`}>
          {message.type === 'error' ? <AlertCircle className="w-4 h-4 mt-0.5" /> : <CheckCircle2 className="w-4 h-4 mt-0.5" />}
          {message.text}
        </div>
      )}

      {/* Overview Card */}
      <div className={`mb-6 p-4 rounded-xl border ${isBackupStale ? 'bg-amber-50 border-amber-200' : 'bg-slate-50 border-slate-200'} flex items-center justify-between`}>
        <div>
          <p className="text-sm font-bold text-slate-700">Last Backup</p>
          <p className={`text-sm ${isBackupStale ? 'text-amber-700 font-medium' : 'text-slate-500'}`}>
            {backups.length > 0 
              ? `${format(new Date(backups[0].createdAt), 'dd MMM yyyy, HH:mm')} (${formatSize(backups[0].sizeBytes)})`
              : 'No backups found'}
          </p>
          {isBackupStale && backups.length > 0 && <p className="text-xs text-amber-600 mt-1">Warning: Last backup is over 48 hours old.</p>}
        </div>
        <button 
          onClick={triggerManualBackup}
          disabled={triggering}
          className="px-4 py-2 text-sm font-medium text-emerald-700 bg-white border border-emerald-200 rounded-lg hover:bg-emerald-50 transition-colors flex items-center gap-2 disabled:opacity-50"
        >
          {triggering ? <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-emerald-700"></div> : <RotateCcw className="w-4 h-4" />}
          Trigger Manual Backup
        </button>
      </div>

      {/* Backup List (BK-M1, BK-L4) */}
      <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
        {loading ? (
          <p className="text-sm text-slate-500 text-center py-4">Loading backups...</p>
        ) : backups.length === 0 ? (
          <p className="text-sm text-slate-500 text-center py-4">No backups available.</p>
        ) : (
          backups.map(backup => (
            <div key={backup.filename} className="flex justify-between items-center p-3 bg-white border border-slate-200 rounded-lg hover:border-slate-300 transition-colors">
              <div>
                <p className="text-sm font-semibold text-slate-800">{backup.filename}</p>
                <p className="text-xs text-slate-500">{format(new Date(backup.createdAt), 'dd MMM yyyy, HH:mm')} • {formatSize(backup.sizeBytes)}</p>
              </div>
              <div className="flex items-center gap-2">
                <button 
                  onClick={() => downloadBackup(backup.filename)}
                  disabled={downloading === backup.filename}
                  className="p-1.5 text-indigo-600 hover:bg-indigo-50 rounded transition-colors disabled:opacity-50"
                  title="Download"
                >
                  {downloading === backup.filename ? <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-indigo-600"></div> : <Download className="w-4 h-4" />}
                </button>
                <button 
                  onClick={() => deleteBackup(backup.filename)}
                  className="p-1.5 text-red-500 hover:bg-red-50 rounded transition-colors"
                  title="Delete"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

// TAB 3: AGENCY PROFILE & DEFAULTS

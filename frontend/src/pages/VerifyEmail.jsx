import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ShieldCheck, Loader2, CheckCircle2, AlertTriangle } from 'lucide-react';
import { getApiBaseUrl } from '../utils/apiUrl';

export default function VerifyEmail() {
  const { token } = useParams();
  const [status, setStatus] = useState('verifying'); // 'verifying' | 'success' | 'error'
  const [message, setMessage] = useState('');

  useEffect(() => {
    if (!token) {
      setStatus('error');
      setMessage('Verification link is missing a token.');
      return;
    }

    let cancelled = false;
    fetch(`${getApiBaseUrl()}/saas/verify-email/${encodeURIComponent(token)}`)
      .then(async (res) => {
        const json = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (res.ok && json.success) {
          setStatus('success');
          setMessage(
            json.data?.already_verified
              ? 'Your email was already verified. You can sign in to your workspace.'
              : 'Your email has been verified and your trial workspace is now active.'
          );
        } else {
          setStatus('error');
          setMessage(json.message || 'Verification link is invalid or has expired.');
        }
      })
      .catch(() => {
        if (!cancelled) {
          setStatus('error');
          setMessage('Could not reach the server to verify your email. Please try again.');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [token]);

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col justify-center py-12 sm:px-6 lg:px-8">
      <div className="sm:mx-auto sm:w-full sm:max-w-md">
        <div className="flex justify-center">
          <div className="bg-teal-600 p-3 rounded-2xl shadow-lg">
            <ShieldCheck className="w-10 h-10 text-white" />
          </div>
        </div>
        <div className="mt-8 bg-white py-8 px-6 shadow sm:rounded-xl border border-slate-100 text-center space-y-4">
          {status === 'verifying' && (
            <>
              <Loader2 className="w-8 h-8 text-teal-600 animate-spin mx-auto" />
              <p className="text-sm font-medium text-slate-700">Verifying your workspace email...</p>
            </>
          )}
          {status === 'success' && (
            <>
              <CheckCircle2 className="w-10 h-10 text-emerald-600 mx-auto" />
              <h2 className="text-xl font-bold text-slate-900">Email Verified</h2>
              <p className="text-sm text-slate-600">{message}</p>
              <Link
                to="/login"
                className="inline-flex justify-center w-full py-2.5 px-4 rounded-lg text-sm font-medium text-white bg-teal-600 hover:bg-teal-700 transition-colors"
              >
                Sign In to Your Workspace
              </Link>
            </>
          )}
          {status === 'error' && (
            <>
              <AlertTriangle className="w-10 h-10 text-red-500 mx-auto" />
              <h2 className="text-xl font-bold text-slate-900">Verification Failed</h2>
              <p className="text-sm text-slate-600">{message}</p>
              <Link
                to="/login"
                className="inline-flex justify-center w-full py-2.5 px-4 rounded-lg text-sm font-medium text-white bg-slate-900 hover:bg-slate-800 transition-colors"
              >
                Back to Login
              </Link>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

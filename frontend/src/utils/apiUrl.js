export const getServerBaseUrl = () => {
  const configured =
    typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.VITE_API_URL
      ? import.meta.env.VITE_API_URL
      : '';

  if (configured) {
    return configured.replace(/\/api\/?$/, '');
  }

  if (typeof window !== 'undefined' && window.location && window.location.protocol.startsWith('http')) {
    // Vite dev server proxies or talks to the local API server on port 3000
    if (window.location.port === '5173' || window.location.port === '3001') {
      return `${window.location.protocol}//${window.location.hostname}:3000`;
    }
    return window.location.origin;
  }

  return '';
};

export const getApiBaseUrl = () => {
  const base = getServerBaseUrl();
  return base ? `${base}/api` : '/api';
};


import React, { useEffect, useState } from 'react';

/**
 * The running version and a Reload button at the foot of the menu (skill
 * web-app in shelly-fundamentals), from GET /api/health.
 */
const AppVersion: React.FC = () => {
  const [version, setVersion] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/health')
      .then((response) => (response.ok ? response.json() : null))
      .then((health) => setVersion(health?.version ?? null))
      .catch(() => setVersion(null));
  }, []);

  const reload = async () => {
    try {
      if ('caches' in window) {
        for (const key of await caches.keys()) await caches.delete(key);
      }
    } finally {
      window.location.reload();
    }
  };

  return (
    <div className="app-version">
      <span>{version ? `Version ${version}` : 'Version unknown'}</span>
      <button type="button" className="btn btn-quiet btn-sm" onClick={reload}>
        Reload
      </button>
    </div>
  );
};

export default AppVersion;

import React, { useState, useEffect, useCallback } from 'react';
import './Market.css';

const describeSource = (name, s) => {
  if (!s) return null;
  if (!s.ok) return `${name}: failed (${s.error})`;
  if (name === 'CG') return `CG: ${s.grants} grants`;
  if (name === 'SFF') return `SFF: ${s.roundsImported} rounds, ${s.grants} grants`;
  if (name === 'Manifund') return `Manifund: ${s.funded} funded projects (${s.inserted} new, ${s.updated} updated, ${s.removed} removed)`;
  return name;
};

function ImportPanel({ token }) {
  const [history, setHistory] = useState(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/imports', { headers: { Authorization: `Bearer ${token}` } });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not load import history');
      setHistory(data);
    } catch (err) {
      setError(err.message);
    }
  }, [token]);

  useEffect(() => {
    load();
  }, [load]);

  // Refresh while an import runs.
  useEffect(() => {
    if (!history || !history.running) return undefined;
    const timer = setTimeout(load, 5000);
    return () => clearTimeout(timer);
  }, [history, load]);

  const runImport = async () => {
    setError('');
    setMessage('');
    setBusy(true);
    try {
      const res = await fetch('/api/admin/import', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not start the import');
      setMessage('Import started. This takes a few minutes.');
      setTimeout(load, 1000);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const uploadCsv = async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    setError('');
    setMessage('');
    setBusy(true);
    try {
      const res = await fetch('/api/admin/import/cg-csv', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'text/csv' },
        body: await file.text(),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Import failed');
      setMessage(`Imported ${data.summary.sources.CG.grants} Coefficient Giving grants.`);
      load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const running = history && history.running;

  return (
    <div className="card" style={{ marginBottom: '30px' }}>
      <h2 className="card-title">Grant Data Imports</h2>
      <p style={{ color: '#888', marginBottom: '15px' }}>
        Grants from Coefficient Giving, SFF and Manifund are imported automatically every day.
        Predictions resolve once their year is over and the funder's data for it is in.
      </p>
      {message && <div className="success-message">{message}</div>}
      {error && <div className="error-message">{error}</div>}
      <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', marginBottom: '20px' }}>
        <button className="btn btn-primary" onClick={runImport} disabled={busy || running}>
          {running ? 'Import running...' : 'Run import now'}
        </button>
        <label className="btn btn-secondary" style={{ cursor: busy || running ? 'not-allowed' : 'pointer' }}>
          Upload Coefficient Giving CSV
          <input type="file" accept=".csv,text/csv" onChange={uploadCsv} disabled={busy || running} style={{ display: 'none' }} />
        </label>
      </div>
      <small style={{ color: '#888', display: 'block', marginBottom: '15px' }}>
        If the Coefficient Giving download fails, download their grants CSV in your browser and upload it here.
      </small>
      {history && history.runs.length > 0 && (
        <table>
          <thead>
            <tr>
              <th>Started (UTC)</th>
              <th>Trigger</th>
              <th>Status</th>
              <th>Details</th>
            </tr>
          </thead>
          <tbody>
            {history.runs.map((run) => (
              <tr key={run.id}>
                <td>{run.started_at}</td>
                <td>{run.trigger}</td>
                <td>{run.status}</td>
                <td style={{ fontSize: '0.85rem' }}>
                  {run.summary && run.summary.error && <div>{run.summary.error}</div>}
                  {run.summary && Object.entries(run.summary.sources || {}).map(([name, src]) => (
                    <div key={name}>{describeSource(name, src)}</div>
                  ))}
                  {run.summary && run.summary.predictions && run.summary.predictions.resolved > 0 && (
                    <div>Resolved {run.summary.predictions.resolved} predictions</div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function Admin({ token, user }) {
  const [mergeSourceIds, setMergeSourceIds] = useState('');
  const [mergeTargetId, setMergeTargetId] = useState('');
  const [splitOrgId, setSplitOrgId] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  if (!token || !user || !user.is_admin) {
    return (
      <div className="container" style={{ maxWidth: '800px', margin: '40px auto' }}>
        <h1>Admin Tools</h1>
        <p>{token ? 'Admin tools are only available to site administrators.' : 'Please login to access admin tools.'}</p>
      </div>
    );
  }

  const handleMerge = async (e) => {
    e.preventDefault();
    setError('');
    setMessage('');
    setLoading(true);

    try {
      const sourceIds = mergeSourceIds.split(',').map(id => parseInt(id.trim())).filter(id => !isNaN(id));
      const targetId = parseInt(mergeTargetId.trim());

      if (sourceIds.length === 0 || isNaN(targetId)) {
        setError('Invalid organization IDs');
        setLoading(false);
        return;
      }

      const response = await fetch('/api/organizations/merge', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ sourceIds, targetId })
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || 'Failed to merge organizations');
      }

      setMessage(`Successfully merged organizations into ID ${data.targetId}`);
      setMergeSourceIds('');
      setMergeTargetId('');
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleSplit = async (e) => {
    e.preventDefault();
    setError('');
    setMessage('');
    setLoading(false);

    try {
      const orgId = parseInt(splitOrgId.trim());

      if (isNaN(orgId)) {
        setError('Invalid organization ID');
        setLoading(false);
        return;
      }

      const response = await fetch(`/api/organizations/${orgId}/split`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ splitBy: 'funder' })
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || 'Failed to split organization');
      }

      setMessage(`Successfully split organization. New org IDs: ${Object.values(data.newOrganizations).join(', ')}`);
      setSplitOrgId('');
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="container" style={{ maxWidth: '800px', margin: '40px auto' }}>
      <h1 className="page-title">Admin Tools</h1>

      <ImportPanel token={token} />

      {message && (
        <div style={{
          padding: '12px',
          backgroundColor: 'rgba(46, 204, 113, 0.1)',
          border: '1px solid #2ecc71',
          borderRadius: '4px',
          marginBottom: '20px',
          color: '#2ecc71'
        }}>
          {message}
        </div>
      )}

      {error && (
        <div className="error-message" style={{ marginBottom: '20px' }}>
          {error}
        </div>
      )}

      <div className="card" style={{ marginBottom: '30px' }}>
        <h2 className="card-title">Merge Organizations</h2>
        <p style={{ color: '#888', marginBottom: '20px' }}>
          Merge multiple organizations into one. All grants, predictions, and funders will be combined.
        </p>

        <form onSubmit={handleMerge}>
          <div className="form-group">
            <label>Source Organization IDs (comma-separated)</label>
            <input
              type="text"
              value={mergeSourceIds}
              onChange={(e) => setMergeSourceIds(e.target.value)}
              placeholder="e.g., 123, 456, 789"
              required
            />
            <small style={{ color: '#888', fontSize: '0.85rem', display: 'block', marginTop: '5px' }}>
              These organizations will be merged and deleted
            </small>
          </div>

          <div className="form-group">
            <label>Target Organization ID</label>
            <input
              type="text"
              value={mergeTargetId}
              onChange={(e) => setMergeTargetId(e.target.value)}
              placeholder="e.g., 100"
              required
            />
            <small style={{ color: '#888', fontSize: '0.85rem', display: 'block', marginTop: '5px' }}>
              All data will be merged into this organization
            </small>
          </div>

          <button
            type="submit"
            className="btn btn-primary"
            disabled={loading}
            style={{ width: '100%' }}
          >
            {loading ? 'Merging...' : 'Merge Organizations'}
          </button>
        </form>
      </div>

      <div className="card">
        <h2 className="card-title">Split Organization by Funder</h2>
        <p style={{ color: '#888', marginBottom: '20px' }}>
          Split an organization that has grants from multiple funders into separate organizations per funder.
        </p>

        <form onSubmit={handleSplit}>
          <div className="form-group">
            <label>Organization ID to Split</label>
            <input
              type="text"
              value={splitOrgId}
              onChange={(e) => setSplitOrgId(e.target.value)}
              placeholder="e.g., 100"
              required
            />
            <small style={{ color: '#888', fontSize: '0.85rem', display: 'block', marginTop: '5px' }}>
              This organization will be split into separate orgs for each funder
            </small>
          </div>

          <button
            type="submit"
            className="btn btn-primary"
            disabled={loading}
            style={{ width: '100%' }}
          >
            {loading ? 'Splitting...' : 'Split Organization'}
          </button>
        </form>
      </div>

      <div style={{ marginTop: '30px', padding: '15px', backgroundColor: '#1e1e1e', borderRadius: '4px', border: '1px solid #333' }}>
        <h3 style={{ marginTop: 0, color: '#e0e0e0' }}>How to Find Organization IDs</h3>
        <ol style={{ color: '#888', fontSize: '0.9rem', lineHeight: '1.6' }}>
          <li>Go to the <a href="/" style={{ color: '#3498db' }}>Market</a> page</li>
          <li>Click on an organization to view its details</li>
          <li>The organization ID is in the URL: <code style={{ backgroundColor: '#0a0a0a', padding: '2px 6px', borderRadius: '3px', color: '#2ecc71' }}>/organization/[ID]</code></li>
        </ol>
      </div>
    </div>
  );
}

export default Admin;

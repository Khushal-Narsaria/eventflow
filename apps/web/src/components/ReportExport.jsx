import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { reportsApi } from '../api/endpoints.js';
import { Notice } from './QueryState.jsx';
import { StatusBadge } from './ui.jsx';

/** Queues a CSV export, polls its status and downloads it through the authorized endpoint. */
export function ReportExport({ eventId }) {
  const [type, setType] = useState('REGISTRATIONS_CSV');
  const [reportId, setReportId] = useState(null);
  const create = useMutation({ mutationFn: () => reportsApi.create({ event_id: eventId, type }), onSuccess: (r) => setReportId(r.id) });
  const status = useQuery({
    queryKey: ['report', reportId],
    queryFn: () => reportsApi.get(reportId),
    enabled: Boolean(reportId),
    refetchInterval: (q) => (['QUEUED', 'RUNNING'].includes(q.state.data?.status) || !q.state.data ? 1500 : false),
  });
  const download = useMutation({
    mutationFn: async () => {
      const res = await reportsApi.download(reportId);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = (res.headers.get('content-disposition') || '').match(/filename="([^"]+)"/)?.[1] || 'report.csv';
      a.click();
      URL.revokeObjectURL(url);
    },
  });

  return (
    <div className="flex flex-wrap items-center gap-2">
      <label htmlFor="report-type" className="sr-only">Report type</label>
      <select id="report-type" className="input w-auto" value={type} onChange={(e) => setType(e.target.value)}>
        <option value="REGISTRATIONS_CSV">Registrations CSV</option>
        <option value="ATTENDANCE_CSV">Attendance CSV</option>
      </select>
      <button type="button" className="btn-secondary" onClick={() => create.mutate()} disabled={create.isPending || ['QUEUED', 'RUNNING'].includes(status.data?.status)}>
        Export
      </button>
      {status.data && <StatusBadge status={status.data.status} />}
      {status.data?.status === 'DONE' && (
        <button type="button" className="btn-primary" onClick={() => download.mutate()} disabled={download.isPending}>
          Download ({status.data.row_count} rows)
        </button>
      )}
      {(create.isError || download.isError) && <Notice tone="error">{(create.error || download.error).message}</Notice>}
    </div>
  );
}

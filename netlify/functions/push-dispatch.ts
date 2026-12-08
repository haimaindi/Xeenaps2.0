import { dispatchWebRequestToApi } from '../../api/_utils/serverlessAdapter';

export const config = {
  schedule: '0 * * * *',
};

export default async (request: Request): Promise<Response> => {
  const targetUrl = new URL('/api/push-dispatch', request.url || 'https://localhost');
  const headers: Record<string, string> = {
    'user-agent': 'Netlify-Scheduled-Push-Dispatch',
  };
  const cronSecret = String(process.env.CRON_SECRET || '').trim();
  if (cronSecret) {
    headers.authorization = `Bearer ${cronSecret}`;
  }

  return dispatchWebRequestToApi(
    new Request(targetUrl.toString(), {
      method: 'GET',
      headers,
    }),
    { overridePath: '/api/push-dispatch' }
  );
};

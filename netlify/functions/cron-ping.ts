import { dispatchWebRequestToApi } from '../../api/_utils/serverlessAdapter';

export const config = {
  schedule: '0 19 * * *',
};

export default async (request: Request): Promise<Response> => {
  const targetUrl = new URL('/api/cron-ping', request.url || 'https://localhost');
  return dispatchWebRequestToApi(
    new Request(targetUrl.toString(), {
      method: 'GET',
      headers: {
        'user-agent': 'Netlify-Scheduled-Cron',
      },
    }),
    { overridePath: '/api/cron-ping' }
  );
};

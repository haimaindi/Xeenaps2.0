import { dispatchWebRequestToApi } from '../../api/_utils/serverlessAdapter';

interface CloudflarePagesContext {
  request: Request;
  env: Record<string, unknown>;
  waitUntil: (promise: Promise<any>) => void;
}

export const onRequest = async (context: CloudflarePagesContext): Promise<Response> => {
  return dispatchWebRequestToApi(context.request, {
    env: context.env,
    waitUntil: (promise) => context.waitUntil(promise),
  });
};

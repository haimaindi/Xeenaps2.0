import { dispatchWebRequestToApi } from '../../api/_utils/serverlessAdapter';

export default async (request: Request): Promise<Response> => {
  return dispatchWebRequestToApi(request);
};
